// Data types, their rules, the defaults from Payload field types, and the tag helpers.
// Pure data and pure functions: no Payload import, no database.

export const RULES = ['keep', 'fake', 'text', 'coarse', 'drop', 'placeholder', 'structure'] as const
export type Rule = (typeof RULES)[number]

/** What each data type does to its value. See docs/design.md. */
export const DATA_TYPE_RULES = {
  email: 'fake',
  'person-name': 'fake',
  'org-name': 'fake',
  phone: 'fake',
  'street-address': 'fake',
  'street-line': 'fake',
  'postal-code': 'coarse',
  'geo-point': 'coarse',
  'birth-date': 'coarse',
  'free-text': 'text',
  'url-personal': 'fake',
  upload: 'placeholder',
  secret: 'drop',
  'network-id': 'drop',
  label: 'keep',
  'public-url': 'keep',
  json: 'drop',
  'json-structure': 'structure',
} as const satisfies Record<string, Rule>

export type DataType = keyof typeof DATA_TYPE_RULES
export const DATA_TYPES = Object.keys(DATA_TYPE_RULES) as DataType[]

export function isDataType(value: unknown): value is DataType {
  return typeof value === 'string' && Object.hasOwn(DATA_TYPE_RULES, value)
}

export function ruleFor(type: DataType): Rule {
  return DATA_TYPE_RULES[type]
}

/** What a Payload field type defaults to when it carries no tag. */
export type FieldDefault =
  | { kind: 'type'; type: DataType }
  | { kind: 'keep' }
  | { kind: 'checkbox' }
  | { kind: 'context' }
  | { kind: 'container' }
  | { kind: 'text' }
  | { kind: 'none' }

export const PAYLOAD_FIELD_DEFAULTS: Readonly<Record<string, FieldDefault>> = {
  email: { kind: 'type', type: 'email' },
  textarea: { kind: 'type', type: 'free-text' },
  richText: { kind: 'type', type: 'free-text' },
  point: { kind: 'type', type: 'geo-point' },
  upload: { kind: 'type', type: 'upload' },
  relationship: { kind: 'keep' },
  join: { kind: 'keep' },
  checkbox: { kind: 'checkbox' },
  number: { kind: 'context' },
  date: { kind: 'context' },
  select: { kind: 'context' },
  radio: { kind: 'context' },
  group: { kind: 'container' },
  array: { kind: 'container' },
  blocks: { kind: 'container' },
  tabs: { kind: 'container' },
  row: { kind: 'container' },
  collapsible: { kind: 'container' },
  ui: { kind: 'container' },
  text: { kind: 'text' },
  code: { kind: 'none' },
  json: { kind: 'none' },
}

/** A field type the table does not list has no default. */
export function defaultFor(fieldType: string): FieldDefault {
  return Object.hasOwn(PAYLOAD_FIELD_DEFAULTS, fieldType)
    ? (PAYLOAD_FIELD_DEFAULTS[fieldType] as FieldDefault)
    : { kind: 'none' }
}

/** Where the city in a fake street address comes from: real US city names or made-up ones. */
export const CITY_NAMES = ['real', 'made-up'] as const
export type CityNames = (typeof CITY_NAMES)[number]
export const DEFAULT_CITY_NAMES: CityNames = 'real'

export class ScrubConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ScrubConfigError'
  }
}

/** Stops on a city setting that is not in `CITY_NAMES`. */
export function assertCityNames(value: unknown): asserts value is CityNames {
  if (!(CITY_NAMES as readonly unknown[]).includes(value)) {
    throw new ScrubConfigError(`cityNames must be one of ${CITY_NAMES.join(', ')}`)
  }
}

/* ---------- tag helpers ---------- */

export type ScrubOverride = { rule: Rule; reason: string }
export type CollectionTagKind = 'no-personal-data' | 'public'
export type CollectionTag = { kind: CollectionTagKind; reason: string }

/** `{ scrub: 'email' }`, for a field's `custom` property. */
export function scrubTag(type: DataType): { scrub: DataType } {
  if (!isDataType(type)) throw new ScrubConfigError(`scrubTag: unknown data type ${JSON.stringify(type)}`)
  return { scrub: type }
}

/** A field-level override of the rule. The reason is required and appears in the report. */
export function scrubOverride(rule: Rule, reason: string): { scrubOverride: ScrubOverride } {
  if (!(RULES as readonly string[]).includes(rule)) {
    throw new ScrubConfigError(`scrubOverride: unknown rule ${JSON.stringify(rule)}`)
  }
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new ScrubConfigError('scrubOverride: a reason is required')
  }
  return { scrubOverride: { rule, reason: reason.trim() } }
}

/** A statement about a whole collection, for the collection's `custom` property. */
export function scrubCollection(kind: CollectionTagKind, reason: string): { scrubCollection: CollectionTag } {
  if (kind !== 'no-personal-data' && kind !== 'public') {
    throw new ScrubConfigError(`scrubCollection: unknown kind ${JSON.stringify(kind)}`)
  }
  if (typeof reason !== 'string' || reason.trim() === '') {
    throw new ScrubConfigError('scrubCollection: a reason is required')
  }
  return { scrubCollection: { kind, reason: reason.trim() } }
}

/** Reads a collection tag from `custom`. A missing or malformed tag reads as no tag. */
export function readCollectionTag(custom: unknown): CollectionTag | undefined {
  if (typeof custom !== 'object' || custom === null || !Object.hasOwn(custom, 'scrubCollection')) return undefined
  const raw = (custom as { scrubCollection?: Partial<CollectionTag> | null }).scrubCollection
  if (!raw || typeof raw !== 'object' || (raw.kind !== 'no-personal-data' && raw.kind !== 'public')) return undefined
  if (typeof raw.reason !== 'string' || raw.reason.trim() === '') return undefined
  return { kind: raw.kind, reason: raw.reason }
}

/* ---------- resolving one field ---------- */

export type FieldLike = { name?: string; type: string; custom?: unknown }

export type ResolveContext = {
  /** The field sits in a person collection (every auth collection, plus the host's list). */
  personCollection: boolean
  /** The collection carries `scrubCollection('no-personal-data', ...)`. */
  noPersonalData: boolean
  /** Stop on an untagged `text` field instead of scrubbing it as free text. */
  strictText?: boolean
  /** This is the plugin's own flag field. */
  isFlagField?: boolean
}

export type UntypedReason =
  | 'no-type'
  | 'unknown-field-type'
  | 'unknown-tag'
  | 'tag-on-container'
  | 'strict-text'
  | 'needs-tag-in-person-collection'
  | 'needs-tag-or-collection-statement'
  | 'invalid-override'

export type Resolved =
  | { status: 'container' }
  | {
      status: 'typed'
      /** Absent when the field keeps by its Payload type alone (relationship, join, checkbox, collection statement). */
      type?: DataType
      rule: Rule
      source: 'tag' | 'default' | 'collection'
      /** True when an untagged `text` field fell to free-text. The report lists these. */
      fellToDefault: boolean
      override?: ScrubOverride
      /** True when an override tried to change a secret and was ignored. */
      overrideRefused?: boolean
    }
  | { status: 'untyped'; reason: UntypedReason }

/**
 * Decides what happens to one field. A field it cannot place comes back as `untyped`,
 * which the walker (a later slice) turns into a failure. Nothing here guesses.
 */
export function resolveField(field: FieldLike, ctx: ResolveContext): Resolved {
  const def = defaultFor(field.type)
  // Only the field's own properties count, so nothing is read off the prototype chain.
  const rawCustom = typeof field.custom === 'object' && field.custom !== null ? field.custom : {}
  const custom: { scrub?: unknown; scrubOverride?: unknown } = {}
  if (Object.hasOwn(rawCustom, 'scrub')) custom.scrub = (rawCustom as { scrub?: unknown }).scrub
  if (Object.hasOwn(rawCustom, 'scrubOverride')) {
    custom.scrubOverride = (rawCustom as { scrubOverride?: unknown }).scrubOverride
  }
  const hasTag = custom.scrub !== undefined

  if (def.kind === 'container') {
    return hasTag ? { status: 'untyped', reason: 'tag-on-container' } : { status: 'container' }
  }

  let type: DataType | undefined
  let rule: Rule
  let source: 'tag' | 'default' | 'collection' = 'default'
  let fellToDefault = false

  if (hasTag) {
    if (!isDataType(custom.scrub)) return { status: 'untyped', reason: 'unknown-tag' }
    type = custom.scrub
    rule = ruleFor(type)
    source = 'tag'
  } else if (def.kind === 'type') {
    type = def.type
    rule = ruleFor(type)
  } else if (def.kind === 'keep') {
    rule = 'keep'
  } else if (def.kind === 'checkbox') {
    if (ctx.personCollection && !ctx.isFlagField) {
      return { status: 'untyped', reason: 'needs-tag-in-person-collection' }
    }
    rule = 'keep'
  } else if (def.kind === 'context') {
    if (ctx.personCollection) return { status: 'untyped', reason: 'needs-tag-in-person-collection' }
    if (!ctx.noPersonalData) return { status: 'untyped', reason: 'needs-tag-or-collection-statement' }
    rule = 'keep'
    source = 'collection'
  } else if (def.kind === 'text') {
    if (ctx.strictText) return { status: 'untyped', reason: 'strict-text' }
    type = 'free-text'
    rule = ruleFor(type)
    fellToDefault = true
  } else {
    return {
      status: 'untyped',
      reason: Object.hasOwn(PAYLOAD_FIELD_DEFAULTS, field.type) ? 'no-type' : 'unknown-field-type',
    }
  }

  const result: Extract<Resolved, { status: 'typed' }> = { status: 'typed', type, rule, source, fellToDefault }

  if (custom.scrubOverride !== undefined) {
    const ov = custom.scrubOverride as Partial<ScrubOverride> | null
    const valid =
      typeof ov === 'object' &&
      ov !== null &&
      typeof ov.reason === 'string' &&
      ov.reason.trim() !== '' &&
      typeof ov.rule === 'string' &&
      (RULES as readonly string[]).includes(ov.rule)
    if (!valid) return { status: 'untyped', reason: 'invalid-override' }
    const override = ov as ScrubOverride
    if (type === 'secret') {
      // A host cannot weaken a secret. The override is ignored and the report says so.
      result.overrideRefused = true
    } else {
      // These rules need a faker or a walk that only the type itself carries.
      const typeBound =
        override.rule === 'fake' ||
        override.rule === 'coarse' ||
        override.rule === 'placeholder' ||
        override.rule === 'structure'
      if (typeBound && rule !== override.rule) return { status: 'untyped', reason: 'invalid-override' }
      result.rule = override.rule
      result.override = override
    }
  }
  return result
}
