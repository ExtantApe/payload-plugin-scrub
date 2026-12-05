import type { Level, LeafNode, PlanNode, Plan, Target } from '../plan.js'
import { GLOBALS_COLLECTION, versionsCollectionName } from '../plan.js'
import { isPlainObject } from '../engine/doc.js'

// Helpers shared by the checks. They walk stored documents with the same plan the engine used, tolerating localized
// values (a map from locale to value) and arrays. They only read.

export type LeafVisitor = (leaf: LeafNode, value: unknown) => void

export function walkLevel(level: Level, obj: unknown, visit: LeafVisitor): void {
  if (!isPlainObject(obj)) return
  for (const node of level.nodes) {
    if (Object.hasOwn(obj, node.name)) walkNode(node, obj[node.name], visit)
  }
}

function walkNode(node: PlanNode, value: unknown, visit: LeafVisitor): void {
  if (value === null || value === undefined) return
  if (node.kind === 'leaf') {
    visit(node, value)
    return
  }
  const items = node.localized && isPlainObject(value) ? Object.values(value) : [value]
  for (const v of items) {
    if (node.kind === 'group' || node.kind === 'map') walkLevel(node.children, v, visit)
    else if (node.kind === 'array') {
      if (Array.isArray(v)) for (const item of v) walkLevel(node.children, item, visit)
    } else if (Array.isArray(v)) {
      for (const item of v) {
        if (!isPlainObject(item) || typeof item.blockType !== 'string') continue
        const level = node.blocks.get(item.blockType)
        if (level) walkLevel(level, item, visit)
      }
    }
  }
}

// The strings a leaf holds: a string, an array of strings, or a locale map of either.
export function leafStrings(leaf: LeafNode, value: unknown): string[] {
  const out: string[] = []
  const take = (v: unknown): void => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) for (const x of v) take(x)
    else if (leaf.localized && isPlainObject(v)) for (const x of Object.values(v)) take(x)
  }
  take(value)
  return out
}

// What a stored collection name means: the target it belongs to, and whether it is a version collection.
export type Owner = { target: Target; versions: boolean }

export function ownerOf(plan: Plan, collection: string): Owner | undefined {
  for (const t of plan.targets) {
    if (t.kind === 'collection' && t.mongoName === collection) return { target: t, versions: false }
  }
  for (const t of plan.targets) {
    const base = t.kind === 'collection' ? t.mongoName : t.slug
    if (versionsCollectionName(base) === collection) return { target: t, versions: true }
  }
  return undefined
}

// The level and root object to walk for one document of a collection. Globals pick their own target by `globalType`.
export function planFor(plan: Plan, collection: string, doc: Record<string, unknown>): { level: Level; root: unknown } | undefined {
  if (collection === GLOBALS_COLLECTION) {
    const t = plan.targets.find((x) => x.kind === 'global' && x.slug === doc.globalType)
    return t ? { level: t.level, root: doc } : undefined
  }
  const owner = ownerOf(plan, collection)
  if (!owner) return undefined
  return { level: owner.target.level, root: owner.versions ? doc.version : doc }
}

export function idKey(id: unknown): string {
  return String(id)
}

// Every string value in a document, to any depth. Keys are not read.
export function* allStrings(value: unknown, depth = 0): Generator<string> {
  if (depth > 64) return
  if (typeof value === 'string') yield value
  else if (Array.isArray(value)) for (const v of value) yield* allStrings(v, depth + 1)
  else if (isPlainObject(value)) for (const v of Object.values(value)) yield* allStrings(v, depth + 1)
}
