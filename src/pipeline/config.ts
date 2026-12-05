import type { Document } from 'mongodb'
import type { ScrubDatabaseOptions } from '../engine/run.js'
import type { ScrubConfigInput } from '../plan.js'

// What the host's `scrub.config.ts` exports. The pipeline reads it with a dynamic import.

export type PostCopyCommand =
  | {
      name: string
      // Runs in this process. A throw counts as a failure. Nothing it prints is kept.
      run: () => Promise<void> | void
    }
  | {
      name: string
      // A program and its arguments, run without a shell. Its output is thrown away and a non-zero exit is a failure.
      command: string
      args?: string[]
    }

export type CarryOver = {
  // The collection on the target database.
  collection: string
  // Which documents survive. Left out, every document in the collection does.
  filter?: Document
}

export type ScrubCopyConfig = {
  // The built Payload config, or a promise of it (Payload's `buildConfig` returns one).
  payloadConfig: ScrubConfigInput | Promise<ScrubConfigInput>
  // The options handed to the scrub engine: flag, subject, person collections, dropped collections and so on.
  // The database, the config and the key are filled in by the pipeline.
  scrub?: Omit<ScrubDatabaseOptions, 'db' | 'config' | 'key' | 'onRecordKeptReal'>

  source: {
    // A path to a `mongodump --archive` file. A URL is refused.
    archive: string
    // The database name inside the archive.
    db: string
    // The host the archive came from, if the host wants it compared with the target and temp hosts.
    host?: string
    // The newest archive older than this is refused.
    maxAgeHours: number
    // True when the archive was made with `--gzip`.
    gzip?: boolean
  }

  temp: {
    // A throwaway MongoDB on this machine. A host that is not loopback is refused.
    uri: string
    // Left out, a name is made for the run.
    db?: string
  }

  target: {
    uri: string
    db: string
    // The pipeline refuses any target database or host that is not listed here.
    allowedDbs: string[]
    allowedHosts: string[]
  }

  // A document the host places in every allowed target, and never in the source. It is carried over
  // by the pipeline, so the swap does not remove it.
  sentinel: { collection: string; id: unknown }

  // Documents on the target that survive a copy, such as test-only accounts.
  carryOver?: CarryOver[]

  // Commands to run after the swap. The old collections are dropped only after all of them succeed.
  postCopy?: PostCopyCommand[]

  // The host's gate. The swap refuses to start unless this returns true.
  isMaintenanceOn: () => boolean | Promise<boolean>

  // Where the manifest, the swap journal and the reports live. It must outlive one run.
  stateDir: string
  // Where report.json and report.md are written. Default: `<stateDir>/report`.
  reportDir?: string
  // Where scratch files go. Default: the system temp folder.
  scratchDir?: string

  // Free bytes on the target. Left out, the copy reads them from `dbStats`, and stops if the server does not say.
  targetFreeBytes?: () => Promise<number> | number

  // Collection name prefixes. Defaults: `_scrub_stage_` and `_scrub_prev_`.
  stagePrefix?: string
  prevPrefix?: string
}

// Gives the config its type in the host's file. It returns what it is given.
export function defineScrubCopyConfig(config: ScrubCopyConfig): ScrubCopyConfig {
  return config
}
