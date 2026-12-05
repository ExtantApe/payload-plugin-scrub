import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'

// The manifest and the swap journal. Both are small JSON files in the host's state folder, written whole and renamed
// into place after every change, so a killed run leaves a readable file. They hold names and paths, never values.

export type ManifestEntry =
  | { kind: 'path'; path: string }
  | { kind: 'temp-database'; db: string }
  | { kind: 'stage-collection'; db: string; name: string }

export type ManifestData = { version: 1; runId: string; startedAt: string; entries: ManifestEntry[] }

// Writes the whole file to a temporary name, flushes it to disk, renames it into place, and then flushes the folder, so
// a change that returned is still there after a kill or a power cut.
function writeAtomic(file: string, data: unknown): void {
  const tmp = `${file}.tmp`
  const fd = openSync(tmp, 'w', 0o600)
  try {
    writeSync(fd, JSON.stringify(data, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmp, file)
  try {
    const dir = openSync(dirname(file), 'r')
    try {
      fsyncSync(dir)
    } finally {
      closeSync(dir)
    }
  } catch {
    // Some systems cannot flush a folder. The file itself is already flushed.
  }
}

function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined
  return JSON.parse(readFileSync(file, 'utf8'))
}

// An entry that is null, or anything but an object, would otherwise surface later as a TypeError or a vague refusal.
function assertEntry(entry: unknown, index: number, file: 'manifest' | 'journal'): void {
  if (entry === null || entry === undefined) throw new Error(`the ${file} has an empty entry at position ${index}`)
  if (typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`the ${file} has an entry that is not an object at position ${index}`)
}

export class Manifest {
  static file(stateDir: string): string {
    return join(stateDir, 'manifest.json')
  }

  private constructor(
    private readonly file: string,
    readonly data: ManifestData,
  ) {}

  // Starts a manifest for this run. It is written at once, before anything is created.
  static start(stateDir: string, runId: string): Manifest {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const m = new Manifest(Manifest.file(stateDir), { version: 1, runId, startedAt: new Date().toISOString(), entries: [] })
    writeAtomic(m.file, m.data)
    return m
  }

  // The manifest an earlier run left, or undefined.
  static readPrevious(stateDir: string): ManifestData | undefined {
    const raw = readJson(Manifest.file(stateDir))
    if (raw === undefined) return undefined
    const data = raw as Partial<ManifestData>
    if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('the manifest in the state folder is not one this version wrote')
    data.entries.forEach((e, i) => assertEntry(e, i, 'manifest'))
    return data as ManifestData
  }

  // Records what the run is about to create. The entry is on disk before the thing exists.
  add(entry: ManifestEntry): void {
    this.data.entries.push(entry)
    writeAtomic(this.file, this.data)
  }

  static remove(stateDir: string): void {
    rmSync(Manifest.file(stateDir), { force: true })
  }
}

// The names of the stage collections this tool has recorded on a target, kept apart from the manifest. The manifest is
// removed once a clean-up finishes, but a tool killed while it restored can leave a collection behind after that. The
// ledger stays until a run sees no stage collection left on the target, so a later run can tell a collection this
// tool made from one it did not. It holds names only.
export type LedgerData = { version: 1; db: string; names: string[] }

export class StageLedger {
  static file(stateDir: string): string {
    return join(stateDir, 'stage-ledger.json')
  }

  static read(stateDir: string): LedgerData | undefined {
    const raw = readJson(StageLedger.file(stateDir))
    if (raw === undefined) return undefined
    const data = raw as Partial<LedgerData>
    if (data.version !== 1 || typeof data.db !== 'string' || !Array.isArray(data.names) || !data.names.every((n) => typeof n === 'string')) {
      throw new Error('the stage ledger in the state folder is not one this version wrote')
    }
    return data as LedgerData
  }

  // Adds names before the collections exist. A ledger for another database is replaced.
  static add(stateDir: string, db: string, names: string[]): void {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const current = StageLedger.read(stateDir)
    const kept = current && current.db === db ? current.names : []
    writeAtomic(StageLedger.file(stateDir), { version: 1, db, names: [...new Set([...kept, ...names])].sort() })
  }

  static clear(stateDir: string): void {
    rmSync(StageLedger.file(stateDir), { force: true })
  }
}

// `moving` is written before the first rename of a collection, so a run killed between a rename and the next journal
// write still reads as unfinished. For a collection in any state but `untouched`, the rollback looks at the live,
// stage and prev names in the database, whichever of the two renames happened.
export type SwapState = 'untouched' | 'moving' | 'old-moved' | 'new-in-place' | 'done'

export type JournalEntry = {
  // The live collection name on the target.
  name: string
  stage: string
  prev: string
  // False when the target had no collection of that name, so there is nothing to move to `prev`.
  hadLive: boolean
  state: SwapState
}

export type JournalPhase = 'swapping' | 'swapped' | 'complete' | 'rolled-back'

export type JournalData = {
  version: 1
  db: string
  phase: JournalPhase
  // True once the `prev` collections were dropped, after every post-copy command succeeded.
  prevDropped: boolean
  collections: JournalEntry[]
}

export class Journal {
  static file(stateDir: string): string {
    return join(stateDir, 'journal.json')
  }

  private constructor(
    private readonly file: string,
    readonly data: JournalData,
  ) {}

  static start(stateDir: string, db: string, collections: Omit<JournalEntry, 'state'>[]): Journal {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    const j = new Journal(Journal.file(stateDir), {
      version: 1,
      db,
      phase: 'swapping',
      prevDropped: false,
      collections: collections.map((c) => ({ ...c, state: 'untouched' as const })),
    })
    writeAtomic(j.file, j.data)
    return j
  }

  static read(stateDir: string): Journal | undefined {
    const raw = readJson(Journal.file(stateDir))
    if (raw === undefined) return undefined
    const data = raw as Partial<JournalData>
    if (data.version !== 1 || !Array.isArray(data.collections) || typeof data.db !== 'string') {
      throw new Error('the swap journal in the state folder is not one this version wrote')
    }
    data.collections.forEach((e, i) => assertEntry(e, i, 'journal'))
    return new Journal(Journal.file(stateDir), data as JournalData)
  }

  save(): void {
    writeAtomic(this.file, this.data)
  }

  setState(name: string, state: SwapState): void {
    const entry = this.data.collections.find((c) => c.name === name)
    if (!entry) throw new Error('the journal has no such collection')
    entry.state = state
    this.save()
  }

  setPhase(phase: JournalPhase, prevDropped?: boolean): void {
    this.data.phase = phase
    if (prevDropped !== undefined) this.data.prevDropped = prevDropped
    this.save()
  }

  // True while a swap started and has not reached `swapped`.
  get unfinished(): boolean {
    return this.data.phase === 'swapping' && this.data.collections.some((c) => c.state !== 'untouched')
  }

  // True when `prev` collections may still exist from this journal.
  get prevPending(): boolean {
    return this.data.phase === 'swapped' && !this.data.prevDropped
  }
}
