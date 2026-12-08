import {
  coarseBirthDate,
  coarseCoordinate,
  coarsePoint,
  coarsePostalCode,
  fakeEmail,
  fakeOrgName,
  fakePersonName,
  fakePersonalUrl,
  fakePhone,
  fakeStreetAddress,
  fakeStreetLine,
  fakeUniqueText,
  scrubText,
} from '../fakers/index.js'
import type { RunKey } from '../fakers/seed.js'
import { type ArrayNode, type BlocksNode, type Level, type LeafNode, type PlanNode, SYSTEM_KEYS } from '../plan.js'
import type { CityNames, DataType } from '../types.js'

// Scrubs one stored document by its plan. The result is a new object built only from what the plan
// knows: a stored key with no field definition is never copied. Nothing here reads the database.

export const OMIT: unique symbol = Symbol('omit')

/** `real` keeps fake, text, coarse and structure values as written. `drop` rules still apply. */
export type DocMode = 'scrub' | 'real'

export type Link = { collection: string | undefined; id: unknown }

export type DocCounts = {
  unknownKeysDropped: number
  unexpectedShapeDropped: number
  fieldsScrubbed: Partial<Record<DataType, number>>
  realEmailsKept: number
}

export function newDocCounts(): DocCounts {
  return { unknownKeysDropped: 0, unexpectedShapeDropped: 0, fieldsScrubbed: {}, realEmailsKept: 0 }
}

export type DocContext = {
  key: RunKey
  mode: DocMode
  counts: DocCounts
  postalLength: number
  /** Left out, real city names. */
  cityNames?: CityNames
  /** Field paths that name a person. Links found there are pushed to `links`. */
  subjectPaths?: ReadonlySet<string>
  links?: Link[]
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const ITEM_KNOWN: ReadonlySet<string> = new Set(['id'])
const BLOCK_KNOWN: ReadonlySet<string> = new Set(['id', 'blockType', 'blockName'])
const NO_KEYS: ReadonlySet<string> = new Set()

// The strings that are structure (node types, alignment, list kinds), by key. Only these exact values are kept inside
// text and rich text. Any other string under the same key is content and goes through the fake: `alicesmith2017` under
// `tag` is a handle, not a heading.
const STRUCTURAL_STRINGS: Record<string, ReadonlySet<string>> = {
  type: new Set(['root', 'paragraph', 'heading', 'text', 'linebreak', 'tab', 'link', 'autolink', 'list', 'listitem', 'quote', 'horizontalrule', 'upload', 'relationship', 'block', 'inlineBlock', 'code', 'code-highlight', 'table', 'tablerow', 'tablecell']),
  format: new Set(['', 'left', 'center', 'right', 'justify', 'start', 'end']),
  direction: new Set(['ltr', 'rtl']),
  mode: new Set(['normal', 'token', 'segmented']),
  tag: new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol']),
  listType: new Set(['bullet', 'number', 'check']),
}
// Structure numbers, by Lexical node type: the keys each node type owns, with the whole numbers it can hold. A number
// is kept only on a node of a known type, under a key that type owns, inside its range. Every other number is content
// and becomes 0, so a phone number under `value` or `format` does not survive, and neither does a number on a node of
// a type the host made up.
type Range = readonly [number, number]
const VERSION: Range = [0, 20]
const FORMAT_BITS: Range = [0, 1023]
const INDENT: Range = [0, 64]
const ELEMENT: Record<string, Range> = { version: VERSION, indent: INDENT }
const TEXTLIKE: Record<string, Range> = { version: VERSION }
const NODE_NUMBERS: Record<string, Record<string, Range>> = {
  root: { ...ELEMENT, format: FORMAT_BITS },
  paragraph: { ...ELEMENT, format: FORMAT_BITS, textFormat: FORMAT_BITS },
  heading: { ...ELEMENT, format: FORMAT_BITS },
  quote: { ...ELEMENT, format: FORMAT_BITS },
  list: { ...ELEMENT, format: FORMAT_BITS, start: [0, 9999] },
  listitem: { ...ELEMENT, format: FORMAT_BITS, value: [0, 9999] },
  link: { ...ELEMENT, format: FORMAT_BITS },
  autolink: { ...ELEMENT, format: FORMAT_BITS },
  table: { ...ELEMENT, format: FORMAT_BITS },
  tablerow: { ...ELEMENT, format: FORMAT_BITS },
  tablecell: { ...ELEMENT, format: FORMAT_BITS, colSpan: [1, 100], rowSpan: [1, 100], headerState: [0, 7] },
  text: { ...TEXTLIKE, format: FORMAT_BITS, detail: [0, 15] },
  linebreak: TEXTLIKE,
  tab: { ...TEXTLIKE, format: FORMAT_BITS, detail: [0, 15] },
  horizontalrule: TEXTLIKE,
  upload: TEXTLIKE,
  relationship: TEXTLIKE,
  block: TEXTLIKE,
  inlineBlock: TEXTLIKE,
}
function structureNumbersOf(node: Record<string, unknown>): Record<string, Range> | undefined {
  const type = node.type
  return typeof type === 'string' && Object.hasOwn(NODE_NUMBERS, type) ? NODE_NUMBERS[type] : undefined
}
function keepNumber(n: number, owned: Record<string, Range> | undefined, key: string | undefined): boolean {
  const range = key !== undefined && owned !== undefined && Object.hasOwn(owned, key) ? owned[key] : undefined
  return range !== undefined && Number.isInteger(n) && n >= range[0] && n <= range[1]
}
const ID_BSON = new Set(['ObjectId', 'ObjectID'])
const NUMBER_BSON = new Set(['Decimal128', 'Int32', 'Double', 'Long', 'Timestamp'])

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function bsonTag(value: unknown): string | undefined {
  const tag = (value as { _bsontype?: unknown } | null)?._bsontype
  return typeof tag === 'string' ? tag : undefined
}

function scalarish(value: unknown): boolean {
  return !Array.isArray(value) && !isPlainObject(value)
}

// Every string inside a value goes through `fn`, except short structural strings under structural keys. Numbers become
// 0, except that rich text (`keepStructure`) keeps the structure numbers Lexical writes. Number and date types of the
// database become 0 and the epoch: inside free Json they are content too.
function deep(value: unknown, fn: (s: string) => string, keepStructure: boolean, key?: string, owned?: Record<string, Range>): unknown {
  if (typeof value === 'string') {
    return key !== undefined && STRUCTURAL_STRINGS[key]?.has(value) ? value : fn(value)
  }
  // A number under a content key (an age, a phone stored as a number, a coordinate) is content: it becomes 0.
  if (typeof value === 'number') return keepStructure && keepNumber(value, owned, key) ? value : 0
  if (value === null || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((v) => deep(v, fn, keepStructure, key))
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    const mine = keepStructure ? structureNumbersOf(value) : undefined
    for (const k of Object.keys(value)) {
      if (UNSAFE_KEYS.has(k)) continue
      // `fields` holds a block's own fields, named by the host. They are content, so no structure key keeps a number there.
      out[k] = deep(value[k], fn, keepStructure && k !== 'fields', k, mine)
    }
    return out
  }
  // An id inside Json is a link, not content. A date or a number type of the database is content. Any other object
  // type is not understood, so it goes.
  if (value instanceof Date) return new Date(0)
  const tag = bsonTag(value)
  if (tag !== undefined && ID_BSON.has(tag)) return value
  if (tag !== undefined && NUMBER_BSON.has(tag)) return 0
  return null
}

function mapMany<T>(value: unknown, fn: (v: T) => unknown): unknown {
  return Array.isArray(value) ? value.map((v) => fn(v as T)) : fn(value as T)
}

function fakeFileName(key: RunKey, name: string): string {
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(name)?.[0] ?? ''
  const base = fakeUniqueText(key, name)
  return base === '' ? '' : `${base}${ext}`
}

function fakeByType(type: DataType | undefined, value: unknown, ctx: DocContext): unknown {
  const key = ctx.key
  const s = (fn: (k: RunKey, v: string) => string) => mapMany<string>(value, (v) => fn(key, v))
  switch (type) {
    case 'email':
      return s(fakeEmail)
    case 'person-name':
      return s(fakePersonName)
    case 'org-name':
      return s(fakeOrgName)
    case 'phone':
      return s(fakePhone)
    case 'url-personal':
      return s(fakePersonalUrl)
    case 'street-line':
      return s(fakeStreetLine)
    case 'street-address':
      return mapMany<string>(value, (v) => {
        const a = fakeStreetAddress(key, v, ctx.cityNames)
        return a === '' ? '' : `${a.line1}, ${a.city}`
      })
    default:
      throw new TypeError('fake: no faker for this type')
  }
}

function isCoordinatePair(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === 'number')
}

function coarseGeoValue(value: unknown): unknown {
  if (Array.isArray(value)) return coarsePoint(value as [number, number])
  if (isPlainObject(value) && Array.isArray(value.coordinates)) {
    return { type: 'Point', coordinates: coarsePoint(value.coordinates as [number, number]) }
  }
  throw new TypeError('geo-point: expected a point')
}

function coarseByType(node: LeafNode, value: unknown, ctx: DocContext): unknown {
  switch (node.resolved.type) {
    case 'postal-code':
      return mapMany<string>(value, (v) => coarsePostalCode(v, ctx.postalLength))
    case 'geo-point':
      return node.axis
        ? mapMany<number>(value, (v) => coarseCoordinate(v, node.axis as 'lat' | 'lon'))
        : isCoordinatePair(value)
          ? coarseGeoValue(value)
          : mapMany(value, coarseGeoValue)
    case 'birth-date':
      return mapMany<Date | string>(value, (v) =>
        v instanceof Date ? coarseBirthDate(ctx.key, v) : coarseBirthDate(ctx.key, v as string),
      )
    default:
      throw new TypeError('coarse: no rule for this type')
  }
}

function textRule(node: LeafNode, value: unknown, ctx: DocContext): unknown {
  const fn = node.unique ? (s: string) => fakeUniqueText(ctx.key, s) : scrubText
  if (typeof value === 'string') return fn(value)
  if (Array.isArray(value) || isPlainObject(value)) return deep(value, fn, node.fieldType === 'richText')
  throw new TypeError('text: expected text')
}

function count(ctx: DocContext, type: DataType | undefined): void {
  const t = type ?? 'label'
  ctx.counts.fieldsScrubbed[t] = (ctx.counts.fieldsScrubbed[t] ?? 0) + 1
}

function collectLinks(node: LeafNode, value: unknown, out: Link[]): void {
  if (value === null || value === undefined) return
  if (Array.isArray(value)) {
    for (const v of value) collectLinks(node, v, out)
    return
  }
  if (isPlainObject(value)) {
    if (Object.hasOwn(value, 'relationTo') && Object.hasOwn(value, 'value')) {
      out.push({ collection: String(value.relationTo), id: value.value })
      return
    }
    if (node.localized) {
      for (const v of Object.values(value)) collectLinks(node, v, out)
      return
    }
  }
  const targets = node.relationTo ?? []
  out.push({ collection: targets.length === 1 ? targets[0] : undefined, id: value })
}

function scrubLeaf(node: LeafNode, value: unknown, ctx: DocContext): unknown {
  if (node.relationTo && ctx.subjectPaths?.has(node.path) && ctx.links) collectLinks(node, value, ctx.links)
  const { rule, type } = node.resolved

  if (node.system === 'file-url') {
    if (value === null) return null
    count(ctx, type)
    return OMIT
  }
  if (node.system === 'file-name') {
    // File names can hold personal names, so this applies to flagged records too.
    if (value === null) return null
    if (typeof value !== 'string') {
      ctx.counts.unexpectedShapeDropped++
      return OMIT
    }
    count(ctx, type)
    return fakeFileName(ctx.key, value)
  }
  if (rule === 'drop') {
    count(ctx, type)
    return OMIT
  }
  if (value === null) return null
  if (rule === 'keep' || rule === 'placeholder') return value
  if (ctx.mode === 'real') {
    if (type === 'email') {
      ctx.counts.realEmailsKept += Array.isArray(value)
        ? value.filter((v) => typeof v === 'string' && v.trim() !== '').length
        : typeof value === 'string' && value.trim() !== ''
          ? 1
          : 0
    }
    return value
  }
  try {
    let out: unknown
    if (rule === 'fake') out = fakeByType(type, value, ctx)
    else if (rule === 'coarse') out = coarseByType(node, value, ctx)
    else out = textRule(node, value, ctx) // text and structure
    count(ctx, type ?? (rule === 'text' ? 'free-text' : undefined))
    return out
  } catch (e) {
    if (e instanceof TypeError || e instanceof RangeError) {
      ctx.counts.unexpectedShapeDropped++
      return OMIT
    }
    throw e
  }
}

function scrubObject(
  level: Level,
  obj: Record<string, unknown>,
  ctx: DocContext,
  known: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(k)) {
      ctx.counts.unknownKeysDropped++
      continue
    }
    const node = level.byName.get(k)
    const v = obj[k]
    if (node) {
      const r = scrubNode(node, v, ctx)
      if (r !== OMIT) out[k] = r
    } else if (known.has(k) && scalarish(v)) {
      out[k] = v
    } else {
      ctx.counts.unknownKeysDropped++
    }
  }
  return out
}

function scrubItems(node: ArrayNode, value: unknown, ctx: DocContext): unknown {
  if (value === null) return null
  if (!Array.isArray(value)) {
    ctx.counts.unexpectedShapeDropped++
    return OMIT
  }
  const out: unknown[] = []
  for (const item of value) {
    if (!isPlainObject(item)) {
      ctx.counts.unexpectedShapeDropped++
      continue
    }
    out.push(scrubObject(node.children, item, ctx, ITEM_KNOWN))
  }
  return out
}

function scrubBlocks(node: BlocksNode, value: unknown, ctx: DocContext): unknown {
  if (value === null) return null
  if (!Array.isArray(value)) {
    ctx.counts.unexpectedShapeDropped++
    return OMIT
  }
  const out: unknown[] = []
  for (const item of value) {
    const type = isPlainObject(item) ? item.blockType : undefined
    const level = typeof type === 'string' && node.blocks.has(type) ? node.blocks.get(type) : undefined
    if (!isPlainObject(item) || !level) {
      // A block type the config no longer has: the whole block goes.
      ctx.counts.unknownKeysDropped++
      continue
    }
    const scrubbed = scrubObject(level, item, ctx, BLOCK_KNOWN)
    if (typeof item.blockName === 'string' && ctx.mode === 'scrub') {
      scrubbed.blockName = scrubText(item.blockName)
      count(ctx, 'free-text')
    }
    out.push(scrubbed)
  }
  return out
}

function scrubValue(node: PlanNode, value: unknown, ctx: DocContext): unknown {
  switch (node.kind) {
    case 'leaf':
      return scrubLeaf(node, value, ctx)
    case 'group':
      if (value === null) return null
      if (!isPlainObject(value)) {
        ctx.counts.unexpectedShapeDropped++
        return OMIT
      }
      return scrubObject(node.children, value, ctx, NO_KEYS)
    case 'map': {
      if (value === null) return null
      if (!isPlainObject(value)) {
        ctx.counts.unexpectedShapeDropped++
        return OMIT
      }
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(value)) {
        const entry = value[k]
        if (UNSAFE_KEYS.has(k) || !isPlainObject(entry)) {
          ctx.counts.unexpectedShapeDropped++
          continue
        }
        out[k] = scrubObject(node.children, entry, ctx, NO_KEYS)
      }
      return out
    }
    case 'array':
      return scrubItems(node, value, ctx)
    case 'blocks':
      return scrubBlocks(node, value, ctx)
  }
}

function scrubNode(node: PlanNode, value: unknown, ctx: DocContext): unknown {
  if (value === undefined) return OMIT
  if (node.localized && isPlainObject(value)) {
    const out: Record<string, unknown> = {}
    for (const locale of Object.keys(value)) {
      if (UNSAFE_KEYS.has(locale)) continue
      const r = scrubValue(node, value[locale], ctx)
      if (r !== OMIT) out[locale] = r
    }
    return out
  }
  return scrubValue(node, value, ctx)
}

/**
 * Scrubs one top-level document. `extraKnown` adds keys stored beside the fields, such as `globalType`.
 * Returns a new object and leaves the input as it was.
 */
export function scrubDocument(
  level: Level,
  doc: Record<string, unknown>,
  ctx: DocContext,
  extraKnown: ReadonlySet<string> = NO_KEYS,
): Record<string, unknown> {
  const known = extraKnown.size === 0 ? SYSTEM_KEYS : new Set([...SYSTEM_KEYS, ...extraKnown])
  return scrubObject(level, doc, ctx, known)
}

/** Version documents: the parent's plan applies under `version`. */
export function scrubVersionDocument(
  level: Level,
  doc: Record<string, unknown>,
  ctx: DocContext,
  flagName?: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const k of Object.keys(doc)) {
    const v = doc[k]
    if (UNSAFE_KEYS.has(k)) {
      ctx.counts.unknownKeysDropped++
    } else if (k === 'version') {
      if (v === null) out[k] = null
      else if (isPlainObject(v)) {
        const inner = scrubObject(level, v, ctx, SYSTEM_KEYS)
        // A snapshot never says the record is kept real: that is decided on the live record.
        if (flagName !== undefined && Object.hasOwn(inner, flagName)) inner[flagName] = false
        out[k] = inner
      } else {
        ctx.counts.unexpectedShapeDropped++
      }
    } else if (VERSION_KEYS.has(k) && scalarish(v)) {
      out[k] = v
    } else {
      ctx.counts.unknownKeysDropped++
    }
  }
  return out
}

const VERSION_KEYS: ReadonlySet<string> = new Set([
  '_id',
  '__v',
  'parent',
  'createdAt',
  'updatedAt',
  'latest',
  'autosave',
  'snapshot',
  'publishedLocale',
])

/** The parent link of a version is an id and is kept. Under it nothing else is real. */
export const VERSION_DOC_KEYS = VERSION_KEYS
