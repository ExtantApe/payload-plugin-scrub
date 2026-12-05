import { ScrubEngineError } from '../engine/run.js'
import { ScrubConfigError } from '../types.js'

// Errors of the copy pipeline. Their messages hold names, counts and plain reasons. They never hold a stored value,
// a connection string or the output of mongodump or mongorestore, which can print document values.

export type RefusalCode =
  | 'archive'
  | 'target-not-allowed'
  | 'target-is-source'
  | 'sentinel'
  | 'temp-host'
  | 'maintenance-off'
  | 'prev-left'
  | 'checks-failed'
  | 'temp-not-empty'
  | 'stage-exists'
  | 'carry-over'
  | 'unfinished-run'
  | 'config'

/** The run stopped on purpose, before the target was touched or while a safe state could still be kept. */
export class CopyRefusedError extends Error {
  constructor(
    readonly code: RefusalCode,
    message: string,
  ) {
    super(message)
    this.name = 'CopyRefusedError'
  }
}

/** A step failed after the target was touched. The journal says what state each collection is in. */
export class CopyFailedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CopyFailedError'
  }
}

/** The swap failed and the rollback failed too. The report lists the collections and their states. */
export class SwapRollbackError extends CopyFailedError {
  constructor(message: string) {
    super(message)
    this.name = 'SwapRollbackError'
  }
}

/**
 * A short description of an error that is safe to print. Driver errors can quote a duplicate value and tool errors
 * can quote the command line, so only the error's name and its numeric code are used for them.
 */
export function describeError(error: unknown): string {
  // The engine's own errors name collections and counts, never a value.
  if (error instanceof CopyRefusedError || error instanceof CopyFailedError || error instanceof ScrubEngineError || error instanceof ScrubConfigError) {
    return error.message
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code
    const codeName = (error as { codeName?: unknown }).codeName
    const parts = [error.name]
    if (typeof code === 'number' || typeof code === 'string') parts.push(`code ${String(code).slice(0, 40)}`)
    if (typeof codeName === 'string') parts.push(codeName.slice(0, 60))
    return parts.join(' ')
  }
  return 'an unknown error'
}
