import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ObjectId } from 'mongodb'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SimulatedKill, runCopy, scrubTag } from '../src/index.js'
import { main } from '../src/cli.js'
import { MADE_UP_CITIES } from '../src/fakers/words.js'
import { Journal, Manifest } from '../src/pipeline/state.js'
import { toolsAvailable } from '../src/pipeline/tools.js'
import { type World, Worlds, MARKERS, ids } from './helpers/copyworld.js'
import { type TestMongo, dockerAvailable, startMongo } from './helpers/mongo.js'

// These tests need Docker for a throwaway MongoDB 7, and mongodump and mongorestore on the PATH.
// Without them they are skipped with a message.
const docker = dockerAvailable()
let tools = false
if (!docker) console.warn('copy.db.test.ts: Docker is not available, so the copy tests are skipped.')

let mongo: TestMongo | undefined
let worlds: Worlds | undefined
const quiet = { log: () => {} }

beforeAll(async () => {
  if (!docker) return
  tools = await toolsAvailable()
  if (!tools) {
    console.warn('copy.db.test.ts: mongodump and mongorestore are not on the PATH, so the copy tests are skipped.')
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

const target = (w: World) => (mongo as TestMongo).second!.client.db(w.names.target)
const tempDb = (w: World) => (mongo as TestMongo).client.db(w.names.temp)
const make = (o?: Parameters<Worlds['make']>[0]) => (worlds as Worlds).make(o)

async function names(w: World): Promise<string[]> {
  return (await target(w).listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).sort()
}
async function dumpTarget(w: World): Promise<string> {
  const out: Record<string, unknown[]> = {}
  for (const n of await names(w)) out[n] = await target(w).collection(n).find({}).sort({ _id: 1 }).toArray()
  return JSON.stringify(out)
}
const readReports = (w: World) => ({
  json: readFileSync(join(w.config.reportDir as string, 'report.json'), 'utf8'),
  md: readFileSync(join(w.config.reportDir as string, 'report.md'), 'utf8'),
})
const tempLeft = async (w: World) => (await tempDb(w).listCollections({}, { nameOnly: true }).toArray()).length
const scratchLeft = (w: World) => readdirSync(w.dir).filter((n) => n.startsWith('payload-scrub-'))

describe.skipIf(!docker)('the copy pipeline', () => {
  it('copies, scrubs, swaps and cleans up, and the report holds no real value', async (ctx) => {
    if (!worlds) return ctx.skip()
    const order: string[] = []
    const w = await make({
      postCopy: [
        {
          name: 'seed',
          run: async () => {
            // The previous copies are still there while the commands run.
            order.push(`prev:${(await names(w)).filter((n) => n.startsWith('_scrub_prev_')).length > 0}`)
          },
        },
        { name: 'index', run: () => void order.push('index') },
      ],
    })
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('passed')
    expect(report.targetTouched).toBe(true)
    expect(order).toEqual(['prev:true', 'index'])

    // The flag read got only the temp handle, the collection and the ids.
    expect(w.calls).toEqual(['flag:collection,db,ids'])

    // Checks 1 to 10 all passed, and the stage copy passed the same checks.
    expect(report.checks.every((c) => c.passed)).toBe(true)
    expect(report.stageChecks.length).toBeGreaterThanOrEqual(5)
    expect(report.stageChecks.every((c) => c.passed)).toBe(true)
    expect(new Set(report.checks.map((c) => c.id))).toEqual(new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]))
    // The sweep held originals and scanned strings, so a pass means something.
    const sweep = report.checks.find((c) => c.id === 5)!
    expect(sweep.counts.originalsHeld).toBeGreaterThan(5)
    expect(sweep.counts.stringsScanned).toBeGreaterThan(20)
    expect(sweep.counts.hits).toBe(0)

    // The target now holds the scrubbed copy, the carried documents and the sentinel, and no helper collections.
    const live = await names(w)
    expect(live).toEqual(['audit', 'globals', 'notes', 'orders', 'pages', 'people', 'scrub_sentinel', 'unrelated'])
    expect(live.some((n) => n.startsWith('_scrub_'))).toBe(false)
    const everything = await dumpTarget(w)
    for (const marker of MARKERS) expect(everything).not.toContain(marker)
    expect(everything).not.toContain('OLD-live')
    expect(everything).toContain('OLD-unrelated')
    expect(everything).toContain('KEPT-ok Name')
    const people = await target(w).collection('people').find({}).toArray()
    expect(people).toHaveLength(4)
    expect(people.some((p) => p.name === 'Carry Same Id')).toBe(true)
    expect(people.some((p) => p.name === 'Carry Clash')).toBe(true)
    expect(report.carryOver?.people).toEqual({ added: 2, replaced: 2 })
    expect(await target(w).collection('scrub_sentinel').countDocuments({ _id: 'sentinel-1' as never })).toBe(1)

    // The sentinel is not a scrubbed document, and the dropped and ruleless collections are gone.
    expect(live).not.toContain('hooks')
    expect(live).not.toContain('mystery')
    expect(report.engine?.collections.mystery?.reason).toBe('no-rule')

    // Clean-up: the temp database, the scratch folder and the manifest are gone, the journal says complete.
    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
    expect(Journal.read(w.stateDir)?.data.phase).toBe('complete')
    expect(report.swap?.prevDropped).toBe(true)

    // The report is counts only: no original value, id or marker, in either file.
    const files = readReports(w)
    for (const text of [files.json, files.md, JSON.stringify(report)]) {
      for (const marker of [...MARKERS, 'KEPT-ok', 'real.test', 'SW1A', '555 0123', String(ids.plain), String(ids.kept)]) {
        expect(text).not.toContain(marker)
      }
    }
    expect(files.md).toContain('Result: **passed**')
    expect(files.md).toContain('Stop outgoing mail')
  }, 120_000)

  it('refuses an archive that is too old, and touches nothing', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    ;(worlds as Worlds).age(w, 30)
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.targetTouched).toBe(false)
    expect(report.checks[0]?.passed).toBe(false)
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
  })

  it('refuses a target with no sentinel document', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ keepSentinel: true })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.reason).toContain('sentinel')
    expect(await dumpTarget(w)).toBe(before)
  })

  it('refuses a source archive that holds the sentinel, before anything is scrubbed', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ extraSource: { scrub_sentinel: [{ _id: 'sentinel-1' }] } })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.reason).toContain('sentinel')
    expect(report.engine).toBeUndefined()
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
  })

  it('stops before the target is touched when a check fails', async (ctx) => {
    if (!worlds) return ctx.skip()
    // An email-shaped value in a kept label field is not a fake, so the leak sweep fails.
    const w = await make({ extraSource: { pages: [{ _id: new ObjectId(), title: { en: 'stray@real.test' }, seo: {} }] } })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.targetTouched).toBe(false)
    expect(report.checks.find((c) => c.id === 5)?.passed).toBe(false)
    expect(report.stageChecks).toEqual([])
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
    expect(readReports(w).md).not.toContain('stray')
  })

  it('refuses the swap with maintenance mode off, and removes the stage copy', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ isMaintenanceOn: () => false })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.stoppedAt).toBe('maintenance mode')
    expect(report.targetTouched).toBe(true)
    expect(report.swap).toBeUndefined()
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
  })

  it('stops when a carry-over row would break links, and when a carry-over document links nowhere', async (ctx) => {
    if (!worlds) return ctx.skip()
    // A carry-over document that clashes on a unique value with a linked person removes that person and breaks the orders that link it.
    const w = await make({
      carryOver: [{ collection: 'people', filter: { carry: true } }],
      extraTarget: { people: [{ _id: new ObjectId(), name: 'Carry Plain', birthYear: 1990, carry: true }] },
    })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.stageChecks.some((c) => !c.passed)).toBe(true)
    expect(await dumpTarget(w)).toBe(before)

    // A carried order that links to a person who is not in the copy.
    const w2 = await make({
      carryOver: [{ collection: 'orders', filter: { carry: true } }],
      extraTarget: { orders: [{ _id: new ObjectId(), carry: true, customer: new ObjectId(), total: 3 }] },
    })
    const before2 = await dumpTarget(w2)
    const report2 = await runCopy(w2.config, quiet)
    expect(report2.status).toBe('refused')
    expect(report2.reason).toContain('carry-over')
    expect(await dumpTarget(w2)).toBe(before2)
  }, 120_000)

  it('rolls a failed swap back and leaves the old collections in place', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const before = await dumpTarget(w)
    let n = 0
    const report = await runCopy(w.config, {
      ...quiet,
      swapHooks: {
        afterStep: () => {
          // Fail after the orders collection has its old copy moved aside.
          if (++n === 7) throw new Error('boom')
        },
      },
    })
    expect(report.status).toBe('failed')
    expect(report.reason).toContain('rolled back')
    expect(report.swap?.state).toBe('rolled-back')
    expect(await dumpTarget(w)).toBe(before)
    expect(Journal.read(w.stateDir)?.data.collections.every((c) => c.state === 'untouched')).toBe(true)
    expect(await tempLeft(w)).toBe(0)
  }, 120_000)

  it('keeps prev when a run is killed mid-swap, and the next run rolls back from it', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const before = await dumpTarget(w)
    let n = 0
    const report = await runCopy(w.config, {
      ...quiet,
      swapHooks: {
        afterStep: () => {
          if (++n === 7) throw new SimulatedKill()
        },
      },
    })
    expect(report.status).toBe('failed')
    const after = await names(w)
    // The previous copies are still there, and clean-up did not drop them or the stage collections.
    expect(after.some((x) => x.startsWith('_scrub_prev_'))).toBe(true)
    expect(after.some((x) => x.startsWith('_scrub_stage_'))).toBe(true)
    expect(Journal.read(w.stateDir)?.unfinished).toBe(true)
    expect(existsSync(Manifest.file(w.stateDir))).toBe(true)

    // The next run rolls the swap back from prev, cleans up by the manifest, and then does its own copy.
    const next = await runCopy(w.config, quiet)
    expect(next.status).toBe('passed')
    const live = await names(w)
    expect(live.some((x) => x.startsWith('_scrub_'))).toBe(false)
    expect(await dumpTarget(w)).not.toBe(before)
    expect(await dumpTarget(w)).not.toContain('OLD-live')
  }, 180_000)

  it('stops and leaves prev alone when the next run cannot roll back', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    let n = 0
    await runCopy(w.config, {
      ...quiet,
      swapHooks: {
        afterStep: () => {
          if (++n === 8) throw new SimulatedKill()
        },
      },
    })
    const journal = Journal.read(w.stateDir) as Journal
    const first = journal.data.collections.find((c) => c.name === 'orders')!
    // Somebody dropped the previous copy of a collection that has its new copy in place.
    await target(w).dropCollection(first.prev)
    const prevBefore = (await names(w)).filter((x) => x.startsWith('_scrub_prev_'))
    const next = await runCopy(w.config, quiet)
    expect(next.status).toBe('failed')
    expect(next.reason).toContain('rollback failed')
    expect(next.reason).toContain(first.name)
    expect((await names(w)).filter((x) => x.startsWith('_scrub_prev_'))).toEqual(prevBefore)
  }, 180_000)

  it('keeps prev when a post-copy command fails, and the next run refuses until it is dealt with', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({
      postCopy: [{ name: 'broken command', run: () => { throw new Error('the value x@real.test is bad') } }],
    })
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('failed')
    expect(report.postCopy).toEqual([{ name: 'broken command', ok: false }])
    expect(report.swap?.prevDropped).toBe(false)
    const live = await names(w)
    expect(live.filter((x) => x.startsWith('_scrub_prev_')).length).toBeGreaterThan(0)
    // The failing command's message is never kept.
    expect(JSON.stringify(report)).not.toContain('real.test')
    expect(readReports(w).md).not.toContain('real.test')

    const again = await runCopy(w.config, quiet)
    expect(again.status).toBe('refused')
    expect(again.reason).toContain('_scrub_prev_')
    expect(again.targetTouched).toBe(false)
    expect((await names(w)).filter((x) => x.startsWith('_scrub_prev_'))).toEqual(live.filter((x) => x.startsWith('_scrub_prev_')))
  }, 180_000)

  it('cleans an earlier run up by its manifest only', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    // What a killed run leaves: a manifest that lists a temp database, a stage collection and a scratch folder.
    // The earlier run's temp database is named for its run id, as this tool names it.
    const leftTemp = 'scrub_temp_old'
    const leftScratch = join(w.dir, 'payload-scrub-leftover')
    const m = Manifest.start(w.stateDir, 'old')
    m.add({ kind: 'path', path: leftScratch })
    m.add({ kind: 'temp-database', db: leftTemp })
    m.add({ kind: 'stage-collection', db: w.names.target, name: '_scrub_stage_recorded' })
    await (mongo as TestMongo).client.db(leftTemp).collection('x').insertOne({ a: 1 })
    await target(w).collection('_scrub_stage_recorded').insertOne({ a: 1 })
    // Things with the same kind of name that the manifest does not list.
    await (mongo as TestMongo).client.db(`${leftTemp}_other`).collection('x').insertOne({ a: 1 })
    await target(w).collection('unlisted_stage').insertOne({ a: 1 })
    mkdirSync(leftScratch)
    mkdirSync(join(w.dir, 'payload-scrub-unlisted'))

    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('passed')
    expect(existsSync(leftScratch)).toBe(false)
    expect(existsSync(join(w.dir, 'payload-scrub-unlisted'))).toBe(true)
    const dbs = (await (mongo as TestMongo).client.db().admin().listDatabases()).databases.map((d) => d.name)
    expect(dbs).not.toContain(leftTemp)
    expect(dbs).toContain(`${leftTemp}_other`)
    expect(await names(w)).not.toContain('_scrub_stage_recorded')
    expect(await names(w)).toContain('unlisted_stage')
    await (mongo as TestMongo).client.db(`${leftTemp}_other`).dropDatabase()
  }, 180_000)

  it('refuses a temp database that already holds collections it did not make', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    await tempDb(w).collection('stranger').insertOne({ a: 1 })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.reason).toContain('temp database')
    expect(await dumpTarget(w)).toBe(before)
    // The run did not drop what it did not make.
    expect(await tempLeft(w)).toBe(1)
  })

  it('stops on an untyped field before it connects or restores anything', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const config = w.config
    const payload = await config.payloadConfig
    payload.collections = payload.collections.map((c) =>
      c.slug === 'orders' ? { ...c, fields: [...c.fields, { name: 'mystery', type: 'json' }] } : c,
    )
    const report = await runCopy({ ...config, payloadConfig: payload }, quiet)
    expect(report.status).toBe('refused')
    expect(report.checks.find((c) => c.id === 3)?.passed).toBe(false)
    expect(report.targetTouched).toBe(false)
    expect(await tempLeft(w)).toBe(0)
  })

  it('hands scrub.cityNames from the copy config to the engine', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ extraSource: { places: [{ _id: new ObjectId(), address: '12 LEAK Street' }] } })
    const payload = await w.config.payloadConfig
    payload.collections = [
      ...payload.collections,
      { slug: 'places', fields: [{ name: 'address', type: 'text', custom: scrubTag('street-address') }] },
    ]
    const config = { ...w.config, payloadConfig: payload, scrub: { ...w.config.scrub, cityNames: 'made-up' as const } }
    const report = await runCopy(config, quiet)
    expect(report.status).toBe('passed')
    const [place] = await target(w).collection('places').find({}).toArray()
    expect(MADE_UP_CITIES as readonly string[]).toContain(String(place!.address).split(', ')[1])
  }, 120_000)

  it('refuses an unknown scrub.cityNames before it connects or restores anything', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const before = await dumpTarget(w)
    const steps: string[] = []
    const report = await runCopy(
      { ...w.config, scrub: { ...w.config.scrub, cityNames: 'fake' as never } },
      { ...quiet, onStep: (step) => void steps.push(step) },
    )
    expect(report.status).toBe('refused')
    expect(report.targetTouched).toBe(false)
    expect(steps).not.toContain('connect')
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
  })

  it('runs from the command line with a config file loaded by dynamic import', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const file = join(w.dir, 'scrub.config.mjs')
    // The config object holds functions, so the file hands over one the test put on globalThis.
    writeFileSync(file, 'export default globalThis.__scrubCopyTestConfig\n')
    ;(globalThis as Record<string, unknown>).__scrubCopyTestConfig = w.config
    const lines: string[] = []
    try {
      const code = await main(['copy', '--config', file], { out: (l) => lines.push(l), err: (l) => lines.push(l) })
      expect(code).toBe(0)
    } finally {
      delete (globalThis as Record<string, unknown>).__scrubCopyTestConfig
    }
    const text = lines.join('\n')
    expect(text).toContain('Result: passed. 0 checks failed.')
    for (const marker of [...MARKERS, 'real.test', 'KEPT-ok']) expect(text).not.toContain(marker)
    expect(await dumpTarget(w)).not.toContain('OLD-live')
  }, 120_000)
})
