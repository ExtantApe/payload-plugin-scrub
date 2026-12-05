import {
  type FieldLike,
  type Resolved,
  type Rule,
  type UntypedReason,
  ScrubConfigError,
  readCollectionTag,
  resolveField,
} from './types.js'

// Reads the built Payload config into a plan: one tree of nodes per collection and global, each
// leaf already resolved to a rule. The walker reports the plan's problems. The engine runs the plan.
// Nothing here imports Payload or the database driver, so the config shapes below are the small
// part of Payload's built config this file relies on.

export type ConfigBlock = { slug: string; fields: readonly ConfigField[] }
export type ConfigTab = { name?: string; localized?: boolean; fields: readonly ConfigField[] }

export type ConfigField = {
  type: string
  name?: string
  custom?: unknown
  localized?: boolean
  unique?: boolean
  fields?: readonly ConfigField[]
  tabs?: readonly ConfigTab[]
  blocks?: ReadonlyArray<ConfigBlock | string>
  relationTo?: string | readonly string[]
}

export type ConfigCollection = {
  slug: string
  /** Payload's `dbName`, when the stored collection name differs from the slug. */
  dbName?: string
  auth?: unknown
  upload?: unknown
  custom?: unknown
  fields: readonly ConfigField[]
}

export type ConfigGlobal = { slug: string; custom?: unknown; fields: readonly ConfigField[] }

export type ScrubConfigInput = {
  collections: readonly ConfigCollection[]
  globals?: readonly ConfigGlobal[]
  /** Reusable blocks, for block fields that name a block by its slug. */
  blocks?: readonly ConfigBlock[]
}

export type PlanOptions = {
  /** Further person collections. Every auth collection is one already. This list only adds. */
  personCollections?: readonly string[]
  /** Collection slug to the paths of its person links. */
  subject?: Readonly<Record<string, readonly string[]>>
  /**
   * Collection slug to the paths of its staff links: person links that say who handled the record (`reviewedBy`,
   * `assignedTo`), not who it is about. A staff link is covered, but it never decides whether a record is kept real.
   * A link in neither `subject` nor `staff` fails the walker, and a path in both is invalid.
   */
  staff?: Readonly<Record<string, readonly string[]>>
  /** Treat an untagged `text` field as untyped instead of scrubbing it as free text. */
  strictText?: boolean
  /** Collections the host lists as dropped. They are not walked. */
  dropCollections?: readonly string[]
  /** `<slug>.<path>` strings the host says carry a tag or override. One that is not found is stale. */
  declaredPaths?: readonly string[]
}

/* ---------- plan nodes ---------- */

export type TypedField = Extract<Resolved, { status: 'typed' }>

export type LeafNode = {
  kind: 'leaf'
  name: string
  path: string
  fieldType: string
  localized: boolean
  unique: boolean
  resolved: TypedField
  /** Set on a latitude or longitude number found beside its partner. */
  axis?: 'lat' | 'lon'
  /** Upload system fields: a file name or a file address. */
  system?: 'file-name' | 'file-url'
  /** The collections a relationship or upload field points at. */
  relationTo?: string[]
}

export type Level = { nodes: PlanNode[]; byName: Map<string, PlanNode> }
export type GroupNode = { kind: 'group'; name: string; path: string; localized: boolean; children: Level }
export type ArrayNode = { kind: 'array'; name: string; path: string; localized: boolean; children: Level }
export type BlocksNode = { kind: 'blocks'; name: string; path: string; localized: boolean; blocks: Map<string, Level> }
export type MapNode = { kind: 'map'; name: string; path: string; localized: boolean; children: Level }
export type PlanNode = LeafNode | GroupNode | ArrayNode | BlocksNode | MapNode

export type TargetKind = 'collection' | 'global'

export type Target = {
  kind: TargetKind
  slug: string
  /** The name the collection has in the database. Globals share the `globals` collection. */
  mongoName: string
  level: Level
  auth: boolean
  upload: boolean
  person: boolean
  /** The host called this collection public: upload file names are kept. */
  publicCollection: boolean
}

/* ---------- problems ---------- */

export type WalkUntypedReason = UntypedReason | 'unnamed-field' | 'unresolved-block' | 'unsafe-name' | 'custom-text-id'

export type UntypedField = { kind: TargetKind; slug: string; path: string; fieldType: string; reason: WalkUntypedReason }
export type MissingSubject = { slug: string; path: string; persons: string[] }
export type InvalidSubject = {
  slug: string
  path: string
  reason: 'unknown-owner' | 'not-a-person-link' | 'subject-and-staff'
}

export type PlanInfo = {
  /** `<slug>.<path>` of untagged `text` fields that fell to free text. */
  fellToDefault: string[]
  overrides: Array<{ at: string; rule: Rule; reason: string }>
  overridesRefused: string[]
  statements: Array<{ slug: string; kind: string; reason: string }>
}

export type Plan = {
  targets: Target[]
  personCollections: Set<string>
  untyped: UntypedField[]
  /** Declared tags or overrides whose path is not in the config. */
  stale: string[]
  missingSubject: MissingSubject[]
  invalidSubject: InvalidSubject[]
  info: PlanInfo
}

/* ---------- Payload's own collections ---------- */

/** Stated rules for the collections Payload keeps for itself. */
export const PAYLOAD_OWN_COLLECTIONS = {
  'payload-preferences': 'drop',
  'payload-locked-documents': 'drop',
  'payload-migrations': 'keep',
  'payload-jobs': 'drop',
} as const satisfies Record<string, 'drop' | 'keep'>

export const GLOBALS_COLLECTION = 'globals'

export function versionsCollectionName(mongoName: string): string {
  return `_${mongoName}_versions`
}

/* ---------- system fields ---------- */

const SECRET: TypedField = { status: 'typed', type: 'secret', rule: 'drop', source: 'default', fellToDefault: false }
const KEEP_LABEL: TypedField = { status: 'typed', type: 'label', rule: 'keep', source: 'default', fellToDefault: false }
const EMAIL: TypedField = { status: 'typed', type: 'email', rule: 'fake', source: 'default', fellToDefault: false }
const UNIQUE_TEXT: TypedField = {
  status: 'typed',
  type: 'free-text',
  rule: 'text',
  source: 'default',
  fellToDefault: false,
}
const FILE_PLACEHOLDER: TypedField = {
  status: 'typed',
  type: 'upload',
  rule: 'placeholder',
  source: 'default',
  fellToDefault: false,
}
const PUBLIC_URL: TypedField = {
  status: 'typed',
  type: 'public-url',
  rule: 'keep',
  source: 'default',
  fellToDefault: false,
}

/** Keys the database stores on every document. They hold no personal data. */
export const SYSTEM_KEYS: ReadonlySet<string> = new Set(['_id', '__v', 'createdAt', 'updatedAt', '_status'])

const AUTH_FIELDS: Record<string, { resolved: TypedField; unique?: boolean }> = {
  email: { resolved: EMAIL },
  username: { resolved: UNIQUE_TEXT, unique: true },
  hash: { resolved: SECRET },
  salt: { resolved: SECRET },
  resetPasswordToken: { resolved: SECRET },
  resetPasswordExpiration: { resolved: SECRET },
  _verificationToken: { resolved: SECRET },
  sessions: { resolved: SECRET },
  apiKey: { resolved: SECRET },
  apiKeyIndex: { resolved: SECRET },
  loginAttempts: { resolved: KEEP_LABEL },
  lockUntil: { resolved: KEEP_LABEL },
  _verified: { resolved: KEEP_LABEL },
  enableAPIKey: { resolved: KEEP_LABEL },
}

const UPLOAD_KEEP = ['mimeType', 'filesize', 'width', 'height', 'focalX', 'focalY']

function leaf(name: string, path: string, resolved: TypedField, extra: Partial<LeafNode> = {}): LeafNode {
  return { kind: 'leaf', name, path, fieldType: 'system', localized: false, unique: false, resolved, ...extra }
}

/** A level of plain keep fields, for collections whose shape is fixed by Payload itself. */
export function keepLevel(names: readonly string[]): Level {
  return level(names.map((n) => leaf(n, n, KEEP_LABEL)))
}

function level(nodes: PlanNode[]): Level {
  return { nodes, byName: new Map(nodes.map((n) => [n.name, n])) }
}

function uploadSystemNodes(isPublic: boolean): PlanNode[] {
  const name = (n: string, p: string): LeafNode =>
    isPublic
      ? leaf(n, p, KEEP_LABEL)
      : leaf(n, p, FILE_PLACEHOLDER, { system: 'file-name', unique: n === 'filename' })
  const url = (n: string, p: string): LeafNode =>
    isPublic ? leaf(n, p, PUBLIC_URL) : leaf(n, p, FILE_PLACEHOLDER, { system: 'file-url' })
  const keep = (n: string, p: string): LeafNode => leaf(n, p, KEEP_LABEL)
  const sizeChildren = level([
    name('filename', 'sizes.filename'),
    url('url', 'sizes.url'),
    ...['width', 'height', 'mimeType', 'filesize'].map((n) => keep(n, `sizes.${n}`)),
  ])
  return [
    name('filename', 'filename'),
    name('prefix', 'prefix'),
    url('url', 'url'),
    url('thumbnailURL', 'thumbnailURL'),
    ...UPLOAD_KEEP.map((n) => keep(n, n)),
    { kind: 'map', name: 'sizes', path: 'sizes', localized: false, children: sizeChildren },
  ]
}

/* ---------- building ---------- */

const UNSAFE_NAMES = new Set(['__proto__', 'constructor', 'prototype'])
const LAT_NAMES = new Set(['lat', 'latitude'])
const LON_NAMES = new Set(['lon', 'lng', 'long', 'longitude'])
const PLAIN_CONTAINERS = new Set(['row', 'collapsible'])

type Scope = {
  kind: TargetKind
  slug: string
  base: { personCollection: boolean; noPersonalData: boolean; strictText: boolean }
  issues: UntypedField[]
  found: Set<string>
  relations: Array<{ path: string; relationTo: string[] }>
  info: PlanInfo
  blocks: ReadonlyMap<string, ConfigBlock>
  system: ReadonlyMap<string, PlanNode> | undefined
}

function hasOwnCustom(field: ConfigField, key: string): boolean {
  return typeof field.custom === 'object' && field.custom !== null && Object.hasOwn(field.custom, key)
}

function issue(scope: Scope, path: string, field: ConfigField, reason: WalkUntypedReason): void {
  scope.issues.push({ kind: scope.kind, slug: scope.slug, path, fieldType: field.type, reason })
}

/** Plain row, collapsible and unnamed tabs hold no data of their own: their fields join the parent. */
function flatten(fields: readonly ConfigField[], scope: Scope, parentPath: string): ConfigField[] {
  const out: ConfigField[] = []
  for (const field of fields) {
    if (field.type === 'tabs') {
      const here = parentPath === '' ? field.type : `${parentPath}.${field.type}`
      if (hasOwnCustom(field, 'scrub')) issue(scope, here, field, 'tag-on-container')
      for (const tab of field.tabs ?? []) {
        if (typeof tab.name === 'string' && tab.name !== '') {
          out.push({ type: 'group', name: tab.name, localized: tab.localized === true, fields: tab.fields })
        } else {
          out.push(...flatten(tab.fields ?? [], scope, parentPath))
        }
      }
    } else if (PLAIN_CONTAINERS.has(field.type) && !field.name) {
      if (hasOwnCustom(field, 'scrub')) {
        issue(scope, parentPath === '' ? field.type : `${parentPath}.${field.type}`, field, 'tag-on-container')
      }
      out.push(...flatten(field.fields ?? [], scope, parentPath))
    } else {
      out.push(field)
    }
  }
  return out
}

function isUntaggedNumber(field: ConfigField): boolean {
  return field.type === 'number' && !hasOwnCustom(field, 'scrub') && !hasOwnCustom(field, 'scrubOverride')
}

type Where = 'top' | 'item' | 'inner'

function buildLevel(fields: readonly ConfigField[], scope: Scope, parentPath: string, where: Where): Level {
  const top = where === 'top'
  const flat = flatten(fields, scope, parentPath)
  const lower = flat.filter(isUntaggedNumber).map((f) => String(f.name ?? '').toLowerCase())
  const pair = lower.some((n) => LAT_NAMES.has(n)) && lower.some((n) => LON_NAMES.has(n))
  const nodes: PlanNode[] = []

  for (const field of flat) {
    const name = field.name
    if (typeof name !== 'string' || name === '') {
      // A `ui` field has no stored value, so it needs no name.
      if (field.type === 'ui') continue
      issue(scope, parentPath === '' ? `(${field.type})` : `${parentPath}.(${field.type})`, field, 'unnamed-field')
      continue
    }
    const path = parentPath === '' ? name : `${parentPath}.${name}`
    if (UNSAFE_NAMES.has(name)) {
      issue(scope, path, field, 'unsafe-name')
      continue
    }
    scope.found.add(path)
    // The database's own keys, and the `id` Payload adds to array and block items, are not judged. A top-level `id`
    // that is not a number is a custom id. Payload stores it in `_id`, which the engine does not scrub, and every
    // relationship to the record repeats it. It can hold an email address, so the collection is refused.
    if (top && name === 'id' && field.type !== 'number') {
      issue(scope, path, field, 'custom-text-id')
      continue
    }
    if ((top && SYSTEM_KEYS.has(name)) || (top && name === 'id' && field.type === 'number') || (where === 'item' && name === 'id')) continue
    if (top && scope.system?.has(name)) {
      nodes.push(scope.system.get(name) as PlanNode)
      continue
    }
    const localized = field.localized === true

    let resolved: Resolved
    if (pair && isUntaggedNumber(field) && (LAT_NAMES.has(name.toLowerCase()) || LON_NAMES.has(name.toLowerCase()))) {
      resolved = { status: 'typed', type: 'geo-point', rule: 'coarse', source: 'default', fellToDefault: false }
    } else {
      resolved = resolveField(field as FieldLike, {
        ...scope.base,
        isFlagField: hasOwnCustom(field, 'scrubFlag') && (field.custom as { scrubFlag?: unknown }).scrubFlag === true,
      })
    }

    if (resolved.status === 'untyped') {
      issue(scope, path, field, resolved.reason)
      continue
    }
    if (resolved.status === 'container') {
      if (field.type === 'group') {
        nodes.push({ kind: 'group', name, path, localized, children: buildLevel(field.fields ?? [], scope, path, 'inner') })
      } else if (field.type === 'array') {
        nodes.push({ kind: 'array', name, path, localized, children: buildLevel(field.fields ?? [], scope, path, 'item') })
      } else if (field.type === 'blocks') {
        const blocks = new Map<string, Level>()
        for (const entry of field.blocks ?? []) {
          const block = typeof entry === 'string' ? scope.blocks.get(entry) : entry
          if (!block) {
            issue(scope, path, field, 'unresolved-block')
            continue
          }
          blocks.set(block.slug, buildLevel(block.fields ?? [], scope, path, 'item'))
        }
        nodes.push({ kind: 'blocks', name, path, localized, blocks })
      }
      // `ui` fields store nothing.
      continue
    }

    const node: LeafNode = {
      kind: 'leaf',
      name,
      path,
      fieldType: field.type,
      localized,
      unique: field.unique === true,
      resolved,
    }
    if (pair && resolved.type === 'geo-point' && resolved.rule === 'coarse' && field.type === 'number') {
      node.axis = LAT_NAMES.has(name.toLowerCase()) ? 'lat' : 'lon'
    }
    if (field.type === 'relationship' || field.type === 'upload') {
      const rel = field.relationTo
      const targets = typeof rel === 'string' ? [rel] : Array.isArray(rel) ? [...rel] : []
      node.relationTo = targets
      scope.relations.push({ path, relationTo: targets })
    }
    if (resolved.fellToDefault) scope.info.fellToDefault.push(`${scope.slug}.${path}`)
    if (resolved.override) {
      scope.info.overrides.push({ at: `${scope.slug}.${path}`, rule: resolved.override.rule, reason: resolved.override.reason })
    }
    if (resolved.overrideRefused) scope.info.overridesRefused.push(`${scope.slug}.${path}`)
    nodes.push(node)
  }

  if (top && scope.system) {
    for (const [name, node] of scope.system) if (!nodes.includes(node)) nodes.push(node)
  }
  return level(nodes)
}

function authSystem(): Map<string, PlanNode> {
  const map = new Map<string, PlanNode>()
  for (const [name, def] of Object.entries(AUTH_FIELDS)) {
    map.set(name, leaf(name, name, def.resolved, { unique: def.unique === true }))
  }
  return map
}

/**
 * Reads the built config into a plan. A field it cannot place is listed in `untyped`, never guessed.
 * The engine refuses to run unless `untyped`, `stale`, `missingSubject` and `invalidSubject` are all empty.
 */
export function buildPlan(config: ScrubConfigInput, options: PlanOptions = {}): Plan {
  const drop = new Set<string>([...Object.keys(PAYLOAD_OWN_COLLECTIONS), ...(options.dropCollections ?? [])])
  const blockLookup = new Map<string, ConfigBlock>((config.blocks ?? []).map((b) => [b.slug, b]))
  const personCollections = new Set<string>(options.personCollections ?? [])
  for (const c of config.collections) if (c.auth) personCollections.add(c.slug)

  const slugs = new Set<string>()
  const mongoNames = new Set<string>([GLOBALS_COLLECTION])
  const info: PlanInfo = { fellToDefault: [], overrides: [], overridesRefused: [], statements: [] }
  const untyped: UntypedField[] = []
  const targets: Target[] = []
  const found = new Set<string>()
  const relationsBySlug = new Map<string, Array<{ path: string; relationTo: string[] }>>()

  const build = (
    kind: TargetKind,
    slug: string,
    mongoName: string,
    fields: readonly ConfigField[],
    custom: unknown,
    auth: boolean,
    upload: boolean,
  ): void => {
    if (typeof slug !== 'string' || slug === '') throw new ScrubConfigError('every collection and global needs a slug')
    if (slugs.has(slug)) throw new ScrubConfigError(`the slug ${JSON.stringify(slug)} is used twice`)
    slugs.add(slug)
    if (kind === 'collection') {
      if (mongoNames.has(mongoName)) throw new ScrubConfigError(`the stored collection name ${JSON.stringify(mongoName)} is used twice`)
      mongoNames.add(mongoName)
    }
    const tag = readCollectionTag(custom)
    if (tag) info.statements.push({ slug, kind: tag.kind, reason: tag.reason })
    const person = personCollections.has(slug)
    const publicCollection = tag?.kind === 'public'
    const system = new Map<string, PlanNode>()
    if (auth) for (const [k, v] of authSystem()) system.set(k, v)
    if (upload) for (const n of uploadSystemNodes(publicCollection)) system.set(n.name, n)
    const scope: Scope = {
      kind,
      slug,
      base: { personCollection: person, noPersonalData: tag?.kind === 'no-personal-data', strictText: options.strictText === true },
      issues: untyped,
      found,
      relations: [],
      info,
      blocks: blockLookup,
      system: system.size > 0 ? system : undefined,
    }
    // Paths are prefixed with the slug in `found`, so scope them as they are added.
    const local = new Set<string>()
    scope.found = local
    const lvl = buildLevel(fields, scope, '', 'top')
    for (const p of local) found.add(`${slug}.${p}`)
    relationsBySlug.set(slug, scope.relations)
    targets.push({ kind, slug, mongoName, level: lvl, auth, upload, person, publicCollection })
  }

  for (const c of config.collections) {
    if (drop.has(c.slug) || (typeof c.dbName === 'string' && drop.has(c.dbName))) continue
    build('collection', c.slug, c.dbName ?? c.slug, c.fields ?? [], c.custom, Boolean(c.auth), Boolean(c.upload))
  }
  for (const g of config.globals ?? []) build('global', g.slug, GLOBALS_COLLECTION, g.fields ?? [], g.custom, false, false)

  // Own enumerable entries only, the same way the engine reads `subject`. An entry a map inherits counts as nothing, so
  // it covers no link and the walker still fails on one that is listed nowhere.
  const subject = new Map(Object.entries(options.subject ?? {}))
  const staff = new Map(Object.entries(options.staff ?? {}))
  const missingSubject: MissingSubject[] = []
  for (const [slug, relations] of relationsBySlug) {
    const listed = new Set([...(subject.get(slug) ?? []), ...(staff.get(slug) ?? [])])
    for (const r of relations) {
      const persons = r.relationTo.filter((t) => personCollections.has(t))
      if (persons.length > 0 && !listed.has(r.path)) missingSubject.push({ slug, path: r.path, persons })
    }
  }
  const invalidSubject: InvalidSubject[] = []
  const check = (map: ReadonlyMap<string, readonly string[]>, isStaff: boolean): void => {
    for (const [slug, paths] of map) {
      const relations = relationsBySlug.get(slug)
      for (const path of paths) {
        if (!relations) {
          invalidSubject.push({ slug, path, reason: 'unknown-owner' })
          continue
        }
        const r = relations.find((x) => x.path === path)
        // A path that is missing and a path that is not a person link are the same mistake.
        if (!r || !r.relationTo.some((t) => personCollections.has(t))) {
          invalidSubject.push({ slug, path, reason: 'not-a-person-link' })
        } else if (isStaff && (subject.get(slug) ?? []).includes(path)) {
          // Listed both ways: the host has not decided, so the run stops. Reported once, from the staff side.
          invalidSubject.push({ slug, path, reason: 'subject-and-staff' })
        }
      }
    }
  }
  check(subject, false)
  check(staff, true)

  const stale = (options.declaredPaths ?? []).filter((p) => !found.has(p))
  return { targets, personCollections, untyped, stale, missingSubject, invalidSubject, info }
}
