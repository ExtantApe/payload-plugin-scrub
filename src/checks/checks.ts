import { statfsSync } from 'node:fs'
import type { ScrubReport } from '../engine/report.js'
import type { LeafNode, Level, Plan } from '../plan.js'
import type { WalkResult } from '../walk.js'
import { isCovered } from '../walk.js'
import { type CheckResult, type Space, checkResult, listLogical, stored } from './types.js'
import { idKey, ownerOf } from './traverse.js'
import { isPlainObject } from '../engine/doc.js'

// The smaller checks. Each takes plain inputs and returns a `CheckResult` with counts and short plain problems.

// Check 3: type coverage. The walker found nothing, and no collection in the data was left without a rule.
export async function checkCoverage(walk: WalkResult, space: Space, report: ScrubReport): Promise<CheckResult> {
  const problems: string[] = []
  if (walk.untyped.length > 0) problems.push(`${walk.untyped.length} fields have no type`)
  if (walk.stale.length > 0) problems.push(`${walk.stale.length} stale tags`)
  if (walk.missingSubject.length > 0) problems.push(`${walk.missingSubject.length} person links are missing from subject`)
  if (walk.invalidSubject.length > 0) problems.push(`${walk.invalidSubject.length} invalid subject entries`)
  const left = await listLogical(space)
  let unruled = 0
  for (const name of left) {
    const entry = Object.hasOwn(report.collections, name) ? report.collections[name] : undefined
    if (!entry || entry.action !== 'scrubbed') {
      unruled++
      problems.push(`${name}: left in the copy without a scrub rule`)
    }
  }
  const dropped = Object.values(report.collections).filter((c) => c.action === 'dropped').length
  return checkResult(
    3,
    'Type coverage',
    { untypedFields: walk.untyped.length, collectionsWithoutRule: unruled, collectionsDropped: dropped },
    problems,
  )
}

export function walkIsClean(walk: WalkResult): boolean {
  return isCovered(walk)
}

export type CountAdjust = { added: number; removed: number }

// Check 4: document counts. Against the source, then against what the engine says it wrote. On the stage copy the
// carry-over rows are added and the scrubbed rows they replaced are taken off.
export async function checkCounts(
  space: Space,
  sourceCounts: Record<string, number>,
  report: ScrubReport,
  carry: Map<string, CountAdjust> = new Map(),
  id = 4,
  name = 'Document counts',
): Promise<CheckResult> {
  const problems: string[] = []
  const present = new Set(await listLogical(space))
  let compared = 0
  for (const [coll, entry] of Object.entries(report.collections)) {
    const sourceCount = Object.hasOwn(sourceCounts, coll) ? sourceCounts[coll] : undefined
    if (sourceCount !== undefined && entry.read !== sourceCount) {
      problems.push(`${coll}: the engine read ${entry.read} documents and the source has ${sourceCount}`)
    }
    const adjust = carry.get(coll) ?? { added: 0, removed: 0 }
    if (entry.action === 'dropped') {
      if (present.has(coll) && !carry.has(coll)) problems.push(`${coll}: dropped, but still in the copy`)
      continue
    }
    if (!present.has(coll)) {
      problems.push(`${coll}: missing from the copy`)
      continue
    }
    const count = await space.db.collection(stored(space, coll)).countDocuments({})
    const expected = (sourceCount ?? entry.read) - entry.dropped + adjust.added - adjust.removed
    compared++
    if (count !== expected) problems.push(`${coll}: ${count} documents, expected ${expected}`)
  }
  for (const [coll, adjust] of carry) {
    if (Object.hasOwn(report.collections, coll)) continue
    if (!present.has(coll)) problems.push(`${coll}: carry-over collection missing from the copy`)
    else {
      const count = await space.db.collection(stored(space, coll)).countDocuments({})
      if (count !== adjust.added) problems.push(`${coll}: ${count} documents, expected ${adjust.added}`)
    }
  }
  for (const coll of present) {
    if (!Object.hasOwn(report.collections, coll) && !carry.has(coll)) problems.push(`${coll}: in the copy but not in the engine report`)
  }
  return checkResult(id, name, { collectionsCompared: compared }, problems)
}

// Check 6: no value in any `secret` field. A secret key that is present in the copy at all counts, since it should
// have been dropped.
export async function checkSecrets(space: Space, plan: Plan, id = 6, name = 'No secrets'): Promise<CheckResult> {
  const secretPaths = new Map<string, string[]>()
  for (const t of plan.targets) {
    const paths: string[] = []
    collectSecretPaths(t.level, paths)
    secretPaths.set(`${t.kind}:${t.slug}`, paths)
  }
  const problems: string[] = []
  let docs = 0
  let found = 0
  for (const coll of await listLogical(space)) {
    const owner = ownerOf(plan, coll)
    const isGlobals = coll === 'globals'
    if (!owner && !isGlobals) continue
    let n = 0
    for await (const doc of space.db.collection(stored(space, coll)).find({})) {
      docs++
      let paths: string[] | undefined
      let root: unknown = doc
      if (isGlobals) {
        const t = plan.targets.find((x) => x.kind === 'global' && x.slug === doc.globalType)
        paths = t ? secretPaths.get(`global:${t.slug}`) : undefined
      } else if (owner) {
        paths = secretPaths.get(`${owner.target.kind}:${owner.target.slug}`)
        if (owner.versions) root = doc.version
      }
      if (paths && paths.length > 0) n += countSecretKeys(root, paths)
    }
    if (n > 0) problems.push(`${coll}: ${n} secret fields present`)
    found += n
  }
  return checkResult(id, name, { documentsScanned: docs, secretFieldsFound: found }, problems)
}

function collectSecretPaths(level: Level, out: string[]): void {
  walkPlanLeaves(level, (leaf) => {
    if (leaf.resolved.type === 'secret') out.push(leaf.path)
  })
}

function walkPlanLeaves(level: Level, visit: (leaf: LeafNode) => void): void {
  for (const node of level.nodes) {
    if (node.kind === 'leaf') visit(node)
    else if (node.kind === 'blocks') for (const l of node.blocks.values()) walkPlanLeaves(l, visit)
    else walkPlanLeaves(node.children, visit)
  }
}

// Walks the stored keys, ignoring array positions and block type names, and counts a key whose path is a secret path
// or sits under one.
function countSecretKeys(value: unknown, secret: string[], path = '', depth = 0): number {
  if (depth > 64) return 0
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + countSecretKeys(v, secret, path, depth + 1), 0)
  if (!isPlainObject(value)) return 0
  let n = 0
  for (const [k, v] of Object.entries(value)) {
    const p = path === '' ? k : `${path}.${k}`
    if (secret.some((s) => p === s || p.startsWith(`${s}.`))) n++
    else n += countSecretKeys(v, secret, p, depth + 1)
  }
  return n
}

// Check 7: each flagged record copied real passes the flag check. The engine decides this with the audit entry and
// `isEligible`. This check reads the result back: the number of records with the flag on in the copy equals the number
// the engine says it kept real, they are the ones it named, and the reasons add up.
export async function checkFlags(
  space: Space,
  report: ScrubReport,
  flag: { collection: string; name: string; maxFlagged: number } | undefined,
  keptReal: Map<string, Set<string>>,
  // Documents to leave out, such as carry-over rows on the stage copy.
  skipIds: Set<string> = new Set(),
): Promise<CheckResult> {
  const f = report.flagged
  const problems: string[] = []
  const forced = f.forcedToScrub['no-audit-entry'] + f.forcedToScrub['latest-change-not-flagged'] + f.forcedToScrub['not-eligible']
  if (!flag) {
    if (f.total !== 0 || f.copiedReal !== 0) problems.push('records were kept real with no flag configured')
    return checkResult(7, 'Flagged records', { flagged: 0, copiedReal: 0, forcedToScrub: 0 }, problems)
  }
  if (f.copiedReal + forced !== f.total) problems.push('the flagged counts do not add up')
  if (f.total > flag.maxFlagged) problems.push(`${f.total} flagged records is over the ceiling of ${flag.maxFlagged}`)
  const present = new Set(await listLogical(space))
  let live = 0
  if (present.has(flag.collection)) {
    const col = space.db.collection(stored(space, flag.collection))
    const kept = keptReal.get(flag.collection) ?? new Set<string>()
    let unexplained = false
    for await (const doc of col.find({ [flag.name]: true }, { projection: { _id: 1 } })) {
      if (skipIds.has(idKey(doc._id))) continue
      live++
      if (!kept.has(idKey(doc._id))) unexplained = true
    }
    if (live !== f.copiedReal) problems.push(`${live} records have the flag on in the copy and ${f.copiedReal} were kept real`)
    if (unexplained) problems.push('a record has the flag on in the copy and was not kept real by the engine')
  } else if (f.copiedReal > 0) problems.push('the flag collection is missing from the copy')
  return checkResult(7, 'Flagged records', { flagged: f.total, copiedReal: f.copiedReal, forcedToScrub: forced }, problems)
}

// Check 9: free space on the runner and on the target. `needStage` is the size of the stage copy and `needPrev` the
// size of the live collections that become `prev`. Both must fit.
export function checkSpace(args: {
  scratchDir: string
  needScratch: number
  // Anything but a finite number of bytes, zero or more, fails the check.
  targetFree: unknown
  needStage: number
  needPrev: number
}): CheckResult {
  const problems: string[] = []
  let runnerFree = -1
  try {
    const s = statfsSync(args.scratchDir)
    runnerFree = Number(s.bavail) * Number(s.bsize)
    if (!Number.isFinite(runnerFree)) {
      runnerFree = -1
      problems.push('the free space on the runner cannot be read')
    }
  } catch {
    problems.push('the free space on the runner cannot be read')
  }
  if (runnerFree >= 0 && runnerFree < args.needScratch) problems.push('the runner has too little free space for the stage dump')
  const free = typeof args.targetFree === 'number' && Number.isFinite(args.targetFree) && args.targetFree >= 0 ? args.targetFree : undefined
  const needs = [args.needScratch, args.needStage, args.needPrev]
  if (!needs.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0)) problems.push('the size of the copy cannot be read')
  if (free === undefined) problems.push('the free space on the target is not a number of bytes; supply targetFreeBytes')
  else if (free < args.needStage + args.needPrev) problems.push('the target has too little free space for the stage copy and the previous copies')
  return checkResult(
    9,
    'Free space',
    {
      runnerFreeMB: Math.max(0, Math.floor(runnerFree / 1e6)),
      targetFreeMB: free === undefined ? -1 : Math.floor(free / 1e6),
      needStageMB: Math.ceil(args.needStage / 1e6),
      needPrevMB: Math.ceil(args.needPrev / 1e6),
    },
    problems,
  )
}
