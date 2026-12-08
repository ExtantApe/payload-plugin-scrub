import type { AnyBulkWriteOperation, Db, Document } from 'mongodb'
import { evaluateEligibility, DEFAULT_FLAG_NAME } from '../flag.js'
import { type RunKey, assertKey } from '../fakers/seed.js'
import {
  GLOBALS_COLLECTION,
  PAYLOAD_OWN_COLLECTIONS,
  type Level,
  type Plan,
  type PlanOptions,
  type ScrubConfigInput,
  type Target,
  buildPlan,
  keepLevel,
  versionsCollectionName,
} from '../plan.js'
import { type CityNames, DEFAULT_CITY_NAMES, ScrubConfigError, assertCityNames } from '../types.js'
import { type DocContext, type DocMode, type Link, newDocCounts, scrubDocument, scrubVersionDocument } from './doc.js'
import {
  type CollectionReport,
  type FlagReason,
  type ScrubReport,
  emptyCollectionReport,
} from './report.js'

/** The latest recorded change of one record's flag, as the host's audit trail says. */
export type FlagChangeRecord = { at: Date | string | number; by: unknown; flagged: boolean }

export type LatestFlagChanges = (args: {
  /** The restored temporary database. Nothing else is passed, so nothing else can be read. */
  db: Db
  collection: string
  ids: unknown[]
}) => Promise<Map<unknown, FlagChangeRecord>> | Map<unknown, FlagChangeRecord>

export type EngineFlagOptions = {
  /** The person collection that carries the flag field. */
  collection: string
  /** Field name. Defaults to `keepReal`. */
  name?: string
  /** The same pure function the flag field uses. Left out, no record is eligible. */
  isEligible?: (doc: Record<string, unknown>) => boolean
  /** Runs once for the flag collection, before anything is scrubbed. */
  latestFlagChanges: LatestFlagChanges
  /** The run stops when more records than this have the flag on. */
  maxFlagged: number
}

export type ScrubDatabaseOptions = PlanOptions & {
  /** The restored temporary database. It is changed in place. */
  db: Db
  /** The built Payload config. The collections found in the database count, not this list. */
  config: ScrubConfigInput
  /** The per-run key from `newRunKey()`. */
  key: RunKey
  /** Left out, no record is kept real. */
  flag?: EngineFlagOptions
  /** Characters kept of a postal code, 1 to 3. Default 3. */
  postalCodeLength?: number
  /** City names in a `street-address` fake: `real` US cities (default) or `made-up` ones. */
  cityNames?: CityNames
  /** Documents per batch. Default 500. */
  batchSize?: number
  // Called once for every record that keeps its real values, with the collection name and the stored `_id`.
  // The copy pipeline uses it to leave those records out of its leak sweep. Never write the ids to a report.
  onRecordKeptReal?: (collection: string, id: unknown) => void
}

export class ScrubEngineError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScrubEngineError'
  }
}

/** The config has a field the engine cannot place. Nothing in the database was touched. */
export class ScrubCoverageError extends ScrubEngineError {
  constructor(
    message: string,
    readonly plan: Pick<Plan, 'untyped' | 'stale' | 'missingSubject' | 'invalidSubject'>,
  ) {
    super(message)
    this.name = 'ScrubCoverageError'
  }
}

const VERSIONS_NAME = /^_.+_versions$/

type FlagState = { name: string; collection: string; kept: Set<string> }

function idKey(id: unknown): string {
  return String(id)
}

/** Reads the flags before any scrub, since the scrub changes the audit collection. */
async function readFlags(db: Db, flag: EngineFlagOptions, report: ScrubReport): Promise<FlagState> {
  const name = flag.name ?? DEFAULT_FLAG_NAME
  const col = db.collection(flag.collection)
  const state: FlagState = { name, collection: flag.collection, kept: new Set() }
  const total = await col.countDocuments({ [name]: true })
  report.flagged.unflagged = (await col.estimatedDocumentCount()) - total
  if (total > flag.maxFlagged) {
    throw new ScrubEngineError(`${total} records have the flag on and the ceiling is ${flag.maxFlagged}`)
  }
  if (total === 0) return state
  const docs = (await col.find({ [name]: true }).toArray()).filter((d) => d[name] === true)
  report.flagged.unflagged += total - docs.length
  report.flagged.total = docs.length
  if (docs.length === 0) return state
  const changes = await flag.latestFlagChanges({ db, collection: flag.collection, ids: docs.map((d) => d._id) })
  if (!(changes instanceof Map)) throw new ScrubEngineError('latestFlagChanges must return a Map')
  for (const doc of docs) {
    const change = changes.get(doc._id) ?? changes.get(idKey(doc._id))
    let reason: FlagReason | undefined
    if (change === undefined || change === null || typeof change !== 'object') reason = 'no-audit-entry'
    else if (change.flagged !== true) reason = 'latest-change-not-flagged'
    else if (!evaluateEligibility(flag.isEligible, doc as Record<string, unknown>)) reason = 'not-eligible'
    if (reason) report.flagged.forcedToScrub[reason]++
    else {
      state.kept.add(idKey(doc._id))
      report.flagged.copiedReal++
    }
  }
  return state
}

// An `_id` is kept as the key and in every link, so it must hold no personal data. Payload's own ids are ObjectIds, and a
// number id is left alone. A text id can hold a name or an email. Any other type (binary, object, date) is not understood,
// so it is refused too.
function assertSafeIds(name: string, ids: unknown[]): void {
  const bad = ids.find((v) => !(typeof v === 'number' || (typeof v === 'object' && v !== null && ID_TAGS.has((v as { _bsontype?: unknown })._bsontype as string))))
  if (bad !== undefined) {
    const kind = typeof bad === 'string' ? 'text' : 'unsupported'
    throw new ScrubEngineError(`${name}: a document has a ${kind} _id, which the engine cannot scrub. Throw this database away.`)
  }
}
const ID_TAGS = new Set(['ObjectId', 'ObjectID'])

async function rewrite(
  db: Db,
  name: string,
  batchSize: number,
  report: CollectionReport,
  handler: (doc: Record<string, unknown>) => Record<string, unknown> | null,
): Promise<void> {
  const col = db.collection(name)
  // The ids are read once, up front, and the documents are fetched by `$in` in batches. Paging with `_id: {$gt}`
  // compares ids of one type only, so a collection that mixes number, string and ObjectId ids would stop after
  // the first type and leave the rest unscrubbed (found in review). A document that is rewritten is not
  // read again, because the list of ids is fixed. A batch that comes back short fails the run, and so does a count that
  // differs at the end, which catches a document added late.
  let dropped = 0
  const ids = (await col.find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id)
  assertSafeIds(name, ids)
  for (let from = 0; from < ids.length; from += batchSize) {
    const want = ids.slice(from, from + batchSize)
    const docs = await col.find({ _id: { $in: want } }).toArray()
    if (docs.length !== want.length) {
      throw new ScrubEngineError(`${name}: read ${docs.length} of ${want.length} documents in a batch, so some data may be left unscrubbed. Throw this database away.`)
    }
    const ops: AnyBulkWriteOperation[] = []
    for (const doc of docs) {
      report.read++
      const next = handler(doc)
      if (next === null) {
        ops.push({ deleteOne: { filter: { _id: doc._id } } })
        report.dropped++
        dropped++
      } else {
        ops.push({ replaceOne: { filter: { _id: doc._id }, replacement: next } })
        report.written++
      }
    }
    await col.bulkWrite(ops, { ordered: true })
  }
  // A document added after the ids were read was never scrubbed. The database is meant to be a quiet copy, so a
  // changed count stops the run.
  const now = await col.countDocuments({})
  const expected = ids.length - dropped
  if (now !== expected) {
    throw new ScrubEngineError(`${name}: the collection changed during the run (${expected} documents expected at the end, ${now} found), so some data may be left unscrubbed. Throw this database away.`)
  }
}

function mergeCounts(report: CollectionReport, ctx: DocContext): void {
  report.unknownKeysDropped += ctx.counts.unknownKeysDropped
  report.unexpectedShapeDropped += ctx.counts.unexpectedShapeDropped
  report.realEmailsKept += ctx.counts.realEmailsKept
  for (const [t, n] of Object.entries(ctx.counts.fieldsScrubbed)) {
    const type = t as keyof typeof report.fieldsScrubbed
    report.fieldsScrubbed[type] = (report.fieldsScrubbed[type] ?? 0) + (n ?? 0)
  }
}

/**
 * Scrubs a restored database in place, by data type, collection by collection. The collections
 * found in the database count, not the config's list: one with no rule is dropped.
 *
 * The run stops before it changes anything when the config has a field it cannot place, when the
 * flag ceiling is passed, or when an option is wrong. After that it works in batches. If it fails
 * half way the database is in a mixed state and must be thrown away, never copied on.
 */
export async function scrubDatabase(options: ScrubDatabaseOptions): Promise<ScrubReport> {
  assertKey(options.key)
  const batchSize = options.batchSize ?? 500
  if (!Number.isInteger(batchSize) || batchSize < 1) throw new ScrubConfigError('batchSize must be a whole number of 1 or more')
  const postalLength = options.postalCodeLength ?? 3
  const cityNames = options.cityNames === undefined ? DEFAULT_CITY_NAMES : options.cityNames
  assertCityNames(cityNames)
  const flag = options.flag
  if (flag) {
    if (typeof flag.collection !== 'string' || flag.collection === '') throw new ScrubConfigError('flag: the collection is required')
    if (typeof flag.latestFlagChanges !== 'function') throw new ScrubConfigError('flag: latestFlagChanges is required')
    if (!Number.isInteger(flag.maxFlagged) || flag.maxFlagged < 0) {
      throw new ScrubConfigError('flag: maxFlagged must be a whole number of 0 or more')
    }
    if (flag.isEligible !== undefined && typeof flag.isEligible !== 'function') {
      throw new ScrubConfigError('flag: isEligible must be a function')
    }
  }

  const plan = buildPlan(options.config, {
    ...options,
    personCollections: [...(options.personCollections ?? []), ...(flag ? [flag.collection] : [])],
  })
  if (plan.untyped.length + plan.stale.length + plan.missingSubject.length + plan.invalidSubject.length > 0) {
    throw new ScrubCoverageError(
      `the config has ${plan.untyped.length} untyped fields, ${plan.stale.length} stale declarations, ` +
        `${plan.missingSubject.length} person links missing from subject or staff and ${plan.invalidSubject.length} invalid subject entries`,
      plan,
    )
  }
  const flagName = flag?.name ?? DEFAULT_FLAG_NAME
  const flagTarget = flag ? plan.targets.find((t) => t.kind === 'collection' && t.slug === flag.collection) : undefined
  if (flag && (!flagTarget || !flagTarget.level.byName.has(flagName))) {
    throw new ScrubConfigError(`flag: the collection ${JSON.stringify(flag.collection)} has no field ${JSON.stringify(flagName)}`)
  }

  const report: ScrubReport = {
    collections: {},
    flagged: { total: 0, copiedReal: 0, forcedToScrub: { 'no-audit-entry': 0, 'latest-change-not-flagged': 0, 'not-eligible': 0 }, unflagged: 0 },
    fellToDefault: [...plan.info.fellToDefault],
    overrides: [...plan.info.overrides],
    overridesRefused: [...plan.info.overridesRefused],
    collectionStatements: [...plan.info.statements],
  }

  // The flag read comes first: the scrub changes the audit collection.
  const flagState = flag ? await readFlags(options.db, flag, report) : undefined

  const byName = new Map<string, Target>()
  const versionsOf = new Map<string, Target>()
  const globals = new Map<string, Target>()
  for (const t of plan.targets) {
    if (t.kind === 'collection') {
      byName.set(t.mongoName, t)
      versionsOf.set(versionsCollectionName(t.mongoName), t)
    } else {
      globals.set(t.slug, t)
      versionsOf.set(versionsCollectionName(t.slug), t)
    }
  }
  const hostDropped = new Set(options.dropCollections ?? [])
  const subject = new Map<string, ReadonlySet<string>>(Object.entries(options.subject ?? {}).map(([k, v]) => [k, new Set(v)]))
  const migrations: Level = keepLevel(['name', 'batch'])

  const infos = await options.db.listCollections({}, { nameOnly: false }).toArray()
  const names = infos.filter((i) => !i.name.startsWith('system.')).map((i) => ({ name: i.name, type: i.type }))

  // Every collection that will be rewritten has its ids checked before anything is written or dropped, so a bad id in a
  // later collection leaves the database as it was.
  for (const { name, type } of names) {
    if (type === 'view' || hostDropped.has(name)) continue
    if (Object.hasOwn(PAYLOAD_OWN_COLLECTIONS, name) && PAYLOAD_OWN_COLLECTIONS[name as keyof typeof PAYLOAD_OWN_COLLECTIONS] === 'drop') continue
    assertSafeIds(name, (await options.db.collection(name).find({}, { projection: { _id: 1 } }).toArray()).map((d) => d._id))
  }

  for (const { name, type } of names) {
    const dropWhole = async (reason: string, kind: CollectionReport['kind']): Promise<void> => {
      const r = emptyCollectionReport(kind, 'dropped')
      r.reason = reason
      r.read = type === 'view' ? 0 : await options.db.collection(name).countDocuments({})
      r.dropped = r.read
      await options.db.dropCollection(name)
      report.collections[name] = r
    }
    if (type === 'view') {
      await dropWhole('view', 'other')
      continue
    }
    if (Object.hasOwn(PAYLOAD_OWN_COLLECTIONS, name) && PAYLOAD_OWN_COLLECTIONS[name as keyof typeof PAYLOAD_OWN_COLLECTIONS] === 'drop') {
      await dropWhole('payload-own', 'payload-own')
      continue
    }
    if (hostDropped.has(name)) {
      await dropWhole('listed-by-host', 'other')
      continue
    }

    const make = (kind: CollectionReport['kind']): { r: CollectionReport; ctx: DocContext } => {
      const r = emptyCollectionReport(kind, 'scrubbed')
      report.collections[name] = r
      return { r, ctx: { key: options.key, mode: 'scrub', counts: newDocCounts(), postalLength, cityNames } }
    }

    if (name === 'payload-migrations') {
      const { r, ctx } = make('payload-own')
      await rewrite(options.db, name, batchSize, r, (doc) => scrubDocument(migrations, doc, ctx))
      mergeCounts(r, ctx)
      continue
    }

    if (name === GLOBALS_COLLECTION) {
      if (globals.size === 0) {
        await dropWhole('no-global-has-a-rule', 'globals')
        continue
      }
      const { r, ctx } = make('globals')
      await rewrite(options.db, name, batchSize, r, (doc) => {
        const t = typeof doc.globalType === 'string' ? globals.get(doc.globalType) : undefined
        // A global the config does not have is dropped.
        return t ? scrubDocument(t.level, doc, ctx, new Set(['globalType'])) : null
      })
      mergeCounts(r, ctx)
      continue
    }

    const own = byName.get(name)
    if (own) {
      const { r, ctx } = make('collection')
      const isFlag = flagState !== undefined && own.slug === flagState.collection
      const subjectPaths = own.person ? undefined : subject.get(own.slug)
      await rewrite(options.db, name, batchSize, r, (doc) => {
        let mode: DocMode = 'scrub'
        let category: 'real' | 'mixed' | 'scrubbed' = 'scrubbed'
        if (isFlag) {
          if (flagState.kept.has(idKey(doc._id))) {
            mode = 'real'
            category = 'real'
          }
        } else if (subjectPaths && subjectPaths.size > 0 && flagState) {
          // First pass only finds the person links. The second pass writes.
          const links: Link[] = []
          scrubDocument(own.level, doc, { ...ctx, counts: newDocCounts(), subjectPaths, links })
          if (links.length > 0) {
            const kept = links.filter((l) => l.collection === flagState.collection && flagState.kept.has(idKey(l.id))).length
            if (kept === links.length) {
              mode = 'real'
              category = 'real'
            } else if (kept > 0) category = 'mixed'
          }
        }
        const out = scrubDocument(own.level, doc, { ...ctx, mode })
        if (isFlag && Object.hasOwn(out, flagState.name)) out[flagState.name] = mode === 'real'
        if (category === 'real') {
          r.recordsReal++
          options.onRecordKeptReal?.(name, doc._id)
        }
        else if (category === 'mixed') r.recordsMixed++
        else r.recordsScrubbed++
        return out
      })
      mergeCounts(r, ctx)
      continue
    }

    const parent = versionsOf.get(name)
    if (parent) {
      // The parent's plan applies under `version`. A snapshot is always scrubbed, even of a flagged record.
      const { r, ctx } = make('versions')
      const flagForVersion = flagState && parent.kind === 'collection' && parent.slug === flagState.collection ? flagState.name : undefined
      await rewrite(options.db, name, batchSize, r, (doc) => {
        r.recordsScrubbed++
        return scrubVersionDocument(parent.level, doc, ctx, flagForVersion)
      })
      mergeCounts(r, ctx)
      continue
    }

    await dropWhole(VERSIONS_NAME.test(name) ? 'version-parent-missing' : 'no-rule', 'other')
  }
  return report
}
