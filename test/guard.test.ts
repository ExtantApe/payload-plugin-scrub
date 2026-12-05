import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type CopyReport, type ScrubCopyConfig, CopyRefusedError, describeError } from '../src/index.js'
import { renderMarkdown, writeReport } from '../src/checks/report.js'
import { main } from '../src/cli.js'
import { checkArchive, checkTargetNames } from '../src/pipeline/guard.js'
import { isLoopbackHost, normalizeHost, uriHosts } from '../src/pipeline/hosts.js'
import { Journal, Manifest } from '../src/pipeline/state.js'

// No database here. These cover the refusals that come before anything is connected or created.

let root = ''
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'payload-scrub-test-'))
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

const names = (over: Partial<ScrubCopyConfig> = {}): Pick<ScrubCopyConfig, 'source' | 'target' | 'temp'> => ({
  source: { archive: '/a', db: 'prod', host: 'prod.example:27017', maxAgeHours: 24 },
  temp: { uri: 'mongodb://127.0.0.1:27018' },
  target: { uri: 'mongodb://user:secret@test.example:27017/', db: 'testdb', allowedDbs: ['testdb'], allowedHosts: ['test.example'] },
  ...over,
})

describe('hosts', () => {
  it('reads hosts out of a connection string and drops credentials and the default port', () => {
    expect(uriHosts('mongodb://user:p%40ss@Db1.example:27017,db2.example:27018/app?x=1')).toEqual(['db1.example', 'db2.example:27018'])
    expect(uriHosts('mongodb+srv://u:p@cluster.example/app')).toEqual(['cluster.example'])
    expect(uriHosts('not a uri')).toEqual([])
  })
  it('treats every loopback spelling as one host', () => {
    expect(normalizeHost('localhost:27018')).toBe('127.0.0.1:27018')
    expect(normalizeHost('127.0.0.5')).toBe('127.0.0.1')
    expect(isLoopbackHost(normalizeHost('localhost:1'))).toBe(true)
    expect(isLoopbackHost(normalizeHost('[::1]'))).toBe(true)
    expect(isLoopbackHost(normalizeHost('db.example'))).toBe(false)
  })
})

describe('check 2: the target and the temp host', () => {
  const refuses = (cfg: ReturnType<typeof names>, code: string) => {
    try {
      checkTargetNames(cfg)
    } catch (e) {
      expect(e).toBeInstanceOf(CopyRefusedError)
      expect((e as CopyRefusedError).code).toBe(code)
      // No message holds the credentials or a host from the connection string.
      expect((e as Error).message).not.toContain('secret')
      return
    }
    throw new Error('expected a refusal')
  }

  it('accepts an allowed target and a loopback temp host', () => {
    expect(() => checkTargetNames(names())).not.toThrow()
  })
  it('refuses a target database that is not on the allow-list', () => {
    const n = names()
    refuses({ ...n, target: { ...n.target, db: 'other' } }, 'target-not-allowed')
    refuses({ ...n, target: { ...n.target, allowedDbs: [] } }, 'target-not-allowed')
  })
  it('refuses a target host that is not on the allow-list, including one of several', () => {
    const n = names()
    refuses({ ...n, target: { ...n.target, uri: 'mongodb://wrong.example/' } }, 'target-not-allowed')
    refuses({ ...n, target: { ...n.target, uri: 'mongodb://test.example,wrong.example/' } }, 'target-not-allowed')
    refuses({ ...n, target: { ...n.target, uri: 'nonsense' } }, 'target-not-allowed')
  })
  it('refuses the source as the target, by name and host, and by name alone when the host is unknown', () => {
    const n = names()
    const same = { ...n.target, db: 'prod', allowedDbs: ['prod'], uri: 'mongodb://prod.example/', allowedHosts: ['prod.example'] }
    refuses({ ...n, target: same }, 'target-is-source')
    refuses({ ...n, source: { ...n.source, host: undefined }, target: same }, 'target-is-source')
    // The same name on a different host is a different database, and the sentinel still has to be on it.
    expect(() => checkTargetNames({ ...n, target: { ...same, uri: 'mongodb://test.example/', allowedHosts: ['test.example'] } })).not.toThrow()
  })
  it('refuses a temp host that is not on this machine, or that is the target or the source', () => {
    const n = names()
    refuses({ ...n, temp: { uri: 'mongodb://db.internal:27017' } }, 'temp-host')
    refuses({ ...n, temp: { uri: 'mongodb://127.0.0.1:27018,db.internal' } }, 'temp-host')
    refuses({ ...n, temp: { uri: 'mongodb://nonsense' } }, 'temp-host')
    refuses(
      { ...n, temp: { uri: 'mongodb://localhost:27018' }, target: { ...n.target, uri: 'mongodb://127.0.0.1:27018/', allowedHosts: ['127.0.0.1:27018'] } },
      'temp-host',
    )
    refuses({ ...n, source: { ...n.source, host: 'localhost:27018' } }, 'temp-host')
  })
})

describe('check 1: the archive', () => {
  const file = (name: string, bytes = 'data') => {
    const p = join(root, name)
    writeFileSync(p, bytes)
    return p
  }
  const source = (archive: string) => ({ archive, db: 'prod', maxAgeHours: 24 })

  it('accepts a fresh file and reports its age', () => {
    const facts = checkArchive(source(file('fresh.archive')))
    expect(facts.bytes).toBe(4)
    expect(facts.ageHours).toBeLessThan(1)
  })
  it('refuses a URL, a relative path, a missing file, a folder, an empty file and a future date', () => {
    expect(() => checkArchive(source('https://backups.example/prod.archive'))).toThrow(/not a URL/)
    expect(() => checkArchive(source('prod.archive'))).toThrow(/absolute/)
    expect(() => checkArchive(source(join(root, 'missing.archive')))).toThrow(/does not exist/)
    expect(() => checkArchive(source(root))).toThrow(/not a file/)
    expect(() => checkArchive(source(file('empty.archive', '')))).toThrow(/empty/)
    const future = file('future.archive')
    const t = new Date(Date.now() + 3 * 3_600_000)
    utimesSync(future, t, t)
    expect(() => checkArchive(source(future))).toThrow(/future/)
  })
  it('refuses an archive older than the limit, and a limit that is not a number', () => {
    const old = file('old.archive')
    const t = new Date(Date.now() - 30 * 3_600_000)
    utimesSync(old, t, t)
    expect(() => checkArchive(source(old))).toThrow(/30 hours old/)
    expect(() => checkArchive({ ...source(old), maxAgeHours: Number.NaN })).toThrow(/maxAgeHours/)
  })
})

describe('the manifest and the swap journal', () => {
  it('writes each entry to disk before the run goes on, and reads it back', () => {
    const dir = join(root, 'state1')
    const m = Manifest.start(dir, 'r1')
    expect(Manifest.readPrevious(dir)?.entries).toEqual([])
    m.add({ kind: 'temp-database', db: 'scrub_temp_x' })
    m.add({ kind: 'stage-collection', db: 'testdb', name: '_scrub_stage_people' })
    expect(Manifest.readPrevious(dir)?.entries).toHaveLength(2)
    Manifest.remove(dir)
    expect(Manifest.readPrevious(dir)).toBeUndefined()
  })
  it('keeps one state per collection and says when a swap is unfinished', () => {
    const dir = join(root, 'state2')
    const j = Journal.start(dir, 'testdb', [{ name: 'people', stage: '_s_people', prev: '_p_people', hadLive: true }])
    expect(j.unfinished).toBe(false)
    j.setState('people', 'old-moved')
    expect(Journal.read(dir)?.unfinished).toBe(true)
    j.setState('people', 'done')
    j.setPhase('swapped')
    const back = Journal.read(dir) as Journal
    expect(back.unfinished).toBe(false)
    expect(back.prevPending).toBe(true)
    back.setPhase('complete', true)
    expect(Journal.read(dir)?.prevPending).toBe(false)
  })
  it('refuses a file this version did not write', () => {
    const dir = join(root, 'state3')
    mkdirSync(dir)
    writeFileSync(Manifest.file(dir), '{"version":9}')
    writeFileSync(Journal.file(dir), '{"version":9}')
    expect(() => Manifest.readPrevious(dir)).toThrow()
    expect(() => Journal.read(dir)).toThrow()
  })
})

describe('errors and the report', () => {
  it('describes a driver or tool error by name and code only', () => {
    const e = Object.assign(new Error('E11000 duplicate key { email: "x@real.test" }'), { code: 11000, codeName: 'DuplicateKey' })
    expect(describeError(e)).toBe('Error code 11000 DuplicateKey')
    expect(describeError('anything')).toBe('an unknown error')
  })
  it('writes report.json and report.md, and the text names no value', () => {
    const report: CopyReport = {
      status: 'refused',
      startedAt: '2026-12-05T00:00:00.000Z',
      finishedAt: '2026-12-05T00:01:00.000Z',
      stoppedAt: 'check 5',
      reason: '1 checks failed (5)',
      targetTouched: false,
      checks: [{ id: 5, name: 'Leak sweep', passed: false, counts: { hits: 2 }, problems: ['people: 2 values match an original personal value'] }],
      stageChecks: [],
      realEmailsKept: 1,
    }
    const dir = join(root, 'report')
    const paths = writeReport(dir, report)
    expect(JSON.parse(readFileSync(paths.json, 'utf8')).status).toBe('refused')
    const md = readFileSync(paths.md, 'utf8')
    expect(md).toContain('The target database was not changed.')
    expect(md).toContain('FAILED')
    expect(renderMarkdown(report)).toContain('Stop outgoing mail')
  })
})

describe('the command line', () => {
  const run = async (argv: string[]) => {
    const out: string[] = []
    const err: string[] = []
    const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l) })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  it('prints usage for --help and exits 0', async () => {
    const r = await run(['--help'])
    expect(r.code).toBe(0)
    expect(r.out).toContain('payload-scrub copy --config')
  })
  it('exits 2 for a missing command, a missing config or an unknown option', async () => {
    expect((await run([])).code).toBe(2)
    expect((await run(['copy'])).code).toBe(2)
    expect((await run(['copy', '--config'])).code).toBe(2)
    expect((await run(['copy', '--config', 'x.mjs', '--force'])).code).toBe(2)
    expect((await run(['sync', '--config', 'x.mjs'])).code).toBe(2)
  })
  it('exits 1 when the config cannot be loaded', async () => {
    const r = await run(['copy', '--config', join(root, 'no-such-config.mjs')])
    expect(r.code).toBe(1)
    expect(r.err).toContain('could not be loaded')
  })
  it('loads a config with a dynamic import and exits 1 when a check refuses, before anything is connected', async () => {
    const config = join(root, 'refuse.config.mjs')
    writeFileSync(
      config,
      `export default {
        payloadConfig: { collections: [] },
        source: { archive: ${JSON.stringify(join(root, 'absent.archive'))}, db: 'prod', maxAgeHours: 24 },
        temp: { uri: 'mongodb://127.0.0.1:1' },
        target: { uri: 'mongodb://test.example/', db: 'testdb', allowedDbs: ['testdb'], allowedHosts: ['test.example'] },
        sentinel: { collection: 's', id: 'x' },
        isMaintenanceOn: () => true,
        stateDir: ${JSON.stringify(join(root, 'state-cli'))},
      }\n`,
    )
    const r = await run(['copy', `--config=${config}`])
    expect(r.code).toBe(1)
    expect(r.out).toContain('Result: refused')
    expect(r.out).toContain('does not exist')
  })
  it('accepts a config that is a function', async () => {
    const config = join(root, 'fn.config.mjs')
    writeFileSync(config, `export default async () => ({ isMaintenanceOn: 1 })\n`)
    const r = await run(['copy', '--config', config])
    expect(r.code).toBe(1)
    expect(r.out).toContain('isMaintenanceOn must be a function')
  })
})
