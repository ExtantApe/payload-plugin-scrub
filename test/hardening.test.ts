import { mkdirSync, mkdtempSync, writeFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Db } from 'mongodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type ScrubCopyConfig, CopyRefusedError } from '../src/index.js'
import { checkSpace } from '../src/checks/checks.js'
import { assertTempServerLoopback, checkTargetNames } from '../src/pipeline/guard.js'
import { helloHosts, uriReachesElsewhere } from '../src/pipeline/hosts.js'
import { Journal, Manifest } from '../src/pipeline/state.js'
import { assertJournalNames, dropPrevCollections, rollbackSwap } from '../src/pipeline/swap.js'

// No database here. These cover the free space check, the temp host check and the swap journal.

let root = ''
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'payload-scrub-test-'))
})
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('check 9: free space on the target', () => {
  const base = () => ({ scratchDir: root, needScratch: 100, needStage: 100, needPrev: 100 })

  it('passes on a finite number that is big enough', () => {
    expect(checkSpace({ ...base(), targetFree: 10 ** 12 }).passed).toBe(true)
    expect(checkSpace({ ...base(), targetFree: 200 }).passed).toBe(true)
  })

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a negative number', -5],
    ['a numeric string', '1000000000000'],
    ['text', 'plenty'],
    ['an object', { free: 10 ** 12 }],
    ['an array', [10 ** 12]],
    ['a boolean', true],
    ['a bigint', BigInt(10 ** 12)],
  ])('fails when the free space is %s', (_name, value) => {
    const result = checkSpace({ ...base(), targetFree: value })
    expect(result.passed).toBe(false)
    expect(result.counts.targetFreeMB).toBe(-1)
  })

  it('fails when a size it needs is not a number', () => {
    expect(checkSpace({ ...base(), needStage: Number.NaN, targetFree: 10 ** 12 }).passed).toBe(false)
    expect(checkSpace({ ...base(), needPrev: Number.POSITIVE_INFINITY, targetFree: 10 ** 12 }).passed).toBe(false)
  })
})

describe('check 2: the temp connection string stays on this machine', () => {
  const names = (tempUri: string): Pick<ScrubCopyConfig, 'source' | 'target' | 'temp'> => ({
    source: { archive: '/a', db: 'prod', host: 'prod.example:27017', maxAgeHours: 24 },
    temp: { uri: tempUri },
    target: { uri: 'mongodb://test.example:27017/', db: 'testdb', allowedDbs: ['testdb'], allowedHosts: ['test.example'] },
  })
  const refuses = (uri: string) => {
    try {
      checkTargetNames(names(uri))
    } catch (e) {
      expect(e).toBeInstanceOf(CopyRefusedError)
      expect((e as CopyRefusedError).code).toBe('temp-host')
      return
    }
    throw new Error(`expected a refusal for ${uri}`)
  }

  it('refuses mongodb+srv, even for localhost', () => {
    refuses('mongodb+srv://localhost/')
    refuses('mongodb+srv://127.0.0.1')
  })
  it('refuses a proxy, in any letter case', () => {
    refuses('mongodb://127.0.0.1:27018/?proxyHost=127.0.0.1&proxyPort=1080')
    refuses('mongodb://127.0.0.1:27018/?PROXYHOST=proxy.example')
    refuses('mongodb://127.0.0.1:27018/?directConnection=true&proxyUsername=a&proxyPassword=b')
  })
  it('refuses option names and values written with percent codes, which the driver decodes', () => {
    refuses('mongodb://127.0.0.1:27018/?%70roxyHost=127.0.0.9')
    refuses('mongodb://127.0.0.1:27018/?directConnection=true&replica%53et=rs0')
    refuses('mongodb://127.0.0.1:27018/?load%42alanced=true')
    refuses('mongodb://127.0.0.1:27018/?loadBalanced=%74rue')
    refuses('mongodb://127.0.0.1:27018/?%50ROXY%48OST=proxy.example')
    expect(uriReachesElsewhere('mongodb://127.0.0.1:27018/?%70roxyHost=x')).toBe('it names a proxy')
  })
  it('accepts a plain loopback string with a percent-coded option that reaches nowhere, and keeps a bad code as written', () => {
    expect(() => checkTargetNames(names('mongodb://127.0.0.1:27018/?app%4eame=x'))).not.toThrow()
    expect(() => checkTargetNames(names('mongodb://127.0.0.1:27018/?appName=%E0%A4%A'))).not.toThrow()
  })
  it('refuses a replica set name', () => {
    refuses('mongodb://127.0.0.1:27018/?replicaSet=rs0')
    refuses('mongodb://127.0.0.1:27018/?directConnection=true&REPLICASET=rs0')
  })
  it('refuses several hosts that the driver would discover from, and a load balancer', () => {
    refuses('mongodb://127.0.0.1:27018,127.0.0.1:27019/')
    refuses('mongodb://127.0.0.1:27018,localhost:27019/?directConnection=false')
    refuses('mongodb://127.0.0.1:27018/?loadBalanced=true')
  })
  it('accepts one loopback host, with or without directConnection', () => {
    expect(() => checkTargetNames(names('mongodb://127.0.0.1:27018/'))).not.toThrow()
    expect(() => checkTargetNames(names('mongodb://localhost:27018/?directConnection=true'))).not.toThrow()
    expect(uriReachesElsewhere('mongodb://127.0.0.1:27018/?authSource=admin')).toBeUndefined()
  })
  it('does not put the connection string in the message', () => {
    try {
      checkTargetNames(names('mongodb+srv://user:secret@cluster.example/?replicaSet=x'))
    } catch (e) {
      expect((e as Error).message).not.toContain('secret')
      expect((e as Error).message).not.toContain('cluster.example')
    }
  })
})

describe('check 2: the members the temp server reports', () => {
  const refuses = (hello: Record<string, unknown>) => {
    try {
      assertTempServerLoopback(hello)
    } catch (e) {
      expect(e).toBeInstanceOf(CopyRefusedError)
      expect((e as CopyRefusedError).code).toBe('temp-host')
      expect((e as Error).message).not.toContain('example')
      return
    }
    throw new Error('expected a refusal')
  }

  it('accepts a server whose members are all on this machine', () => {
    expect(() => assertTempServerLoopback({ ok: 1 })).not.toThrow()
    expect(() =>
      assertTempServerLoopback({ hosts: ['127.0.0.1:27017', 'localhost:27018'], primary: '127.0.0.1:27017', me: 'localhost:27018' }),
    ).not.toThrow()
  })
  it('refuses a member that is somewhere else, in hosts, passives, arbiters, primary or me', () => {
    refuses({ hosts: ['127.0.0.1:27017', 'db2.example:27017'] })
    refuses({ passives: ['db2.example:27017'] })
    refuses({ arbiters: ['10.0.0.9:27017'] })
    refuses({ primary: 'db2.example:27017' })
    refuses({ me: 'db2.example:27017' })
    refuses({ me: '127.0.0.1:27017', primary: '10.1.2.3:27017' })
  })
  it('reads the members in the order the server gives them', () => {
    expect(helloHosts({ hosts: ['A.example:27018'], me: 'localhost:27017' })).toEqual(['a.example:27018', '127.0.0.1'])
  })
})

describe('the swap journal', () => {
  it('reads as unfinished as soon as the intent for a collection is written', () => {
    const journal = Journal.start(root, 'db', [{ name: 'a', stage: 's_a', prev: 'p_a', hadLive: true }])
    expect(journal.unfinished).toBe(false)
    journal.setState('a', 'moving')
    expect(Journal.read(root)?.unfinished).toBe(true)
    expect(Journal.read(root)?.data.collections[0]?.state).toBe('moving')
  })
  it('keeps the journal file private to this user', () => {
    expect(statSync(Journal.file(root)).mode & 0o777).toBe(0o600)
  })
})

describe('the swap journal is held to this run\'s names', () => {
  const prefixes = { stage: '_scrub_stage_', prev: '_scrub_prev_' }
  // A database that fails the test if anything calls it.
  const untouchable = (name: string) =>
    new Proxy({ databaseName: name }, {
      get(target, key) {
        if (key === 'databaseName') return target.databaseName
        throw new Error(`the database was used (${String(key)})`)
      },
    }) as unknown as Db
  const journalWith = (db: string, entry: { name: string; stage: string; prev: string }) => {
    const dir = join(root, `j-${Math.random().toString(36).slice(2)}`)
    mkdirSync(dir)
    const journal = Journal.start(dir, db, [{ ...entry, hadLive: true }])
    journal.setState(entry.name, 'moving')
    return journal
  }

  it('accepts names that follow the prefixes', () => {
    const journal = journalWith('t', { name: 'people', stage: '_scrub_stage_people', prev: '_scrub_prev_people' })
    expect(() => assertJournalNames(untouchable('t'), journal, prefixes)).not.toThrow()
  })

  it.each([
    ['a stage name that is a live collection', { name: 'people', stage: 'orders', prev: '_scrub_prev_people' }, 't'],
    ['a prev name that is a live collection', { name: 'people', stage: '_scrub_stage_people', prev: 'orders' }, 't'],
    ['a stage name for another collection', { name: 'people', stage: '_scrub_stage_orders', prev: '_scrub_prev_people' }, 't'],
    ['a live name with the stage prefix', { name: '_scrub_stage_x', stage: '_scrub_stage__scrub_stage_x', prev: '_scrub_prev__scrub_stage_x' }, 't'],
    ['a system collection', { name: 'system.js', stage: '_scrub_stage_system.js', prev: '_scrub_prev_system.js' }, 't'],
    ['another database', { name: 'people', stage: '_scrub_stage_people', prev: '_scrub_prev_people' }, 'other'],
  ])('refuses %s, rolls nothing back and drops nothing', async (_why, entry, db) => {
    const journal = journalWith(db, entry)
    const target = untouchable('t')
    expect(() => assertJournalNames(target, journal, prefixes)).toThrow(/does not match this run/)
    await expect(rollbackSwap(target, journal, prefixes)).rejects.toThrow(/does not match this run/)
    await expect(dropPrevCollections(target, journal, prefixes)).rejects.toThrow(/does not match this run/)
  })
})

describe('an empty entry in the state files', () => {
  const dirWith = (file: string, body: unknown) => {
    const dir = join(root, `e-${Math.random().toString(36).slice(2)}`)
    mkdirSync(dir)
    writeFileSync(join(dir, file), JSON.stringify(body))
    return dir
  }
  const entry = { name: 'a', stage: 's_a', prev: 'p_a', hadLive: true, state: 'untouched' }
  const journal = (collections: unknown[]) => ({ version: 1, db: 'db', phase: 'swapping', prevDropped: false, collections })

  it('names the position of a null journal entry', () => {
    expect(() => Journal.read(dirWith('journal.json', journal([entry, null])))).toThrow('the journal has an empty entry at position 1')
  })

  it('names the position of a journal entry that is not an object', () => {
    expect(() => Journal.read(dirWith('journal.json', journal([7])))).toThrow('the journal has an entry that is not an object at position 0')
  })

  it('names the position of a null manifest entry', () => {
    const dir = dirWith('manifest.json', { version: 1, runId: 'r', startedAt: 'now', entries: [null] })
    expect(() => Manifest.readPrevious(dir)).toThrow('the manifest has an empty entry at position 0')
  })

  it('still reads a journal and a manifest whose entries are objects', () => {
    expect(Journal.read(dirWith('journal.json', journal([entry])))?.data.collections).toHaveLength(1)
    expect(Manifest.readPrevious(dirWith('manifest.json', { version: 1, runId: 'r', startedAt: 'now', entries: [] }))?.entries).toEqual([])
  })
})
