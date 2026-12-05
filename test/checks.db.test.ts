import { writeFileSync } from 'node:fs'
import { readdirSync } from 'node:fs'
import { ObjectId } from 'mongodb'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { buildPlan, newRunKey, runCopy, scrubDatabase } from '../src/index.js'
import type { ScrubReport } from '../src/index.js'
import { checkCounts, checkFlags, checkSecrets, checkSpace } from '../src/checks/checks.js'
import { checkLinks, scanLinks } from '../src/checks/links.js'
import { activeHashes, collectOriginals, leakSweep } from '../src/checks/sweep.js'
import { restoreArchive, toolsAvailable } from '../src/pipeline/tools.js'
import { copyConfigInput } from './helpers/copyconfig.js'
import { Worlds, ids } from './helpers/copyworld.js'
import { type TestMongo, dockerAvailable, startMongo } from './helpers/mongo.js'

// Each check is shown to fail on the thing it is for. These need Docker and the mongo database tools, like the
// copy tests, and are skipped with a message without them.
const docker = dockerAvailable()
let mongo: TestMongo | undefined
let worlds: Worlds | undefined

beforeAll(async () => {
  if (!docker) {
    console.warn('checks.db.test.ts: Docker is not available, so these tests are skipped.')
    return
  }
  if (!(await toolsAvailable())) {
    console.warn('checks.db.test.ts: mongodump and mongorestore are not on the PATH, so these tests are skipped.')
    return
  }
  mongo = await startMongo({ second: true })
  worlds = new Worlds(mongo)
}, 240_000)

afterEach(async () => {
  await worlds?.cleanup()
})

afterAll(async () => {
  worlds?.removeFiles()
  await mongo?.stop()
})

const SUBJECTS = { orders: ['customer'], notes: ['author', 'reviewers'], audit: ['person'] }
const planOf = () => buildPlan(copyConfigInput(), { subject: SUBJECTS, personCollections: ['people'] })

// A temp-style database holding the made-up source, scrubbed or not.
async function restored(scrub: boolean) {
  const t = mongo as TestMongo
  const w = await (worlds as Worlds).make()
  await restoreArchive({ scratchDir: w.dir, uri: w.config.temp.uri, archive: w.archive, fromDb: w.names.src, toDb: w.names.temp })
  const db = t.client.db(w.names.temp)
  const space = { db, prefix: '' }
  const key = newRunKey()
  const plan = planOf()
  const originals = await collectOriginals(space, plan, key)
  const kept = new Map<string, Set<string>>()
  let report: ScrubReport | undefined
  if (scrub) {
    report = await scrubDatabase({
      ...w.config.scrub,
      db,
      config: copyConfigInput(),
      key,
      onRecordKeptReal: (c, id) => {
        const set = kept.get(c) ?? new Set<string>()
        set.add(String(id))
        kept.set(c, set)
      },
    })
  }
  return { w, db, space, key, plan, originals, kept, report }
}

describe.skipIf(!docker)('the checks catch what they are for', () => {
  it('the leak sweep finds originals that were not scrubbed, and names no value', async (ctx) => {
    if (!worlds) return ctx.skip()
    const raw = await restored(false)
    const none = new Map<string, Set<string>>()
    const hit = await leakSweep(raw.space, raw.plan, activeHashes(raw.originals, none), raw.key, none)
    expect(hit.passed).toBe(false)
    expect(hit.counts.hits).toBeGreaterThan(5)
    const text = hit.problems.join('\n')
    expect(text).not.toContain('real.test')
    expect(text).not.toContain('LEAK')
  })

  it('the leak sweep passes a scrubbed copy, finds a value put back, and skips records kept real', async (ctx) => {
    if (!worlds) return ctx.skip()
    const r = await restored(true)
    const ok = await leakSweep(r.space, r.plan, activeHashes(r.originals, r.kept), r.key, r.kept)
    expect(ok.passed).toBe(true)
    expect(ok.counts.originalsHeld).toBeGreaterThan(5)
    // The kept record holds its real email, and the sweep does not count it.
    expect(r.kept.get('people')?.has(String(ids.kept))).toBe(true)
    const keptRow = await r.db.collection('people').findOne({ _id: ids.kept })
    expect(String(keptRow?.email)).toContain('real.test')

    // A real phone number and a real email in kept fields of records that are not kept real.
    await r.db.collection('pages').insertOne({ title: { en: '202-555-0123' }, seo: { description: 'leak-plain@real.test' } })
    const bad = await leakSweep(r.space, r.plan, activeHashes(r.originals, r.kept), r.key, r.kept)
    expect(bad.passed).toBe(false)
    expect(bad.problems.some((p) => p.startsWith('pages:'))).toBe(true)
  })

  it('the secrets check finds secret keys, at the top and nested, and passes when there are none', async (ctx) => {
    if (!worlds) return ctx.skip()
    const r = await restored(true)
    expect((await checkSecrets(r.space, r.plan)).passed).toBe(true)
    await r.db.collection('people').updateOne({ _id: ids.plain }, { $set: { hash: 'x' } })
    const bad = await checkSecrets(r.space, r.plan)
    expect(bad.passed).toBe(false)
    expect(bad.counts.secretFieldsFound).toBe(1)
    await r.db.collection('people').updateOne({ _id: ids.plain }, { $unset: { hash: '' }, $set: { apiToken: 'z' } })
    expect((await checkSecrets(r.space, r.plan)).passed).toBe(false)
  })

  it('the count check finds a changed count and a collection that should be gone', async (ctx) => {
    if (!worlds) return ctx.skip()
    const r = await restored(false)
    const counts: Record<string, number> = {}
    for (const c of await r.db.listCollections({}, { nameOnly: true }).toArray()) counts[c.name] = await r.db.collection(c.name).countDocuments({})
    const engineReport = await scrubDatabase({ ...r.w.config.scrub, db: r.db, config: copyConfigInput(), key: newRunKey() })
    expect((await checkCounts(r.space, counts, engineReport)).passed).toBe(true)
    await r.db.collection('hooks').insertOne({ a: 1 })
    expect((await checkCounts(r.space, counts, engineReport)).problems.some((p) => p.startsWith('hooks:'))).toBe(true)
    await r.db.collection('hooks').drop()
    await r.db.collection('orders').deleteOne({})
    const missing = await checkCounts(r.space, counts, engineReport)
    expect(missing.passed).toBe(false)
    expect(missing.problems.some((p) => p.startsWith('orders:'))).toBe(true)
  })

  it('the link check finds a new broken link and ignores one the source already had', async (ctx) => {
    if (!worlds) return ctx.skip()
    const r = await restored(true)
    await r.db.collection('notes').insertOne({ author: new ObjectId(), reviewers: [] })
    const before = (await scanLinks(r.space, r.plan)).broken
    expect([...before.values()].reduce((a, b) => a + b, 0)).toBe(1)
    expect(checkLinks(before, before).passed).toBe(true)
    await r.db.collection('orders').insertOne({ customer: new ObjectId(), lines: [], total: 1 })
    const bad = checkLinks(before, (await scanLinks(r.space, r.plan)).broken)
    expect(bad.passed).toBe(false)
    expect(bad.counts.newlyBroken).toBe(1)
  })

  it('the flag check finds a flag the engine did not keep real, and a count over the ceiling', async (ctx) => {
    if (!worlds) return ctx.skip()
    const r = await restored(true)
    const report = r.report as ScrubReport
    const f = { collection: 'people', name: 'keepReal', maxFlagged: 5 }
    expect((await checkFlags(r.space, report, f, r.kept)).passed).toBe(true)
    await r.db.collection('people').updateOne({ _id: ids.plain }, { $set: { keepReal: true } })
    expect((await checkFlags(r.space, report, f, r.kept)).passed).toBe(false)
    await r.db.collection('people').updateOne({ _id: ids.plain }, { $set: { keepReal: false } })
    expect((await checkFlags(r.space, report, { ...f, maxFlagged: 0 }, r.kept)).passed).toBe(false)
  })

  it('a damaged archive stops the run without echoing anything from the tool', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await (worlds as Worlds).make()
    writeFileSync(w.archive, 'this is not an archive and holds x@real.test and LEAK-plain')
    const report = await runCopy(w.config, { log: () => {} })
    expect(report.status).toBe('failed')
    expect(report.reason).toMatch(/^mongorestore failed \(exit \d+\)$/)
    expect(JSON.stringify(report)).not.toContain('real.test')
    expect(readdirSync(w.dir).filter((n) => n.startsWith('payload-scrub-'))).toEqual([])
    expect((await (mongo as TestMongo).client.db(w.names.temp).listCollections().toArray()).length).toBe(0)
  })
})

describe('the space check', () => {
  it('fails closed when the target size is unknown or too small', () => {
    const base = { scratchDir: process.cwd(), needScratch: 10, needStage: 100, needPrev: 100 }
    expect(checkSpace({ ...base, targetFree: 10 ** 12 }).passed).toBe(true)
    expect(checkSpace({ ...base, targetFree: undefined }).passed).toBe(false)
    expect(checkSpace({ ...base, targetFree: 150 }).passed).toBe(false)
    expect(checkSpace({ ...base, targetFree: 10 ** 12, needScratch: 10 ** 18 }).passed).toBe(false)
    expect(checkSpace({ ...base, scratchDir: 'no-such-folder-here', targetFree: 10 ** 12 }).passed).toBe(false)
  })
})
