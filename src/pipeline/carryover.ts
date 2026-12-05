import type { Db, Document } from 'mongodb'
import type { CarryOver, ScrubCopyConfig } from './config.js'
import { CopyRefusedError } from './errors.js'

// Carry-over: documents on the target that survive a copy. They are read from the live collections and held in memory
// before the swap, then merged into the stage collections, so the live site never lacks them. The sentinel document is
// always carried, since a swap that dropped it would make the next run refuse.

export type CarryDocs = Map<string, Document[]>

export async function setAside(target: Db, carryOver: readonly CarryOver[], sentinel: ScrubCopyConfig['sentinel']): Promise<CarryDocs> {
  const out: CarryDocs = new Map()
  const take = async (collection: string, filter: Document): Promise<void> => {
    const docs = await target.collection(collection).find(filter).toArray()
    const have = out.get(collection) ?? []
    const seen = new Set(have.map((d) => String(d._id)))
    for (const d of docs) if (!seen.has(String(d._id))) have.push(d)
    out.set(collection, have)
  }
  await take(sentinel.collection, { _id: sentinel.id })
  for (const c of carryOver) {
    if (typeof c.collection !== 'string' || c.collection === '') throw new CopyRefusedError('config', 'a carry-over entry has no collection')
    await take(c.collection, c.filter ?? {})
  }
  return out
}

export type MergeCounts = { added: number; replaced: number; replacedIds: unknown[] }

function valueAt(doc: Document, path: string): unknown {
  let v: unknown = doc
  for (const part of path.split('.')) {
    if (v === null || typeof v !== 'object') return undefined
    v = (v as Record<string, unknown>)[part]
  }
  return v
}

// Merges into the stage collections. On a clash on `_id` or on a unique index the carry-over document wins, and the
// scrubbed row is deleted and counted.
export async function mergeCarryOver(target: Db, stagePrefix: string, docs: CarryDocs): Promise<Map<string, MergeCounts>> {
  const out = new Map<string, MergeCounts>()
  for (const [collection, list] of docs) {
    if (list.length === 0) continue
    const stage = target.collection(`${stagePrefix}${collection}`)
    const unique: string[][] = []
    try {
      for (const ix of await stage.indexes()) {
        if (ix.unique === true && ix.name !== '_id_') unique.push(Object.keys(ix.key as Record<string, unknown>))
      }
    } catch {
      // The stage collection does not exist yet, so it has no indexes.
    }
    const counts: MergeCounts = { added: 0, replaced: 0, replacedIds: [] }
    // Removes the scrubbed rows a filter matches, and remembers their ids.
    const remove = async (filter: Document): Promise<void> => {
      const ids = (await stage.find(filter, { projection: { _id: 1 } }).toArray()).map((d) => d._id)
      if (ids.length === 0) return
      counts.replaced += (await stage.deleteMany({ _id: { $in: ids } })).deletedCount
      counts.replacedIds.push(...ids)
    }
    for (const doc of list) {
      await remove({ _id: doc._id })
      for (const keys of unique) {
        const values = keys.map((k) => valueAt(doc, k))
        // A document that lacks one of the keys cannot clash by value.
        if (values.some((v) => v === undefined || v === null)) continue
        const filter: Document = { _id: { $ne: doc._id } }
        keys.forEach((k, i) => (filter[k] = values[i]))
        await remove(filter)
      }
      await stage.insertOne(doc)
      counts.added++
    }
    out.set(collection, counts)
  }
  return out
}
