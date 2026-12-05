import type { DataType } from '../types.js'
import { type Plan } from '../plan.js'
import { type RunKey, keyedHash } from '../fakers/seed.js'
import { type CheckResult, type Space, checkResult, listLogical, stored } from './types.js'
import { allStrings, idKey, leafStrings, planFor, walkLevel } from './traverse.js'

// Check 5: the leak sweep. Before the scrub, the original email, name, phone and postal values of every record are
// read through the plan and kept only as keyed hashes in memory. After the scrub, every string in the copy is hashed
// the same way and looked up, and any email-shaped value that does not end in `.invalid` counts too. Records kept real
// on purpose are left out of the second part. Nothing here is written anywhere.

const SWEPT_TYPES: ReadonlySet<DataType> = new Set<DataType>(['email', 'person-name', 'org-name', 'phone', 'postal-code', 'street-address'])
// A value this short is a label, not a person, and would match by chance.
const MIN_LENGTH = 4
const EMAIL = /[^\s@<>"'()[\],;:]+@[^\s@<>"'()[\],;]+/g

// Hash to the keys of the records it came from, as `<collection>\0<id>`.
export type Originals = Map<string, Set<string>>

function textHash(key: RunKey, value: string): string {
  return keyedHash(key, 'sweep', value).subarray(0, 16).toString('base64')
}
function digitsHash(key: RunKey, digits: string): string {
  return keyedHash(key, 'sweep-digits', digits).subarray(0, 16).toString('base64')
}

function recordKey(collection: string, id: unknown): string {
  return `${collection}\0${idKey(id)}`
}

// Reads the originals from the restored database, before anything is scrubbed.
export async function collectOriginals(space: Space, plan: Plan, key: RunKey): Promise<Originals> {
  const out: Originals = new Map()
  const add = (hash: string, rk: string): void => {
    let set = out.get(hash)
    if (!set) out.set(hash, (set = new Set()))
    set.add(rk)
  }
  for (const name of await listLogical(space)) {
    for await (const doc of space.db.collection(stored(space, name)).find({})) {
      const where = planFor(plan, name, doc)
      if (!where) continue
      const rk = recordKey(name, doc._id)
      walkLevel(where.level, where.root, (leaf, value) => {
        if (!leaf.resolved.type || !SWEPT_TYPES.has(leaf.resolved.type)) return
        for (const s of leafStrings(leaf, value)) {
          if (s.trim().length < MIN_LENGTH) continue
          add(textHash(key, s), rk)
          if (leaf.resolved.type === 'phone') {
            const digits = s.replace(/\D/g, '')
            if (digits.length >= 7) add(digitsHash(key, digits), rk)
          }
        }
      })
    }
  }
  return out
}

// The hashes that still stand for a person who was scrubbed: any hash with a source record that was not kept real.
export function activeHashes(originals: Originals, keptReal: Map<string, Set<string>>): Set<string> {
  const active = new Set<string>()
  for (const [hash, records] of originals) {
    for (const rk of records) {
      const sep = rk.indexOf('\0')
      const coll = rk.slice(0, sep)
      const id = rk.slice(sep + 1)
      if (!keptReal.get(coll)?.has(id)) {
        active.add(hash)
        break
      }
    }
  }
  return active
}

// Hits per collection, by kind. Nothing else is kept.
export async function leakSweep(
  space: Space,
  plan: Plan,
  active: ReadonlySet<string>,
  key: RunKey,
  // Records to leave out: the ones kept real, and carry-over rows.
  skip: Map<string, Set<string>>,
): Promise<CheckResult> {
  const problems: string[] = []
  let strings = 0
  let hits = 0
  for (const name of await listLogical(space)) {
    const skipIds = skip.get(name)
    let known = 0
    let shaped = 0
    for await (const doc of space.db.collection(stored(space, name)).find({})) {
      if (skipIds?.has(idKey(doc._id))) continue
      for (const s of allStrings(doc)) {
        strings++
        if (s.length < MIN_LENGTH) continue
        if (active.has(textHash(key, s))) known++
        const digits = s.replace(/\D/g, '')
        if (digits.length >= 7 && active.has(digitsHash(key, digits))) known++
        if (s.includes('@')) {
          for (const token of s.normalize('NFKC').toLowerCase().match(EMAIL) ?? []) {
            const clean = token.replace(/[.\s]+$/, '')
            if (active.has(textHash(key, clean))) known++
            if (!clean.endsWith('.invalid')) shaped++
          }
        }
      }
    }
    if (known > 0) problems.push(`${name}: ${known} values match an original personal value`)
    if (shaped > 0) problems.push(`${name}: ${shaped} email-shaped values do not end in .invalid`)
    hits += known + shaped
  }
  return checkResult(5, 'Leak sweep', { stringsScanned: strings, originalsHeld: active.size, hits }, problems)
}
