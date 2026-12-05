import type { DataType } from '../types.js'

// The in-memory report of one engine run. It holds counts, paths and the host's own reasons.
// It never holds a stored value, an id or a fake.

export type CollectionAction = 'scrubbed' | 'dropped'

export type CollectionReport = {
  /** `collection`, `versions`, `globals`, `payload-own`, or `other` for a collection with no rule. */
  kind: 'collection' | 'versions' | 'globals' | 'payload-own' | 'other'
  action: CollectionAction
  /** Why a dropped collection was dropped. */
  reason?: string
  read: number
  written: number
  /** Whole documents removed. */
  dropped: number
  /** Stored keys with no field definition, and block types the config no longer has. */
  unknownKeysDropped: number
  /** Values dropped because their shape did not fit the rule, for example a number where a name was expected. */
  unexpectedShapeDropped: number
  /** Values changed or dropped, by data type. Kept values are not counted. */
  fieldsScrubbed: Partial<Record<DataType, number>>
  /** Records that kept their real values, mixed records and fully scrubbed records. */
  recordsReal: number
  recordsMixed: number
  recordsScrubbed: number
  /** Real email addresses kept on records copied real. */
  realEmailsKept: number
}

export type FlagReason = 'no-audit-entry' | 'latest-change-not-flagged' | 'not-eligible'

export type FlagReport = {
  /** The flag collection's records with the flag on. */
  total: number
  copiedReal: number
  forcedToScrub: Record<FlagReason, number>
  /** Records in the flag collection with the flag off. */
  unflagged: number
}

export type ScrubReport = {
  collections: Record<string, CollectionReport>
  flagged: FlagReport
  /** `<slug>.<path>` of untagged `text` fields scrubbed as free text. */
  fellToDefault: string[]
  /** Overrides in use, with the host's reasons. */
  overrides: Array<{ at: string; rule: string; reason: string }>
  /** Overrides on a `secret` field. They were ignored. */
  overridesRefused: string[]
  /** Collection statements the host made, with their reasons. */
  collectionStatements: Array<{ slug: string; kind: string; reason: string }>
}

export function emptyCollectionReport(kind: CollectionReport['kind'], action: CollectionAction): CollectionReport {
  return {
    kind,
    action,
    read: 0,
    written: 0,
    dropped: 0,
    unknownKeysDropped: 0,
    unexpectedShapeDropped: 0,
    fieldsScrubbed: {},
    recordsReal: 0,
    recordsMixed: 0,
    recordsScrubbed: 0,
    realEmailsKept: 0,
  }
}
