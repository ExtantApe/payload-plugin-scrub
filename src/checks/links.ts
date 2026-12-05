import type { Level, Plan } from '../plan.js'
import { isPlainObject } from '../engine/doc.js'
import { type CheckResult, type Space, checkResult, listLogical, stored } from './types.js'
import { idKey, planFor, walkLevel } from './traverse.js'

// Check 8: relationship integrity. The copy may break no link that the source did not already have broken.

export type BrokenLinks = Map<string, number>

// Collection name (as stored) for each target slug.
function mongoNameOf(plan: Plan): Map<string, string> {
  return new Map(plan.targets.filter((t) => t.kind === 'collection').map((t) => [t.slug, t.mongoName]))
}

async function loadIds(space: Space, names: Iterable<string>, existing: Set<string>): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>()
  for (const name of names) {
    const ids = new Set<string>()
    if (existing.has(name)) {
      for (const d of await space.db.collection(stored(space, name)).find({}, { projection: { _id: 1 } }).toArray()) ids.add(idKey(d._id))
    }
    out.set(name, ids)
  }
  return out
}

// A link value is an id, or `{ relationTo, value }` for a link that can point at several collections.
function linkRefs(value: unknown, relationTo: string[], slugToName: Map<string, string>): Array<{ names: string[]; id: string }> {
  const out: Array<{ names: string[]; id: string }> = []
  const take = (v: unknown): void => {
    if (v === null || v === undefined) return
    if (Array.isArray(v)) {
      for (const x of v) take(x)
      return
    }
    if (isPlainObject(v) && typeof v.relationTo === 'string') {
      const name = slugToName.get(v.relationTo)
      // A link to a collection the config does not know cannot be checked.
      if (name !== undefined) out.push({ names: [name], id: idKey(v.value) })
      return
    }
    const names = relationTo.map((s) => slugToName.get(s)).filter((n): n is string => n !== undefined)
    if (names.length > 0) out.push({ names, id: idKey(v) })
  }
  take(value)
  return out
}

export type LinkScan = {
  broken: BrokenLinks
  // Broken links per collection, for carry-over documents that link to a row that is gone.
  checked: number
}

// Counts links whose target row does not exist, keyed by `<collection>|<path>`. `only` limits the scan to documents
// whose id is in the set for that collection, and `skip` leaves some documents out.
export async function scanLinks(
  space: Space,
  plan: Plan,
  options: { only?: Map<string, Set<string>>; skip?: Map<string, Set<string>> } = {},
): Promise<LinkScan> {
  const slugToName = mongoNameOf(plan)
  const collections = await listLogical(space)
  const existing = new Set(collections)
  const referenced = new Set<string>()
  for (const t of plan.targets) {
    walkRelations(t.level, (to) => to.forEach((s) => { const n = slugToName.get(s); if (n) referenced.add(n) }))
  }
  const ids = await loadIds(space, referenced, existing)
  const broken: BrokenLinks = new Map()
  let checked = 0
  for (const name of collections) {
    const only = options.only?.get(name)
    if (options.only && !only) continue
    const skip = options.skip?.get(name)
    const cursor = space.db.collection(stored(space, name)).find({})
    for await (const doc of cursor) {
      const key = idKey(doc._id)
      if (only && !only.has(key)) continue
      if (skip?.has(key)) continue
      const where = planFor(plan, name, doc)
      if (!where) continue
      walkLevel(where.level, where.root, (leaf, value) => {
        if (!leaf.relationTo) return
        for (const ref of linkRefs(value, leaf.relationTo, slugToName)) {
          checked++
          if (!ref.names.some((n) => ids.get(n)?.has(ref.id))) {
            const k = `${name}|${leaf.path}`
            broken.set(k, (broken.get(k) ?? 0) + 1)
          }
        }
      })
    }
  }
  return { broken, checked }
}

function walkRelations(level: Level, visit: (relationTo: string[]) => void): void {
  for (const node of level.nodes) {
    if (node.kind === 'leaf') {
      if (node.relationTo) visit(node.relationTo)
    } else if (node.kind === 'blocks') for (const l of node.blocks.values()) walkRelations(l, visit)
    else walkRelations(node.children, visit)
  }
}

export function checkLinks(before: BrokenLinks, after: BrokenLinks, id = 8, name = 'No new broken links'): CheckResult {
  const problems: string[] = []
  let newlyBroken = 0
  for (const [k, n] of after) {
    const was = before.get(k) ?? 0
    if (n > was) {
      newlyBroken += n - was
      problems.push(`${k}: ${n - was} new broken links`)
    }
  }
  const total = (m: BrokenLinks) => [...m.values()].reduce((a, b) => a + b, 0)
  return checkResult(id, name, { brokenBefore: total(before), brokenAfter: total(after), newlyBroken }, problems)
}

// Counts the links in the stage copy that point at one of the given rows. `rows` maps a collection name to the ids of
// rows that were removed. `skip` leaves out the documents that replaced them.
export async function countLinksTo(
  space: Space,
  plan: Plan,
  rows: Map<string, Set<string>>,
  skip: Map<string, Set<string>> = new Map(),
): Promise<number> {
  const slugToName = mongoNameOf(plan)
  let found = 0
  for (const name of await listLogical(space)) {
    const skipIds = skip.get(name)
    for await (const doc of space.db.collection(stored(space, name)).find({})) {
      if (skipIds?.has(idKey(doc._id))) continue
      const where = planFor(plan, name, doc)
      if (!where) continue
      walkLevel(where.level, where.root, (leaf, value) => {
        if (!leaf.relationTo) return
        for (const ref of linkRefs(value, leaf.relationTo, slugToName)) {
          if (ref.names.some((n) => rows.get(n)?.has(ref.id))) found++
        }
      })
    }
  }
  return found
}
