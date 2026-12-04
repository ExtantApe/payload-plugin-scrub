import { ScrubConfigError } from './types.js'

// The flag field is a plain Payload checkbox field definition. Nothing here imports Payload,
// so the shapes below are the small part of Payload's types this file relies on.

export type FlagChange<Doc = Record<string, unknown>> = {
  doc: Doc
  previous: boolean
  next: boolean
  req: unknown
}

export type FlagAccess = (args: unknown) => boolean | Promise<boolean>

export type ReadRecord<Doc> = (args: {
  id: string | number
  req: unknown
}) => Doc | null | undefined | Promise<Doc | null | undefined>

export type FlagOptions<Doc = Record<string, unknown>> = {
  /** Field name. Defaults to `keepReal`. */
  name?: string
  /** Admin label. Defaults to "Keep my real data on test copies". */
  label?: string
  /**
   * Who may turn the flag on or off. A Payload field-access function, applied to create and update.
   * Only an exact `true` grants access.
   * Required: the plugin carries no role names, so the host decides.
   */
  access: FlagAccess
  /**
   * Says whether a stored record may be flagged at all. Pure: it gets the record as stored and
   * nothing else, since it also runs in the copy tool. Left out, nothing is eligible.
   */
  isEligible?: (doc: Doc) => boolean
  /**
   * Loads the stored record by id, for the eligibility check. Required unless `collection` is
   * given, in which case the record is read with `req.payload.findByID`.
   */
  readRecord?: ReadRecord<Doc>
  /** The slug of the collection the flag sits in. Used by the default record reader. */
  collection?: string
  /** Runs when the flag changes. The host writes its own audit entry here. */
  onFlagChange?: (change: FlagChange<Doc>) => void | Promise<void>
  /** Make the field read-only in the admin, for example everywhere except production. */
  readOnly?: boolean
}

export const DEFAULT_FLAG_NAME = 'keepReal'
export const DEFAULT_FLAG_LABEL = 'Keep my real data on test copies'

/**
 * Whether a record may be flagged. A missing function, a function that throws, and any answer
 * other than exactly `true` all mean not eligible.
 */
export function evaluateEligibility<Doc>(isEligible: ((doc: Doc) => boolean) | undefined, doc: Doc): boolean {
  if (typeof isEligible !== 'function') return false
  try {
    return (isEligible(doc) as unknown) === true
  } catch {
    return false
  }
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * The stored record with the incoming changes laid over it. Plain objects merge key by key, so a
 * save that sends part of a group keeps the rest of the stored group. Arrays and other values
 * replace. The keys `__proto__`, `constructor` and `prototype` are skipped. Neither input is changed.
 */
export function mergeRecord(stored: unknown, incoming: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const source of [stored, incoming]) {
    if (typeof source !== 'object' || source === null || Array.isArray(source)) continue
    for (const key of Object.keys(source)) {
      if (UNSAFE_KEYS.has(key)) continue
      const next = (source as Record<string, unknown>)[key]
      const prev = out[key]
      out[key] = isPlainObject(next) ? mergeRecord(isPlainObject(prev) ? prev : {}, next) : next
    }
  }
  return out
}

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
const REFUSED = 'This record cannot be kept real on test copies.'

type ValidateArgs = { id?: unknown; data?: unknown; siblingData?: unknown; req?: unknown }
type HookArgs = { value?: unknown; previousValue?: unknown; data?: unknown; siblingData?: unknown; req?: unknown }

export type FlagField = {
  name: string
  type: 'checkbox'
  label: string
  defaultValue: false
  index: false
  access: { create: FlagAccess; update: FlagAccess }
  admin: {
    readOnly: boolean
    position: 'sidebar'
    description: string
    disableListColumn: false
    disableListFilter: false
  }
  custom: { scrubFlag: true }
  validate: (value: unknown, args?: ValidateArgs) => Promise<true | string>
  hooks: { afterChange: Array<(args: HookArgs) => Promise<unknown> | unknown> }
}

/**
 * The checkbox the plugin adds to the person collection. It defaults to off, so a new, migrated
 * or imported record is unflagged. Turning it on is refused unless the record stored under that id is
 * eligible and the record as it will be after the save (stored values with the incoming changes
 * applied) is eligible too. A new record, a missing id, a record that cannot be read, a reader that
 * throws, and a result that is not a single record with the requested id are all refused. Leaving the flag off
 * is always allowed.
 */
export function flagField<Doc = Record<string, unknown>>(options: FlagOptions<Doc>): FlagField {
  const name = options.name ?? DEFAULT_FLAG_NAME
  if (!FIELD_NAME.test(name) || RESERVED_NAMES.has(name)) {
    throw new ScrubConfigError(`flag: ${JSON.stringify(name)} is not a usable field name`)
  }
  if (typeof options.access !== 'function') {
    throw new ScrubConfigError('flag: access is required and must be a function that says who may change the flag')
  }
  if (options.isEligible !== undefined && typeof options.isEligible !== 'function') {
    throw new ScrubConfigError('flag: isEligible must be a function')
  }
  if (options.onFlagChange !== undefined && typeof options.onFlagChange !== 'function') {
    throw new ScrubConfigError('flag: onFlagChange must be a function')
  }
  if (options.readRecord !== undefined && typeof options.readRecord !== 'function') {
    throw new ScrubConfigError('flag: readRecord must be a function')
  }
  const { isEligible, onFlagChange, access, collection } = options
  let readRecord: ReadRecord<Doc>
  if (options.readRecord) {
    readRecord = options.readRecord
  } else if (typeof collection === 'string' && collection !== '') {
    readRecord = async ({ id, req }) => {
      const payload = (req as { payload?: { findByID?: (args: unknown) => Promise<Doc> } } | null)?.payload
      if (!payload || typeof payload.findByID !== 'function') return undefined
      return payload.findByID({ collection, id, depth: 0, overrideAccess: true, req })
    }
  } else {
    throw new ScrubConfigError(
      'flag: give a readRecord function or the collection slug, so the stored record can be checked',
    )
  }

  // The host's answer counts only when it is exactly true. Anything else, or a throw, denies.
  const strictAccess: FlagAccess = async (args) => {
    try {
      return (await access(args)) === true
    } catch {
      return false
    }
  }

  return {
    name,
    type: 'checkbox',
    label: options.label ?? DEFAULT_FLAG_LABEL,
    defaultValue: false,
    index: false,
    access: { create: strictAccess, update: strictAccess },
    admin: {
      readOnly: options.readOnly === true,
      position: 'sidebar',
      description: 'When on, this record is copied to test sites as it is. Off by default.',
      disableListColumn: false,
      disableListFilter: false,
    },
    custom: { scrubFlag: true },
    validate: async (value, args) => {
      if (value === false || value === undefined || value === null) return true
      if (value !== true) return 'The flag must be on or off.'
      const id = args?.id
      if (!((typeof id === 'string' && id !== '') || (typeof id === 'number' && Number.isFinite(id)))) return REFUSED
      let stored: Doc | null | undefined
      try {
        stored = await readRecord({ id, req: args?.req })
      } catch {
        return REFUSED
      }
      if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return REFUSED
      const storedId = (stored as { id?: unknown }).id
      if (
        !Object.hasOwn(stored, 'id') ||
        (typeof storedId !== 'string' && typeof storedId !== 'number') ||
        String(storedId) !== String(id)
      ) {
        return REFUSED
      }
      // Both the record as stored and the record as it will be after this save must be eligible.
      const incoming = typeof args?.data === 'object' && args.data !== null && !Array.isArray(args.data) ? args.data : {}
      const merged = { ...mergeRecord(stored, incoming), [name]: true } as Doc
      if (!evaluateEligibility(isEligible, stored)) return REFUSED
      return evaluateEligibility(isEligible, merged) ? true : REFUSED
    },
    hooks: {
      afterChange: [
        async ({ value, previousValue, data, siblingData, req }) => {
          const next = value === true
          const previous = previousValue === true
          if (next !== previous && onFlagChange) {
            await onFlagChange({ doc: (data ?? siblingData ?? {}) as Doc, previous, next, req })
          }
          return value
        },
      ],
    },
  }
}
