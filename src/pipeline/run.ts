import { randomBytes } from 'node:crypto'
import { basename, isAbsolute, join } from 'node:path'
import { mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { MongoClient, type Db } from 'mongodb'
import { checkCounts, checkCoverage, checkFlags, checkSecrets, checkSpace } from '../checks/checks.js'
import { checkLinks, countLinksTo, scanLinks } from '../checks/links.js'
import { idKey } from '../checks/traverse.js'
import { type CopyReport, writeReport } from '../checks/report.js'
import { activeHashes, collectOriginals, leakSweep } from '../checks/sweep.js'
import { type CheckResult, type Space, checkResult, listLogical } from '../checks/types.js'
import { DEFAULT_FLAG_NAME } from '../flag.js'
import { newRunKey } from '../fakers/seed.js'
import { type PlanOptions, type ScrubConfigInput, buildPlan } from '../plan.js'
import { scrubDatabase } from '../engine/run.js'
import type { ScrubReport } from '../engine/report.js'
import { CITY_NAMES } from '../types.js'
import { findUntypedFields } from '../walk.js'
import { mergeCarryOver, setAside } from './carryover.js'
import type { ScrubCopyConfig } from './config.js'
import { CopyFailedError, CopyRefusedError, SwapRollbackError, describeError } from './errors.js'
import { assertSentinelAbsentFromSource, assertSentinelOnTarget, assertTempServerLoopback, checkArchive, checkTargetNames, removeSystemCollections } from './guard.js'
import { Journal, Manifest, type ManifestData, StageLedger } from './state.js'
import { type SwapHooks, describeStates, dropPrevCollections, findPrev, performSwap, rollbackSwap } from './swap.js'
import { dumpDatabase, killRunningTools, restoreArchive, runCommand } from './tools.js'

export type RunOptions = {
  // Where progress lines go. Default: standard output. They hold counts and names only.
  log?: (line: string) => void
  // A seam for tests, to stop or fail the swap between its steps.
  swapHooks?: SwapHooks
  // A seam for tests: called at the start of each step, with the step name. A run can be paused here.
  onStep?: (step: string) => Promise<void> | void
  // Stop on SIGINT and SIGTERM: remove the temp database and scratch files by manifest, then exit with a non-zero code.
  // Default true. The handlers are removed when the run ends.
  handleSignals?: boolean
}

const DEFAULT_STAGE = '_scrub_stage_'
const DEFAULT_PREV = '_scrub_prev_'
const SCRATCH_PREFIX = 'payload-scrub-'

async function exists(db: Db, name: string): Promise<boolean> {
  return (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0
}

function validate(config: ScrubCopyConfig): { stagePrefix: string; prevPrefix: string } {
  const bad = (msg: string): never => {
    throw new CopyRefusedError('config', msg)
  }
  if (!config || typeof config !== 'object') bad('the config is not an object')
  if (typeof config.isMaintenanceOn !== 'function') bad('isMaintenanceOn must be a function')
  if (typeof config.stateDir !== 'string' || !isAbsolute(config.stateDir)) bad('stateDir must be an absolute path')
  if (typeof config.source?.db !== 'string' || config.source.db === '') bad('source.db is required')
  if (typeof config.temp?.uri !== 'string' || typeof config.target?.uri !== 'string') bad('temp.uri and target.uri are required')
  const stagePrefix = config.stagePrefix ?? DEFAULT_STAGE
  const prevPrefix = config.prevPrefix ?? DEFAULT_PREV
  if (stagePrefix === '' || prevPrefix === '' || stagePrefix.startsWith(prevPrefix) || prevPrefix.startsWith(stagePrefix)) {
    bad('stagePrefix and prevPrefix must be different and neither may start with the other')
  }
  for (const c of config.postCopy ?? []) {
    if (typeof c?.name !== 'string' || c.name === '') bad('every post-copy command needs a name')
    if (!('run' in c && typeof c.run === 'function') && !('command' in c && typeof c.command === 'string')) {
      bad(`post-copy command ${c.name} needs run or command`)
    }
  }
  if (config.target.db === config.temp.db) bad('the temp database name must differ from the target database name')
  // The engine checks this too. Here it stops the run before the archive is restored.
  const cityNames: unknown = config.scrub?.cityNames
  if (cityNames !== undefined && !(CITY_NAMES as readonly unknown[]).includes(cityNames)) {
    bad(`scrub.cityNames must be one of ${CITY_NAMES.join(', ')}`)
  }
  return { stagePrefix, prevPrefix }
}

// The real path of something that exists, or undefined when it does not.
function realPathOrUndefined(path: string): string | undefined {
  try {
    return realpathSync(path)
  } catch {
    return undefined
  }
}

type CleanupContext = {
  tempClient: MongoClient
  targetDb: Db
  protectStage: boolean
  // What this run is willing to remove. The manifest is a file on disk, so each entry is checked against these before
  // anything is dropped.
  stagePrefix: string
  tempDbNames: readonly string[]
  scratchRoot: string
}

// Removes what a manifest lists, and nothing else: no name pattern, no wildcard. An entry that does not match what
// this run would have made (the stage prefix, a temp database name for this state folder, a scratch folder under the
// scratch root) is ignored and reported.
async function cleanupByManifest(
  manifest: ManifestData,
  ctx: CleanupContext,
): Promise<{ removed: number; kept: string[]; ignored: string[] }> {
  let removed = 0
  const kept: string[] = []
  const ignored: string[] = []
  const ignore = (kind: string): void => {
    ignored.push(`a ${kind} entry in the manifest does not match what this tool makes, so it was left alone`)
  }
  for (const entry of [...manifest.entries].reverse()) {
    try {
      if (entry.kind === 'path') {
        // The real path decides, with every link and `..` resolved. It must be a folder with the scratch prefix, directly
        // inside the real scratch folder, and the last part of the recorded path must not be a link.
        // The tool never writes a `..` into a path, and the system and Node can disagree on where one leads after a link.
        const plain = typeof entry.path === 'string' && isAbsolute(entry.path) && !entry.path.split(/[\\/]/).includes('..')
        const real = plain ? realPathOrUndefined(entry.path) : undefined
        if (typeof entry.path !== 'string' || !plain || !basename(entry.path).startsWith(SCRATCH_PREFIX)) {
          ignore('scratch path')
          continue
        }
        if (real === undefined) continue
        const root = realPathOrUndefined(ctx.scratchRoot)
        if (root === undefined || real !== join(root, basename(entry.path))) {
          ignore('scratch path')
          continue
        }
        rmSync(real, { recursive: true, force: true })
        removed++
      } else if (entry.kind === 'temp-database') {
        if (typeof entry.db !== 'string' || !ctx.tempDbNames.includes(entry.db) || entry.db === ctx.targetDb.databaseName) {
          ignore('temp database')
          continue
        }
        await ctx.tempClient.db(entry.db).dropDatabase()
        removed++
      } else if (entry.kind === 'stage-collection') {
        if (entry.db !== ctx.targetDb.databaseName || typeof entry.name !== 'string' || !entry.name.startsWith(ctx.stagePrefix) || entry.name === ctx.stagePrefix) {
          ignore('stage collection')
        } else if (ctx.protectStage) {
          kept.push(`stage collection ${entry.name} (the swap is not finished)`)
        } else if (await exists(ctx.targetDb, entry.name)) {
          await ctx.targetDb.dropCollection(entry.name)
          removed++
        }
      } else {
        ignore('unknown')
      }
    } catch (error) {
      kept.push(`${(entry as { kind: string }).kind} could not be removed (${describeError(error)})`)
    }
  }
  return { removed, kept, ignored }
}

export async function runCopy(config: ScrubCopyConfig, options: RunOptions = {}): Promise<CopyReport> {
  const log = options.log ?? ((line: string) => console.log(line))
  const report: CopyReport = {
    status: 'failed',
    startedAt: new Date().toISOString(),
    finishedAt: '',
    targetTouched: false,
    checks: [],
    stageChecks: [],
    realEmailsKept: 0,
  }
  let step = 'start'
  let tempClient: MongoClient | undefined
  let targetClient: MongoClient | undefined
  let manifest: Manifest | undefined
  let journal: Journal | undefined
  let tempDbName = ''
  let protectStage = false
  let stagePrefixUsed = DEFAULT_STAGE

  const enter = async (name: string): Promise<void> => {
    step = name
    await options.onStep?.(name)
  }

  // Removes what the manifest lists, once. The end of the run and a stop signal both call it, and share the result.
  let cleanupPromise: Promise<void> | undefined
  const cleanupOnce = (): Promise<void> => {
    cleanupPromise ??= (async () => {
      if (!manifest || !tempClient || !targetClient) return
      const protect = protectStage || (journal?.unfinished ?? false)
      const cleaned = await cleanupByManifest(manifest.data, {
        tempClient,
        targetDb: targetClient.db(config.target.db),
        protectStage: protect,
        stagePrefix: stagePrefixUsed,
        tempDbNames: [tempDbName],
        scratchRoot: config.scratchDir ?? tmpdir(),
      })
      report.cleanup = cleaned
      if (cleaned.kept.length === 0) {
        Manifest.remove(config.stateDir)
        // The ledger stays while any stage collection is left on the target.
        const left = (await targetClient.db(config.target.db).listCollections({}, { nameOnly: true }).toArray()).some((c) => c.name.startsWith(stagePrefixUsed))
        if (!left && !protect) StageLedger.clear(config.stateDir)
      }
    })()
    return cleanupPromise
  }

  // SIGINT and SIGTERM: stop the tools that are running, remove the temp database and the scratch files by manifest,
  // write the report, and exit with a non-zero code. A swap that was under way is left for the next run to roll back.
  // A signal that arrives once the swap has started is only recorded. The swap finishes the collection it is on and
  // then rolls back through the journal, and the run exits afterwards. Nothing here touches the stage collections then.
  let stopping = false
  let swapping = false
  let pendingSignal: 'SIGINT' | 'SIGTERM' | undefined
  const exitCode = (signal: 'SIGINT' | 'SIGTERM'): number => (signal === 'SIGINT' ? 130 : 143)
  const onSignal = (signal: 'SIGINT' | 'SIGTERM'): void => {
    if (stopping) return
    if (swapping) {
      pendingSignal ??= signal
      return
    }
    stopping = true
    killRunningTools()
    void (async () => {
      report.status = 'failed'
      report.stoppedAt = step
      report.reason = `stopped by ${signal}`
      try {
        await cleanupOnce()
      } catch {
        // The report below says what was kept.
      }
      report.finishedAt = new Date().toISOString()
      try {
        writeReport(config.reportDir ?? join(config.stateDir, 'report'), report)
      } catch {
        // Nothing more to do.
      }
      process.exit(exitCode(signal))
    })()
  }
  const onInt = (): void => onSignal('SIGINT')
  const onTerm = (): void => onSignal('SIGTERM')
  if (options.handleSignals !== false) {
    process.on('SIGINT', onInt)
    process.on('SIGTERM', onTerm)
  }

  // Runs a check step. A refusal is recorded as a failed check, so the report shows which one stopped the run.
  const guarded = async <T>(id: number, name: string, fn: () => Promise<T> | T): Promise<T> => {
    try {
      const v = await fn()
      report.checks.push(checkResult(id, name, {}, []))
      return v
    } catch (error) {
      if (error instanceof CopyRefusedError) report.checks.push(checkResult(id, name, {}, [error.message]))
      throw error
    }
  }

  try {
    await enter('config')
    const { stagePrefix, prevPrefix } = validate(config)
    stagePrefixUsed = stagePrefix
    const payloadConfig: ScrubConfigInput = await config.payloadConfig
    const scrubOptions = config.scrub ?? {}
    const flag = scrubOptions.flag
    const flagName = flag?.name ?? DEFAULT_FLAG_NAME
    const planOptions: PlanOptions = {
      ...scrubOptions,
      personCollections: [...(scrubOptions.personCollections ?? []), ...(flag ? [flag.collection] : [])],
    }

    await enter('check 1: archive')
    report.archive = await guarded(1, 'Archive', () => checkArchive(config.source))
    await enter('check 2: target and temp host')
    await guarded(2, 'Target allow-list and temp host', () => checkTargetNames(config))

    await enter('check 3: type coverage')
    const walk = findUntypedFields(payloadConfig, planOptions)
    const plan = buildPlan(payloadConfig, planOptions)
    if (walk.untyped.length + walk.stale.length + walk.missingSubject.length + walk.invalidSubject.length > 0) {
      report.checks.push(
        checkResult(3, 'Type coverage', { untypedFields: walk.untyped.length }, [
          `${walk.untyped.length} untyped fields, ${walk.stale.length} stale tags, ${walk.missingSubject.length} person links missing from subject, ${walk.invalidSubject.length} invalid subject entries`,
        ]),
      )
      throw new CopyRefusedError('checks-failed', 'the config has fields the scrub cannot place')
    }

    await enter('connect')
    targetClient = new MongoClient(config.target.uri, { serverSelectionTimeoutMS: 15_000 })
    tempClient = new MongoClient(config.temp.uri, { serverSelectionTimeoutMS: 15_000 })
    await Promise.all([targetClient.connect(), tempClient.connect()])
    const targetDb = targetClient.db(config.target.db)

    await enter('check 2: the members the temp server reports')
    await guarded(2, 'Temp server members', async () =>
      assertTempServerLoopback(await (tempClient as MongoClient).db('admin').command({ hello: 1 })),
    )

    await enter('check 2: sentinel on the target')
    await guarded(2, 'Sentinel on the target', () => assertSentinelOnTarget(targetDb, config.sentinel))

    await enter('earlier run')
    const previous = Manifest.readPrevious(config.stateDir)
    const previousJournal = Journal.read(config.stateDir)
    if (previousJournal) {
      if (previousJournal.data.db !== config.target.db && (previousJournal.unfinished || previousJournal.prevPending)) {
        throw new CopyRefusedError('unfinished-run', 'an earlier run left a swap journal for another database')
      }
      if (previousJournal.unfinished) {
        log('An earlier run stopped during the swap. Rolling its collections back.')
        try {
          await rollbackSwap(targetDb, previousJournal, { stage: stagePrefix, prev: prevPrefix })
          previousJournal.setPhase('rolled-back')
        } catch (error) {
          protectStage = true
          throw new SwapRollbackError(
            `the earlier run stopped during the swap and the rollback failed (${describeError(error)}). ${describeStates(previousJournal)}`,
          )
        }
      }
    }
    if (previous) {
      const cleaned = await cleanupByManifest(previous, {
        tempClient,
        targetDb,
        protectStage: false,
        stagePrefix,
        tempDbNames: [...(config.temp.db ? [config.temp.db] : []), `scrub_temp_${previous.runId}`],
        scratchRoot: config.scratchDir ?? tmpdir(),
      })
      log(`Cleaned up the earlier run: removed ${cleaned.removed} items${cleaned.ignored.length > 0 ? `, ignored ${cleaned.ignored.length} that did not match` : ''}.`)
      if (cleaned.kept.length > 0) throw new CopyRefusedError('unfinished-run', `the earlier run could not be cleaned up fully (${cleaned.kept.length} items kept)`)
      Manifest.remove(config.stateDir)
    }
    // Stage collections an earlier run left after its manifest was gone (a restore that was killed can finish writing
    // after the clean-up). Each one is dropped only if the ledger recorded that exact name for this database and it
    // has the stage prefix. Any other collection with the prefix is not touched, and the run refuses later.
    const ledger = StageLedger.read(config.stateDir)
    if (ledger && ledger.db === config.target.db) {
      const own = new Set(ledger.names.filter((n) => n.startsWith(stagePrefix) && n !== stagePrefix))
      let dropped = 0
      for (const c of await targetDb.listCollections({}, { nameOnly: true }).toArray()) {
        if (own.has(c.name)) {
          await targetDb.dropCollection(c.name)
          dropped++
        }
      }
      if (dropped > 0) log(`Dropped ${dropped} stage collections an earlier run left, each one named in the stage ledger.`)
    }
    if ((await targetDb.listCollections({}, { nameOnly: true }).toArray()).every((c) => !c.name.startsWith(stagePrefix))) StageLedger.clear(config.stateDir)
    const leftPrev = await findPrev(targetDb, prevPrefix)
    if (leftPrev.length > 0) {
      throw new CopyRefusedError(
        'prev-left',
        `previous copies from an earlier run are still on the target (${leftPrev.join(', ')}). Roll back or drop them by hand, since they may hold the only old copy`,
      )
    }

    // From here the run creates things, and the manifest lists each one before it exists.
    const runId = randomBytes(6).toString('hex')
    manifest = Manifest.start(config.stateDir, runId)
    const scratch = join(config.scratchDir ?? tmpdir(), `${SCRATCH_PREFIX}${runId}`)
    manifest.add({ kind: 'path', path: scratch })
    mkdirSync(scratch, { recursive: true, mode: 0o700 })
    tempDbName = config.temp.db ?? `scrub_temp_${runId}`
    const tempDb = tempClient.db(tempDbName)
    if ((await tempDb.listCollections({}, { nameOnly: true }).toArray()).length > 0) {
      throw new CopyRefusedError('temp-not-empty', 'the temp database already holds collections this run did not make')
    }
    manifest.add({ kind: 'temp-database', db: tempDbName })

    await enter('restore the archive')
    log('Restoring the archive into the temp database.')
    await restoreArchive({
      scratchDir: scratch,
      uri: config.temp.uri,
      archive: config.source.archive,
      gzip: config.source.gzip,
      fromDb: config.source.db,
      toDb: tempDbName,
    })
    await guarded(2, 'Sentinel absent from the source', () => assertSentinelAbsentFromSource(tempDb, config.sentinel))
    await removeSystemCollections(tempDb)

    await enter('read the source')
    const key = newRunKey()
    const tempSpace: Space = { db: tempDb, prefix: '' }
    const sourceCounts: Record<string, number> = {}
    for (const info of await tempDb.listCollections({}, { nameOnly: false }).toArray()) {
      if (info.name.startsWith('system.')) continue
      sourceCounts[info.name] = info.type === 'view' ? 0 : await tempDb.collection(info.name).countDocuments({})
    }
    const originals = await collectOriginals(tempSpace, plan, key)
    const brokenBefore = (await scanLinks(tempSpace, plan)).broken

    await enter('scrub')
    log('Scrubbing the temp database.')
    const keptReal = new Map<string, Set<string>>()
    const engine: ScrubReport = await scrubDatabase({
      ...scrubOptions,
      db: tempDb,
      config: payloadConfig,
      key,
      onRecordKeptReal: (collection, id) => {
        let set = keptReal.get(collection)
        if (!set) keptReal.set(collection, (set = new Set()))
        set.add(String(id))
      },
    })
    report.engine = engine
    report.realEmailsKept = Object.values(engine.collections).reduce((n, c) => n + c.realEmailsKept, 0)

    await enter('checks on the temp copy')
    const flagInfo = flag ? { collection: flag.collection, name: flagName, maxFlagged: flag.maxFlagged } : undefined
    const active = activeHashes(originals, keptReal)
    const temp: CheckResult[] = [
      await checkCoverage(walk, tempSpace, engine),
      await checkCounts(tempSpace, sourceCounts, engine),
      await leakSweep(tempSpace, plan, active, key, keptReal),
      await checkSecrets(tempSpace, plan),
      await checkFlags(tempSpace, engine, flagInfo, keptReal),
      checkLinks(brokenBefore, (await scanLinks(tempSpace, plan)).broken),
    ]

    // Check 9 needs sizes. The stage copy is about the size of the temp database, and the previous copies about the
    // size of the target's current collections.
    const tempStats = await tempDb.command({ dbStats: 1 })
    const targetStats = await targetDb.command({ dbStats: 1 })
    const needStage = Number(tempStats.storageSize ?? 0) + Number(tempStats.indexSize ?? 0)
    const needPrev = Number(targetStats.storageSize ?? 0) + Number(targetStats.indexSize ?? 0)
    // Whatever the host or the server says is passed on as it is. The check accepts only a finite number of bytes.
    let targetFree: unknown
    if (config.targetFreeBytes) {
      try {
        targetFree = await config.targetFreeBytes()
      } catch {
        targetFree = undefined
      }
    } else if (typeof targetStats.fsTotalSize === 'number' && typeof targetStats.fsUsedSize === 'number') {
      targetFree = targetStats.fsTotalSize - targetStats.fsUsedSize
    }
    temp.push(checkSpace({ scratchDir: scratch, needScratch: Number(tempStats.dataSize ?? 0), targetFree, needStage, needPrev }))
    report.checks.push(...temp)
    const failed = temp.filter((c) => !c.passed)
    if (failed.length > 0) {
      throw new CopyRefusedError('checks-failed', `${failed.length} checks failed (${failed.map((c) => c.id).join(', ')}); the target was not touched`)
    }
    log(`Checks 1 to 9 passed on the temp copy.`)

    // The stage copy. From the first restore on, the target has stage collections in it.
    await enter('dump the temp copy')
    const logical = await listLogical(tempSpace)
    const archive = join(scratch, 'scrubbed.archive')
    await removeSystemCollections(tempDb)
    await dumpDatabase({ scratchDir: scratch, uri: config.temp.uri, db: tempDbName, archive })
    const existingStage = (await targetDb.listCollections({}, { nameOnly: true }).toArray()).filter((c) => c.name.startsWith(stagePrefix))
    if (existingStage.length > 0) throw new CopyRefusedError('stage-exists', 'collections with the stage prefix are already on the target and this run did not make them')

    await enter('restore the stage copy')
    const carry = await setAside(targetDb, config.carryOver ?? [], config.sentinel)
    const stageNamesMade = [...new Set([...logical, ...carry.keys()])].map((name) => `${stagePrefix}${name}`)
    // The ledger and the manifest both list each stage collection before it exists.
    StageLedger.add(config.stateDir, config.target.db, stageNamesMade)
    for (const name of stageNamesMade) manifest.add({ kind: 'stage-collection', db: config.target.db, name })
    report.targetTouched = true
    log('Restoring the scrubbed copy into the target under the stage prefix.')
    await restoreArchive({ scratchDir: scratch, uri: config.target.uri, archive, fromDb: tempDbName, toDb: config.target.db, collectionPrefix: stagePrefix })

    await enter('carry-over')
    const merged = await mergeCarryOver(targetDb, stagePrefix, carry)
    const stageSpace: Space = { db: targetDb, prefix: stagePrefix }
    const carryIds = new Map<string, Set<string>>()
    for (const [name, docs] of carry) if (docs.length > 0) carryIds.set(name, new Set(docs.map((d) => String(d._id))))
    const carryReport: NonNullable<CopyReport['carryOver']> = {}
    for (const [name, c] of merged) carryReport[name] = { added: c.added, replaced: c.replaced }
    report.carryOver = carryReport
    // A scrubbed row that a carry-over document replaced must not be linked from any other record, or those records
    // would now point at the carried document.
    const replacedRows = new Map<string, Set<string>>()
    for (const [name, c] of merged) if (c.replacedIds.length > 0) replacedRows.set(name, new Set(c.replacedIds.map((id) => idKey(id))))
    if (replacedRows.size > 0) {
      const linked = await countLinksTo(stageSpace, plan, replacedRows, carryIds)
      if (linked > 0) {
        report.stageChecks.push(
          checkResult(10, 'Carry-over replaces no linked row', { replacedRows: [...replacedRows.values()].reduce((n, set) => n + set.size, 0), linksToReplaced: linked }, [
            `${linked} links in other records point at a scrubbed row that a carry-over document replaced`,
          ]),
        )
        throw new CopyRefusedError('carry-over', 'a carry-over document replaces a scrubbed row that other records link to')
      }
    }
    const carryLinks = await scanLinks(stageSpace, plan, { only: carryIds })
    if ([...carryLinks.broken.values()].reduce((a, b) => a + b, 0) > 0) {
      report.stageChecks.push(checkLinks(new Map(), carryLinks.broken, 10, 'Carry-over documents link to rows that exist'))
      throw new CopyRefusedError('carry-over', 'a carry-over document links to a row that is no longer in the copy')
    }

    await enter('check 10: the stage copy')
    const adjust = new Map([...merged].map(([n, c]) => [n, { added: c.added, removed: c.replaced }]))
    const skip = new Map<string, Set<string>>()
    for (const m of [keptReal, carryIds]) for (const [n, ids] of m) skip.set(n, new Set([...(skip.get(n) ?? []), ...ids]))
    const stage: CheckResult[] = [
      await checkCounts(stageSpace, sourceCounts, engine, adjust, 10, 'Stage copy: document counts'),
      await leakSweep(stageSpace, plan, active, key, skip),
      await checkSecrets(stageSpace, plan, 10, 'Stage copy: no secrets'),
      await checkFlags(stageSpace, engine, flagInfo, keptReal, carryIds.get(flag?.collection ?? '') ?? new Set()),
      checkLinks(brokenBefore, (await scanLinks(stageSpace, plan)).broken, 10, 'Stage copy: no new broken links'),
    ]
    for (const c of stage) c.id = 10
    report.stageChecks.push(...stage)
    const stageFailed = stage.filter((c) => !c.passed)
    if (stageFailed.length > 0) throw new CopyRefusedError('checks-failed', `${stageFailed.length} checks failed on the stage copy; the live collections were not touched`)
    log('The stage copy passed the same checks.')

    await enter('maintenance mode')
    if ((await config.isMaintenanceOn()) !== true) {
      throw new CopyRefusedError('maintenance-off', 'maintenance mode is off, so the swap will not start. The live collections were not touched')
    }
    const nowPrev = await findPrev(targetDb, prevPrefix)
    if (nowPrev.length > 0) throw new CopyRefusedError('prev-left', `previous copies appeared on the target (${nowPrev.join(', ')})`)

    await enter('swap')
    const stageNames = (await targetDb.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => n.startsWith(stagePrefix)).sort()
    const entries = []
    for (const stageName of stageNames) {
      const name = stageName.slice(stagePrefix.length)
      entries.push({ name, stage: stageName, prev: `${prevPrefix}${name}`, hadLive: await exists(targetDb, name) })
    }
    swapping = true
    journal = Journal.start(config.stateDir, config.target.db, entries)
    log(`Swapping ${entries.length} collections.`)
    try {
      await performSwap(targetDb, journal, { stage: stagePrefix, prev: prevPrefix }, options.swapHooks, () => pendingSignal !== undefined)
      if (pendingSignal !== undefined) {
        // The swap got to the end before the signal was looked at. The post-copy commands have not run, so put the old
        // collections back, the same as a swap that was stopped part way.
        try {
          await rollbackSwap(targetDb, journal, { stage: stagePrefix, prev: prevPrefix })
          journal.setPhase('rolled-back')
        } catch (rollbackError) {
          throw new SwapRollbackError(`the run was stopped by ${pendingSignal} and the rollback failed (${describeError(rollbackError)}). ${describeStates(journal)}`)
        }
        throw new CopyFailedError('the swap finished and was rolled back because the run was stopped. The target has its old collections.')
      }
    } catch (error) {
      if (error instanceof SwapRollbackError) protectStage = true
      else if ((error as { name?: string }).name === 'SimulatedKill') protectStage = true
      throw error
    } finally {
      swapping = false
    }
    const swapped = new Set(entries.map((e) => e.name))
    const others = (await targetDb.listCollections({}, { nameOnly: true }).toArray()).filter(
      (c) => !c.name.startsWith('system.') && !swapped.has(c.name) && !c.name.startsWith(prevPrefix) && !c.name.startsWith(stagePrefix),
    )
    report.swap = {
      db: config.target.db,
      state: 'swapped',
      collections: journal.data.collections.map((c) => ({ name: c.name, prev: c.hadLive ? c.prev : null, state: c.state })),
      prevDropped: false,
      leftInPlace: others.length,
    }

    await enter('post-copy commands')
    report.postCopy = []
    for (const cmd of config.postCopy ?? []) {
      try {
        if ('run' in cmd) await cmd.run()
        else await runCommand(cmd.command, cmd.args ?? [])
        report.postCopy.push({ name: cmd.name, ok: true })
      } catch (error) {
        report.postCopy.push({ name: cmd.name, ok: false })
        throw new CopyFailedError(`the post-copy command ${cmd.name} failed (${describeError(error)}). The previous copies stay on the target`)
      }
    }
    await enter('drop the previous copies')
    await dropPrevCollections(targetDb, journal, { stage: stagePrefix, prev: prevPrefix })
    report.swap.state = 'complete'
    report.swap.prevDropped = true
    report.status = 'passed'
    delete report.stoppedAt
    log('The copy is done. The previous copies were dropped.')
  } catch (error) {
    report.status = error instanceof CopyRefusedError ? 'refused' : 'failed'
    report.stoppedAt = step
    report.reason = pendingSignal !== undefined ? `stopped by ${pendingSignal}: ${describeError(error)}` : describeError(error)
    log(`Stopped at ${step}: ${report.reason}`)
    if (journal && !report.swap) {
      report.swap = {
        db: config.target.db,
        state: journal.data.phase === 'swapped' ? 'swapped' : journal.unfinished ? 'unfinished' : 'rolled-back',
        collections: journal.data.collections.map((c) => ({ name: c.name, prev: c.hadLive ? c.prev : null, state: c.state })),
        prevDropped: false,
        leftInPlace: 0,
      }
    } else if (journal && report.swap) {
      report.swap.state = 'swapped'
    }
  } finally {
    process.off('SIGINT', onInt)
    process.off('SIGTERM', onTerm)
    await cleanupOnce().catch(() => {})
    await Promise.allSettled([tempClient?.close(), targetClient?.close()])
    report.finishedAt = new Date().toISOString()
    try {
      const where = writeReport(config.reportDir ?? join(config.stateDir, 'report'), report)
      log(`Report: ${where.md}`)
    } catch {
      log('The report could not be written.')
    }
    if (pendingSignal !== undefined) process.exit(exitCode(pendingSignal))
  }
  return report
}
