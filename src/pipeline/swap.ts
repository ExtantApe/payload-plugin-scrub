import type { Db } from 'mongodb'
import { CopyFailedError, SwapRollbackError, describeError } from './errors.js'
import type { Journal, SwapState } from './state.js'

// The per-collection swap. Every rename stays inside the target database, since hosted clusters commonly refuse a
// rename across databases. A collection is missing for a moment between its two renames, which is why the pipeline
// requires maintenance mode before it gets here.

// Thrown by a test to stop the swap the way a killed process would: no rollback runs.
export class SimulatedKill extends Error {
  constructor() {
    super('simulated kill')
    this.name = 'SimulatedKill'
  }
}

export type RenameKind = 'old' | 'new'

// Seams for tests. `beforeRename` runs after the intent is on disk and before the rename. `afterRename` runs straight
// after the rename and before the journal is written, which is the moment a kill is hardest on the journal.
export type SwapHooks = {
  beforeRename?: (collection: string, kind: RenameKind) => Promise<void> | void
  afterRename?: (collection: string, kind: RenameKind) => Promise<void> | void
  afterStep?: (collection: string, state: SwapState) => Promise<void> | void
}

async function exists(db: Db, name: string): Promise<boolean> {
  return (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0
}

// Every collection on the target that starts with the prev prefix. An earlier run left these.
export async function findPrev(db: Db, prevPrefix: string): Promise<string[]> {
  const all = await db.listCollections({}, { nameOnly: true }).toArray()
  return all.map((c) => c.name).filter((n) => n.startsWith(prevPrefix)).sort()
}

export type SwapPrefixes = { stage: string; prev: string }

// Thrown inside the swap when the run was asked to stop. It is caught by the swap itself, which rolls back.
class SwapStopRequested extends Error {}

// A journal is a file on disk, so before the swap moves or drops anything it holds every name in it to this run's
// prefixes and to the database it is working on. A name that fits neither is refused and nothing is touched.
export function assertJournalNames(db: Db, journal: Journal, prefixes: SwapPrefixes): void {
  const bad = (why: string): never => {
    throw new CopyFailedError(`the swap journal does not match this run (${why}), so nothing was moved or dropped`)
  }
  if (journal.data.db !== db.databaseName) bad('it names another database')
  if (prefixes.stage === '' || prefixes.prev === '') bad('a prefix is empty')
  const seen = new Set<string>()
  for (const [i, e] of journal.data.collections.entries()) {
    if (e === null || typeof e !== 'object') bad(`the journal has an empty entry at position ${i}`)
    if (typeof e?.name !== 'string' || typeof e.stage !== 'string' || typeof e.prev !== 'string') bad('an entry is not text')
    if (e.name === '' || e.name.startsWith('system.') || e.name.startsWith(prefixes.stage) || e.name.startsWith(prefixes.prev)) bad('a live name is not one the copy makes')
    if (e.stage !== `${prefixes.stage}${e.name}`) bad('a stage name does not have the stage prefix')
    if (e.prev !== `${prefixes.prev}${e.name}`) bad('a previous name does not have the prev prefix')
    if (seen.has(e.name)) bad('a collection is listed twice')
    seen.add(e.name)
  }
}

export async function performSwap(
  db: Db,
  journal: Journal,
  prefixes: SwapPrefixes,
  hooks: SwapHooks = {},
  // Asked before each collection starts. True means stop and roll back. A collection that has started always finishes
  // both of its renames first.
  shouldStop: () => boolean = () => false,
): Promise<void> {
  try {
    assertJournalNames(db, journal, prefixes)
    for (const entry of journal.data.collections) {
      if (shouldStop()) throw new SwapStopRequested('the run was asked to stop')
      // The intent goes to disk before the first rename of this collection.
      journal.setState(entry.name, 'moving')
      if (entry.hadLive) {
        await hooks.beforeRename?.(entry.name, 'old')
        await db.renameCollection(entry.name, entry.prev, { dropTarget: false })
        await hooks.afterRename?.(entry.name, 'old')
      }
      journal.setState(entry.name, 'old-moved')
      await hooks.afterStep?.(entry.name, 'old-moved')
      await hooks.beforeRename?.(entry.name, 'new')
      await db.renameCollection(entry.stage, entry.name, { dropTarget: false })
      await hooks.afterRename?.(entry.name, 'new')
      journal.setState(entry.name, 'new-in-place')
      await hooks.afterStep?.(entry.name, 'new-in-place')
    }
    for (const entry of journal.data.collections) journal.setState(entry.name, 'done')
    journal.setPhase('swapped')
  } catch (error) {
    if (error instanceof SimulatedKill) throw error
    const cause = describeError(error)
    try {
      await rollbackSwap(db, journal, prefixes)
      journal.setPhase('rolled-back')
    } catch (rollbackError) {
      throw new SwapRollbackError(
        `the swap failed (${cause}) and the rollback failed (${describeError(rollbackError)}). ${describeStates(journal)}`,
      )
    }
    if (error instanceof SwapStopRequested) throw new CopyFailedError('the swap was stopped and rolled back. The target has its old collections.')
    throw new CopyFailedError(`the swap failed (${cause}) and was rolled back. The target has its old collections.`)
  }
}

export function describeStates(journal: Journal): string {
  return (
    'Collection states: ' +
    journal.data.collections.map((c) => `${c.name}=${c.state}`).join(', ') +
    '. Previous copies are named ' +
    journal.data.collections.filter((c) => c.hadLive).map((c) => c.prev).join(', ') +
    '.'
  )
}

// Puts the old collections back. It looks at what is in the database, and uses the journal for what the target
// held before. It never drops a `prev` collection. If a collection is in a state it cannot read, it stops and says so.
export async function rollbackSwap(db: Db, journal: Journal, prefixes: SwapPrefixes): Promise<void> {
  assertJournalNames(db, journal, prefixes)
  for (const entry of journal.data.collections) {
    const [live, prev, stage] = await Promise.all([exists(db, entry.name), exists(db, entry.prev), exists(db, entry.stage)])
    if (prev) {
      if (live && stage) throw new CopyFailedError(`${entry.name}: live, stage and prev all exist`)
      if (live) await db.renameCollection(entry.name, entry.stage, { dropTarget: false })
      await db.renameCollection(entry.prev, entry.name, { dropTarget: false })
    } else if (!entry.hadLive) {
      if (live && !stage) await db.renameCollection(entry.name, entry.stage, { dropTarget: false })
    } else if (live && !stage) {
      throw new CopyFailedError(`${entry.name}: the previous copy is gone, so the live collection cannot be told apart from the new one`)
    }
    journal.setState(entry.name, 'untouched')
  }
}

// Drops the previous copies. Only called after every post-copy command succeeded.
export async function dropPrevCollections(db: Db, journal: Journal, prefixes: SwapPrefixes): Promise<number> {
  assertJournalNames(db, journal, prefixes)
  let dropped = 0
  for (const entry of journal.data.collections) {
    if (entry.hadLive && (await exists(db, entry.prev))) {
      await db.dropCollection(entry.prev)
      dropped++
    }
  }
  journal.setPhase('complete', true)
  return dropped
}
