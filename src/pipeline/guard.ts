import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Db } from 'mongodb'
import type { ScrubCopyConfig } from './config.js'
import { CopyRefusedError } from './errors.js'
import { helloHosts, hostsOverlap, isLoopbackHost, normalizeHost, uriHosts, uriReachesElsewhere } from './hosts.js'

// Check 1 and check 2: the archive, the target and the temp host. Every function here throws `CopyRefusedError`
// before anything has been created, and none of them prints a connection string.

export type ArchiveFacts = { ageHours: number; bytes: number }

// Check 1. The archive is a file on this machine, not empty, and within the age limit.
export function checkArchive(config: ScrubCopyConfig['source'], now: Date = new Date()): ArchiveFacts {
  const path = config.archive
  if (typeof path !== 'string' || path === '') throw new CopyRefusedError('archive', 'source.archive must be a path')
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) throw new CopyRefusedError('archive', 'source.archive must be a path, not a URL')
  if (!isAbsolute(path)) throw new CopyRefusedError('archive', 'source.archive must be an absolute path')
  if (!Number.isFinite(config.maxAgeHours) || config.maxAgeHours <= 0) {
    throw new CopyRefusedError('archive', 'source.maxAgeHours must be a number above 0')
  }
  let stat
  try {
    stat = statSync(path)
  } catch {
    throw new CopyRefusedError('archive', 'the archive does not exist')
  }
  if (!stat.isFile()) throw new CopyRefusedError('archive', 'the archive is not a file')
  if (stat.size === 0) throw new CopyRefusedError('archive', 'the archive is empty')
  const ageHours = (now.getTime() - stat.mtime.getTime()) / 3_600_000
  if (ageHours < -0.1) throw new CopyRefusedError('archive', 'the archive is dated in the future')
  if (ageHours > config.maxAgeHours) {
    throw new CopyRefusedError('archive', `the archive is ${Math.floor(ageHours)} hours old and the limit is ${config.maxAgeHours}`)
  }
  return { ageHours, bytes: stat.size }
}

// Check 2, the part that needs no connection: names and hosts.
export function checkTargetNames(config: Pick<ScrubCopyConfig, 'source' | 'target' | 'temp'>): void {
  const { source, target, temp } = config
  if (typeof target.db !== 'string' || target.db === '') throw new CopyRefusedError('target-not-allowed', 'target.db is required')
  if (!Array.isArray(target.allowedDbs) || !target.allowedDbs.includes(target.db)) {
    throw new CopyRefusedError('target-not-allowed', 'the target database is not on the allow-list')
  }
  const targetHosts = uriHosts(target.uri)
  if (targetHosts.length === 0) throw new CopyRefusedError('target-not-allowed', 'the target uri has no host')
  const allowed = new Set((target.allowedHosts ?? []).map((h) => normalizeHost(h)))
  if (!targetHosts.every((h) => allowed.has(h))) {
    throw new CopyRefusedError('target-not-allowed', 'the target host is not on the allow-list')
  }
  const sourceHosts = source.host === undefined ? [] : [normalizeHost(source.host)]
  // The source is an archive, so its identity is the database name and, when the host gives it, the host.
  if (target.db === source.db && (sourceHosts.length === 0 || hostsOverlap(targetHosts, sourceHosts))) {
    throw new CopyRefusedError('target-is-source', 'the target is the source')
  }
  const reach = uriReachesElsewhere(temp.uri)
  if (reach) throw new CopyRefusedError('temp-host', `the temp host cannot be checked as loopback: ${reach}`)
  const tempHosts = uriHosts(temp.uri)
  if (tempHosts.length === 0 || !tempHosts.every(isLoopbackHost)) {
    throw new CopyRefusedError('temp-host', 'the temp host is not on this machine (loopback only)')
  }
  if (hostsOverlap(tempHosts, targetHosts)) throw new CopyRefusedError('temp-host', 'the temp host is the target host')
  if (hostsOverlap(tempHosts, sourceHosts)) throw new CopyRefusedError('temp-host', 'the temp host is the source host')
}

function sentinelFilter(sentinel: ScrubCopyConfig['sentinel']): { _id: unknown } {
  if (!sentinel || typeof sentinel.collection !== 'string' || sentinel.collection === '' || sentinel.id === undefined || sentinel.id === null) {
    throw new CopyRefusedError('sentinel', 'the sentinel needs a collection and an id')
  }
  return { _id: sentinel.id }
}

// The sentinel document must be on the target. With none, the run refuses.
export async function assertSentinelOnTarget(targetDb: Db, sentinel: ScrubCopyConfig['sentinel']): Promise<void> {
  const filter = sentinelFilter(sentinel)
  const found = await targetDb.collection(sentinel.collection).countDocuments(filter as never, { limit: 1 })
  if (found === 0) throw new CopyRefusedError('sentinel', 'the sentinel document is not on the target')
}

// The sentinel must not be in the source. Called on the restored temp database, before anything is scrubbed.
export async function assertSentinelAbsentFromSource(tempDb: Db, sentinel: ScrubCopyConfig['sentinel']): Promise<void> {
  const filter = sentinelFilter(sentinel)
  const found = await tempDb.collection(sentinel.collection).countDocuments(filter as never, { limit: 1 })
  if (found > 0) throw new CopyRefusedError('sentinel', 'the sentinel document is in the source archive')
}

// Check 2, the part that needs the temp server: the members it reports must all be on this machine. A single host
// can still be a member of a set that lists hosts elsewhere, and the driver follows that list.
export function assertTempServerLoopback(hello: Record<string, unknown>): void {
  const members = helloHosts(hello)
  if (!members.every(isLoopbackHost)) {
    throw new CopyRefusedError('temp-host', 'the temp server reports members that are not on this machine (loopback only)')
  }
}

// The server's own system collections are not data this tool copies. They are left out of the restore, and this makes
// sure none is in the temp database before the scrubbed copy is dumped. A collection that cannot be dropped stops the run.
export async function removeSystemCollections(tempDb: Db): Promise<number> {
  let removed = 0
  for (const info of await tempDb.listCollections({}, { nameOnly: true }).toArray()) {
    if (!info.name.startsWith('system.')) continue
    try {
      await tempDb.dropCollection(info.name)
      removed++
    } catch {
      throw new CopyRefusedError('checks-failed', 'the temp database holds a system collection that cannot be removed')
    }
  }
  const left = (await tempDb.listCollections({}, { nameOnly: true }).toArray()).filter((c) => c.name.startsWith('system.'))
  if (left.length > 0) throw new CopyRefusedError('checks-failed', 'the temp database holds a system collection that cannot be removed')
  return removed
}
