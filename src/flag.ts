import { ScrubConfigError } from './types.js'

// The flag field is a plain Payload checkbox field definition. Nothing here imports Payload,
// so the shapes below are the small part of Payload's types this file relies on.

export type FlagChange<Doc = Record<string, unknown>> = {
  doc: Doc
  previous: boolean
  next: boolean
  req: unknown
}

export type FlagOptions<Doc = Record<string, unknown>> = {
  /** Field name. Defaults to `keepReal`. */
  name?: string
  /** Admin label. Defaults to "Keep my real data on test copies". */
  label?: string
  /** A Payload field-access object. The plugin carries no role names, so the host supplies this. */
  access?: Record<string, unknown>
  /**
   * Says whether this record may be flagged at all. Pure: it gets the raw document and nothing
   * else, since it also runs in the copy tool. Left out, nothing is eligible.
   */
  isEligible?: (doc: Doc) => boolean
  /** Runs when the flag changes. The host writes its own audit entry here. */
  onFlagChange?: (change: FlagChange<Doc>) => void | Promise<void>
  /** Make the field read-only in the admin, for example everywhere except production. */
  readOnly?: boolean
}

export const DEFAULT_FLAG_NAME = 'keepReal'
export const DEFAULT_FLAG_LABEL = 'Keep my real data on test copies'

/**
 * Whether a record may be flagged. Fails closed: a missing function, a function that throws,
 * and any answer other than exactly `true` all mean not eligible.
 */
export function evaluateEligibility<Doc>(isEligible: ((doc: Doc) => boolean) | undefined, doc: Doc): boolean {
  if (typeof isEligible !== 'function') return false
  try {
    return (isEligible(doc) as unknown) === true
  } catch {
    return false
  }
}

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

type ValidateArgs = { data?: unknown; siblingData?: unknown }
type HookArgs = { value?: unknown; previousValue?: unknown; data?: unknown; siblingData?: unknown; req?: unknown }

export type FlagField = {
  name: string
  type: 'checkbox'
  label: string
  defaultValue: false
  index: false
  access?: Record<string, unknown>
  admin: { readOnly: boolean; position: 'sidebar'; description: string; disableListColumn: false; disableListFilter: false }
  custom: { scrubFlag: true }
  validate: (value: unknown, args?: ValidateArgs) => true | string
  hooks: { afterChange: Array<(args: HookArgs) => Promise<unknown> | unknown> }
}

/**
 * The checkbox the plugin adds to the person collection. It defaults to off, so a new,
 * migrated or imported record is unflagged. The validate hook refuses a flag on a record that
 * is not eligible. Leaving a flag off is always allowed.
 */
export function flagField<Doc = Record<string, unknown>>(options: FlagOptions<Doc> = {}): FlagField {
  const name = options.name ?? DEFAULT_FLAG_NAME
  if (!FIELD_NAME.test(name)) throw new ScrubConfigError(`flag: ${JSON.stringify(name)} is not a usable field name`)
  if (options.isEligible !== undefined && typeof options.isEligible !== 'function') {
    throw new ScrubConfigError('flag: isEligible must be a function')
  }
  if (options.onFlagChange !== undefined && typeof options.onFlagChange !== 'function') {
    throw new ScrubConfigError('flag: onFlagChange must be a function')
  }
  const { isEligible, onFlagChange } = options

  const field: FlagField = {
    name,
    type: 'checkbox',
    label: options.label ?? DEFAULT_FLAG_LABEL,
    defaultValue: false,
    index: false,
    admin: {
      readOnly: options.readOnly === true,
      position: 'sidebar',
      description: 'When on, this record is copied to test sites as it is. Off by default.',
      disableListColumn: false,
      disableListFilter: false,
    },
    custom: { scrubFlag: true },
    validate: (value, args) => {
      if (value === false || value === undefined || value === null) return true
      if (value !== true) return 'The flag must be on or off.'
      const doc = (args?.data ?? args?.siblingData ?? {}) as Doc
      return evaluateEligibility(isEligible, doc) ? true : 'This record cannot be kept real on test copies.'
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
  if (options.access !== undefined) field.access = options.access
  return field
}
