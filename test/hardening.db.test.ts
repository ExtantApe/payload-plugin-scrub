import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { SimulatedKill, runCopy } from '../src/index.js'
import { removeSystemCollections } from '../src/pipeline/guard.js'
import { Journal, Manifest, StageLedger } from '../src/pipeline/state.js'
import { dumpDatabase, toolsAvailable } from '../src/pipeline/tools.js'
import { type World, Worlds, ids } from './helpers/copyworld.js'
import { buildChild, removeBuild, startChild } from './helpers/child.js'
import { type TestMongo, dockerAvailable, startMongo } from './helpers/mongo.js'

// Needs Docker for a throwaway MongoDB 7, and mongodump and mongorestore on the PATH. Without them these are skipped.
// The kill and signal tests run the copy in a child process that is stopped by a real signal.
const docker = dockerAvailable()
let tools = false
if (!docker) console.warn('hardening.db.test.ts: Docker is not available, so these tests are skipped.')

let mongo: TestMongo | undefined
let worlds: Worlds | undefined
let script = ''
const quiet = { log: () => {} }

beforeAll(async () => {
  if (!docker) return
  tools = await toolsAvailable()
  if (!tools) {
    console.warn('hardening.db.test.ts: mongodump and mongorestore are not on the PATH, so these tests are skipped.')
    return
  }
  script = buildChild()
  mongo = await startMongo({ second: true })
  worlds = new Worlds(mongo)
}, 300_000)

afterEach(async () => {
  await worlds?.cleanup()
})

afterAll(async () => {
  worlds?.removeFiles()
  removeBuild()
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
const tempLeft = async (w: World) => (await tempDb(w).listCollections({}, { nameOnly: true }).toArray()).length
const scratchLeft = (w: World) => readdirSync(w.dir).filter((n) => n.startsWith('payload-scrub-'))

function paramsFile(w: World, pause: { swap?: string; step?: string }): string {
  const m = mongo as TestMongo
  const file = join(w.dir, 'child.json')
  writeFileSync(
    file,
    JSON.stringify({ archive: w.archive, names: w.names, tempUri: m.uri, targetUri: m.second!.uri, stateDir: w.stateDir, dir: w.dir, pause }),
  )
  return file
}

describe.skipIf(!docker)('system collections in the archive', () => {
  const source = { 'system.js': [{ _id: 'helper', value: 'function () { return 1 }' }] }

  it('removes system collections from a temp database', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    await tempDb(w).collection('system.js').insertOne({ _id: 'helper', value: 'x' } as never)
    await tempDb(w).collection('plain').insertOne({ a: 1 })
    expect(await removeSystemCollections(tempDb(w))).toBe(1)
    expect((await tempDb(w).listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)).toEqual(['plain'])
  })

  it('does not restore them into the temp database or the target, on a finished run or a refused one', async (ctx) => {
    if (!worlds) return ctx.skip()
    const refused = await make({ extraSource: source, isMaintenanceOn: () => false })
    const before = await dumpTarget(refused)
    const seen: string[] = []
    const report = await runCopy(refused.config, {
      ...quiet,
      onStep: async (step) => {
        if (step === 'scrub') {
          seen.push(...(await tempDb(refused).listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name))
        }
      },
    })
    expect(report.status).toBe('refused')
    expect(seen.length).toBeGreaterThan(3)
    expect(seen.some((n) => n.startsWith('system.'))).toBe(false)
    expect(await dumpTarget(refused)).toBe(before)
    expect((await names(refused)).some((n) => n.includes('system.js'))).toBe(false)

    const done = await make({ extraSource: source })
    const ok = await runCopy(done.config, quiet)
    expect(ok.status).toBe('passed')
    const live = await names(done)
    expect(live.some((n) => n.includes('system.js'))).toBe(false)
    expect(JSON.stringify(await dumpTarget(done))).not.toContain('function () { return 1 }')
  }, 180_000)
})

describe.skipIf(!docker)('check 9 in a run', () => {
  it.each([
    ['undefined', () => undefined],
    ['null', () => null],
    ['Infinity', () => Number.POSITIVE_INFINITY],
    ['NaN', () => Number.NaN],
    ['a numeric string', () => '1000000000000'],
    ['an object', () => ({ free: 10 ** 12 })],
    ['a function that throws', () => { throw new Error('no answer') }],
  ])('stops before the target is touched when the free space is %s', async (_name, free) => {
    if (!worlds) return
    const w = await make()
    w.config.targetFreeBytes = free as never
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.targetTouched).toBe(false)
    expect(report.checks.find((c) => c.id === 9)?.passed).toBe(false)
    expect(await dumpTarget(w)).toBe(before)
    expect(await tempLeft(w)).toBe(0)
  }, 120_000)
})

// The target has a live audit collection, so audit is the first collection the swap moves aside.
const LIVE_AUDIT = { audit: [{ person: null, flagged: false, by: 'OLD-live audit' }] }

describe.skipIf(!docker)('the swap journal and a kill', () => {
  it('reads as unfinished after a stop between the first rename and the journal write, and rolls back', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ extraTarget: LIVE_AUDIT })
    const before = await dumpTarget(w)
    let first = true
    const report = await runCopy(w.config, {
      ...quiet,
      swapHooks: {
        afterRename: () => {
          if (first) {
            first = false
            throw new SimulatedKill()
          }
        },
      },
    })
    expect(report.status).toBe('failed')
    expect(Journal.read(w.stateDir)?.unfinished).toBe(true)
    const live = await names(w)
    expect(live.some((n) => n.startsWith('_scrub_prev_'))).toBe(true)

    w.config.isMaintenanceOn = () => false
    const next = await runCopy(w.config, quiet)
    expect(next.status).toBe('refused')
    expect(await dumpTarget(w)).toBe(before)
    expect((await names(w)).some((n) => n.startsWith('_scrub_'))).toBe(false)
  }, 180_000)

  // Each point is a real SIGKILL to a child process that runs the copy and waits there.
  it.each([
    ['audit:old:before', 'before the first rename'],
    ['audit:old:after', 'right after the first rename, before the journal is written'],
    ['audit:new:before', 'between the two renames of one collection'],
    ['audit:new:after', 'after the second rename, before the journal is written'],
    ['orders:old:after', 'in the middle of the list'],
    ['globals:new:after', 'a collection the target did not have yet'],
    ['scrub_sentinel:new:after', 'after the very last rename'],
  ])('a SIGKILL at %s (%s) rolls back on the next run and every live collection is back', async (point) => {
    if (!worlds) return
    const w = await make({ extraTarget: LIVE_AUDIT })
    const before = await dumpTarget(w)
    const child = startChild(script, paramsFile(w, { swap: point }))
    await child.waitFor('PAUSED')
    child.process.kill('SIGKILL')
    const ended = await child.exited
    expect(ended.signal).toBe('SIGKILL')

    // The child stopped inside the swap: the journal says so, and nothing was cleaned up.
    expect(Journal.read(w.stateDir)?.unfinished).toBe(true)
    expect(existsSync(Manifest.file(w.stateDir))).toBe(true)
    if (point === 'audit:old:after') {
      // The window the journal used to miss: the live collection is gone and the intent is already on disk.
      expect(await names(w)).not.toContain('audit')
      expect(Journal.read(w.stateDir)?.data.collections.find((c) => c.name === 'audit')?.state).toBe('moving')
    }

    w.config.isMaintenanceOn = () => false
    const next = await runCopy(w.config, quiet)
    expect(next.status).toBe('refused')
    expect(next.stoppedAt).toBe('maintenance mode')
    expect(await dumpTarget(w)).toBe(before)
    expect((await names(w)).some((n) => n.startsWith('_scrub_'))).toBe(false)
    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
  }, 240_000)
})

describe.skipIf(!docker)('a carry-over document that replaces a linked row', () => {
  it('stops the run when another record links to the replaced row, and the target is untouched', async (ctx) => {
    if (!worlds) return ctx.skip()
    // The carried person has the same _id as a scrubbed person that an order and a note link to.
    const w = await make({
      carryOver: [{ collection: 'people', filter: { carry: true } }],
      extraTarget: { people: [{ _id: ids.plain, name: 'Carry Linked', birthYear: 1999, carry: true }] },
    })
    const before = await dumpTarget(w)
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.reason).toContain('carry-over')
    expect(report.stageChecks.some((c) => !c.passed && c.counts.linksToReplaced !== undefined && c.counts.linksToReplaced > 0)).toBe(true)
    expect(report.swap).toBeUndefined()
    expect(await dumpTarget(w)).toBe(before)
    expect((await names(w)).some((n) => n.startsWith('_scrub_'))).toBe(false)
    expect(JSON.stringify(report)).not.toContain(String(ids.plain))
  }, 180_000)

  it('lets a carry-over document replace a row that nothing links to', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('passed')
    expect(report.carryOver?.people?.replaced).toBe(2)
  }, 180_000)
})

describe.skipIf(!docker)('the manifest is checked before anything is removed', () => {
  it('ignores entries that do not match this run, and reports them', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const m = Manifest.start(w.stateDir, 'old')
    const bystander = `bystander_${w.names.temp}`
    await (mongo as TestMongo).client.db(bystander).collection('x').insertOne({ a: 1 })
    const outside = join(w.dir, '..', `payload-scrub-outside-${w.names.temp}`)
    mkdirSync(outside)
    const plainDir = join(w.dir, 'not-a-scratch-folder')
    mkdirSync(plainDir)
    // A live collection named as a stage collection, a database that is not this run's temp database, the target
    // database itself, and folders that are not this tool's scratch folders.
    m.add({ kind: 'stage-collection', db: w.names.target, name: 'unrelated' })
    m.add({ kind: 'temp-database', db: bystander })
    m.add({ kind: 'temp-database', db: w.names.target })
    m.add({ kind: 'path', path: outside })
    m.add({ kind: 'path', path: plainDir })
    m.add({ kind: 'path', path: '/' })
    const lines: string[] = []
    const report = await runCopy(w.config, { log: (l) => lines.push(l) })
    expect(report.status).toBe('passed')
    expect(await target(w).collection('unrelated').countDocuments({})).toBe(1)
    expect((await (mongo as TestMongo).client.db(bystander).collection('x').countDocuments({}))).toBe(1)
    expect(existsSync(outside)).toBe(true)
    expect(existsSync(plainDir)).toBe(true)
    expect(lines.join('\n')).toContain('ignored 6 that did not match')
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
    await (mongo as TestMongo).client.db(bystander).dropDatabase()
    const { rmSync } = await import('node:fs')
    rmSync(outside, { recursive: true, force: true })
  }, 180_000)
})

describe.skipIf(!docker)('a stop signal', () => {
  it.each([
    ['SIGTERM', 143],
    ['SIGINT', 130],
  ] as const)('%s during the scrub removes the temp database and the scratch files and exits with %i', async (signal, code) => {
    if (!worlds) return
    const w = await make()
    const before = await dumpTarget(w)
    const child = startChild(script, paramsFile(w, { step: 'scrub' }))
    await child.waitFor('PAUSED')
    // The temp database holds the restored archive now, and the scratch folder holds the restore config.
    expect(await tempLeft(w)).toBeGreaterThan(3)
    const scratch = scratchLeft(w)
    expect(scratch).toHaveLength(1)
    expect(existsSync(join(w.dir, scratch[0] as string, 'restore.yml'))).toBe(true)

    child.process.kill(signal)
    const ended = await child.exited
    expect(ended.signal).toBeNull()
    expect(ended.code).toBe(code)

    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
    expect(await dumpTarget(w)).toBe(before)
    const written = JSON.parse(readFileSync(join(w.dir, 'report', 'report.json'), 'utf8')) as { status: string; reason: string }
    expect(written.status).toBe('failed')
    expect(written.reason).toContain(signal)
  }, 180_000)
})

describe.skipIf(!docker)('files with scrubbed data in them', () => {
  it('writes the scrubbed archive and the tool config files readable by this user only', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ isMaintenanceOn: () => false })
    const modes: Record<string, number> = {}
    await runCopy(w.config, {
      ...quiet,
      onStep: (step) => {
        if (step !== 'restore the stage copy') return
        const dir = join(w.dir, scratchLeft(w)[0] as string)
        for (const f of ['scrubbed.archive', 'restore.yml', 'dump.yml']) modes[f] = statSync(join(dir, f)).mode & 0o777
      },
    })
    expect(modes).toEqual({ 'scrubbed.archive': 0o600, 'restore.yml': 0o600, 'dump.yml': 0o600 })
  }, 120_000)

  it('writes a dump to a file only this user can read, even when the file was there before', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const file = join(w.dir, 'plain.archive')
    writeFileSync(file, 'old', { mode: 0o644 })
    await (mongo as TestMongo).client.db(w.names.temp).collection('x').insertOne({ a: 1 })
    await dumpDatabase({ scratchDir: w.dir, uri: (mongo as TestMongo).uri, db: w.names.temp, archive: file })
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(statSync(file).size).toBeGreaterThan(3)
  }, 60_000)
})

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe.skipIf(!docker)('a stop signal during the swap', () => {
  // The child waits inside the swap, gets the signal, and is let go afterwards. The swap has to finish or roll back by
  // itself, and the exit comes after that.
  it.each([
    ['audit:old:before', 'SIGTERM', 143, 'before the first rename'],
    ['audit:new:before', 'SIGTERM', 143, 'between the two renames of one collection'],
    ['audit:new:before', 'SIGINT', 130, 'between the two renames of one collection'],
    ['scrub_sentinel:new:after', 'SIGTERM', 143, 'after the very last rename'],
  ] as const)('at %s, %s waits for the swap, rolls back and exits with %i (%s)', async (point, signal, code, _where) => {
    if (!worlds) return
    const w = await make({ extraTarget: LIVE_AUDIT })
    const before = await dumpTarget(w)
    const child = startChild(script, paramsFile(w, { swap: point }))
    await child.waitFor('PAUSED')
    child.process.kill(signal)

    // The run must still be there, with the stage collections and the journal as the swap left them.
    let ended = false
    void child.exited.then(() => (ended = true))
    await sleep(700)
    expect(ended).toBe(false)
    expect(existsSync(Manifest.file(w.stateDir))).toBe(true)
    expect(Journal.read(w.stateDir)?.data.phase).toBe('swapping')
    if (point === 'audit:old:before') expect(await names(w)).toContain('_scrub_stage_audit')
    if (point === 'audit:new:before') expect(await names(w)).not.toContain('audit')

    writeFileSync(join(w.dir, 'resume'), '')
    const done = await child.exited
    expect(done.signal).toBeNull()
    expect(done.code).toBe(code)

    expect(await dumpTarget(w)).toBe(before)
    expect((await names(w)).some((n) => n.startsWith('_scrub_'))).toBe(false)
    expect(Journal.read(w.stateDir)?.data.phase).toBe('rolled-back')
    expect(Journal.read(w.stateDir)?.unfinished).toBe(false)
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
    expect(await tempLeft(w)).toBe(0)
    expect(scratchLeft(w)).toEqual([])
    const written = JSON.parse(readFileSync(join(w.dir, 'report', 'report.json'), 'utf8')) as { status: string; reason: string }
    expect(written.status).toBe('failed')
    expect(written.reason).toContain(signal)
  }, 240_000)
})

describe.skipIf(!docker)('a kill during the stage restore', () => {
  // A stand-in for mongorestore: it does the real restore, and when the target is the stage prefix it then waits, so the
  // test can kill the run while the tool is still going.
  function fakeTools(w: World): { env: NodeJS.ProcessEnv; marker: string; pidFile: string } {
    const bin = join(w.dir, 'fakebin')
    mkdirSync(bin)
    const marker = join(w.dir, 'in-restore')
    const pidFile = join(w.dir, 'sleep.pid')
    const file = join(bin, 'mongorestore')
    writeFileSync(
      file,
      [
        '#!/bin/sh',
        'real=$(PATH="$REAL_PATH" command -v mongorestore)',
        '"$real" "$@" || exit $?',
        'case "$*" in',
        '  *_scrub_stage_*) sleep 300 & echo $! > "$FAKE_DIR/sleep.pid"; touch "$FAKE_DIR/in-restore"; wait ;;',
        'esac',
        '',
      ].join('\n'),
    )
    chmodSync(file, 0o755)
    return { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REAL_PATH: process.env.PATH, FAKE_DIR: w.dir }, marker, pidFile }
  }

  it.each([
    ['the manifest is still there', false],
    ['the manifest is gone', true],
  ] as const)('stops the tool with the run, and the next run clears the stage collections it can prove are its own (%s)', async (_name, dropManifest) => {
    if (!worlds) return
    const w = await make({ extraTarget: LIVE_AUDIT })
    const before = await dumpTarget(w)
    const fake = fakeTools(w)
    const child = startChild(script, paramsFile(w, {}), fake.env)
    let sleeper = 0
    try {
      for (let i = 0; i < 1200 && !existsSync(fake.marker); i++) await sleep(100)
      expect(existsSync(fake.marker)).toBe(true)
      sleeper = Number(readFileSync(fake.pidFile, 'utf8').trim())
      expect(alive(sleeper)).toBe(true)
      expect((await names(w)).some((n) => n.startsWith('_scrub_stage_'))).toBe(true)

      child.process.kill('SIGKILL')
      await child.exited

      // The tool and everything it started go within a few seconds of the parent.
      for (let i = 0; i < 100 && alive(sleeper); i++) await sleep(100)
      expect(alive(sleeper)).toBe(false)
    } finally {
      child.process.kill('SIGKILL')
      if (sleeper > 0 && alive(sleeper)) process.kill(sleeper, 'SIGKILL')
    }
    expect(existsSync(StageLedger.file(w.stateDir))).toBe(true)
    if (dropManifest) {
      rmSync(Manifest.file(w.stateDir), { force: true })
      await tempDb(w).dropDatabase()
    }

    const lines: string[] = []
    const next = await runCopy(w.config, { log: (l) => lines.push(l) })
    expect(next.status).toBe('passed')
    expect((await names(w)).some((n) => n.startsWith('_scrub_'))).toBe(false)
    expect(existsSync(StageLedger.file(w.stateDir))).toBe(false)
    expect(existsSync(Manifest.file(w.stateDir))).toBe(false)
    if (dropManifest) expect(lines.join('\n')).toContain('named in the stage ledger')
    expect(before).not.toBe(await dumpTarget(w))
  }, 300_000)

  it('leaves a stage-prefixed collection the ledger does not name, and refuses', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    await target(w).collection('_scrub_stage_mystery').insertOne({ a: 1 })
    StageLedger.add(w.stateDir, w.names.target, ['_scrub_stage_people'])
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('refused')
    expect(report.reason).toContain('stage prefix')
    expect(await target(w).collection('_scrub_stage_mystery').countDocuments({})).toBe(1)
  }, 180_000)
})

describe.skipIf(!docker)('the manifest follows real paths', () => {
  it('leaves alone a link and a path that climbs out through a link, and still removes its own folder', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make()
    const root = (worlds as Worlds).rootDir
    // Outside the scratch folder (w.dir), inside the test's own root.
    const victim = join(root, `victim-${w.names.temp}`)
    mkdirSync(victim)
    writeFileSync(join(victim, 'keep.txt'), 'keep')
    const sibling = join(root, 'payload-scrub-climb')
    mkdirSync(sibling)
    writeFileSync(join(sibling, 'keep.txt'), 'keep')
    symlinkSync(victim, join(w.dir, 'link'))
    symlinkSync(victim, join(w.dir, 'payload-scrub-evil'))
    const own = join(w.dir, 'payload-scrub-oldrun')
    mkdirSync(own)
    writeFileSync(join(own, 'x.txt'), 'x')
    const m = Manifest.start(w.stateDir, 'old')
    m.add({ kind: 'path', path: join(w.dir, 'payload-scrub-evil') })
    m.add({ kind: 'path', path: `${w.dir}/link/../payload-scrub-climb` })
    m.add({ kind: 'path', path: own })
    const lines: string[] = []
    const report = await runCopy(w.config, { log: (l) => lines.push(l) })
    expect(report.status).toBe('passed')
    expect(readFileSync(join(victim, 'keep.txt'), 'utf8')).toBe('keep')
    expect(readFileSync(join(sibling, 'keep.txt'), 'utf8')).toBe('keep')
    expect(existsSync(own)).toBe(false)
    expect(lines.join('\n')).toContain('ignored 2 that did not match')
  }, 180_000)
})

describe.skipIf(!docker)('a swap journal with names that are not this run\'s', () => {
  it('is refused and the target is not touched', async (ctx) => {
    if (!worlds) return ctx.skip()
    const w = await make({ extraTarget: LIVE_AUDIT })
    const before = await dumpTarget(w)
    // A hand-edited journal that would rename live people to a stage name and live orders to people.
    const j = Journal.start(w.stateDir, w.names.target, [{ name: 'people', stage: 'parked_people', prev: 'orders', hadLive: true }])
    j.setState('people', 'moving')
    const report = await runCopy(w.config, quiet)
    expect(report.status).toBe('failed')
    expect(report.reason).toContain('does not match this run')
    expect(await dumpTarget(w)).toBe(before)
    expect(await names(w)).not.toContain('parked_people')
  }, 180_000)
})
