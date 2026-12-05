import type { Db } from 'mongodb'

// One check's result. `counts` holds numbers and `problems` holds short plain lines with collection names and field
// paths. Neither ever holds a stored value, an id or a fake.
export type CheckResult = {
  id: number
  name: string
  passed: boolean
  counts: Record<string, number>
  problems: string[]
}

export function checkResult(id: number, name: string, counts: Record<string, number>, problems: string[]): CheckResult {
  return { id, name, passed: problems.length === 0, counts, problems }
}

// A database plus the prefix its collections carry. The temp database has none. The stage copy has the stage prefix.
export type Space = { db: Db; prefix: string }

export function stored(space: Space, logical: string): string {
  return `${space.prefix}${logical}`
}

// The logical names of the collections in a space, without system collections and without anything outside the prefix.
export async function listLogical(space: Space): Promise<string[]> {
  const all = await space.db.listCollections({}, { nameOnly: true }).toArray()
  return all
    .map((c) => c.name)
    .filter((n) => !n.startsWith('system.') && n.startsWith(space.prefix))
    .map((n) => n.slice(space.prefix.length))
    .sort()
}
