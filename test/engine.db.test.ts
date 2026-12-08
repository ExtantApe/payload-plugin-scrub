import { Binary, ObjectId, type Db } from 'mongodb'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type ScrubConfigInput,
  type ScrubDatabaseOptions,
  ScrubConfigError,
  ScrubCoverageError,
  ScrubEngineError,
  fakeEmail,
  fakePersonName,
  newRunKey,
  scrubDatabase,
  scrubTag,
} from '../src/index.js'
import { MADE_UP_CITIES, REAL_CITIES } from '../src/fakers/words.js'
import { SUBJECT, makeConfig } from './helpers/fixtures.js'
import { type TestMongo, dockerAvailable, startMongo } from './helpers/mongo.js'

// These tests need Docker, for a throwaway MongoDB 7. Without it they are skipped with a message.
const docker = dockerAvailable()
if (!docker) console.warn('engine.db.test.ts: Docker is not available, so the database tests are skipped.')

const key = newRunKey()
let mongo: TestMongo | undefined
const made: string[] = []

beforeAll(async () => {
  if (docker) mongo = await startMongo()
}, 240_000)

afterEach(async () => {
  // Only the databases these tests made.
  while (made.length > 0 && mongo) await mongo.client.db(made.pop() as string).dropDatabase()
})

afterAll(async () => {
  await mongo?.stop()
})

function freshDb(): Db {
  const name = `t_${Math.random().toString(36).slice(2, 10)}`
  made.push(name)
  return (mongo as TestMongo).client.db(name)
}

const id = () => new ObjectId()
const ids = { ok: id(), noAudit: id(), inelig: id(), revoked: id(), plain: id() }

function config(): ScrubConfigInput {
  const base = makeConfig()
  return {
    ...base,
    collections: [
      ...base.collections,
      {
        slug: 'audit',
        fields: [
          { name: 'person', type: 'relationship', relationTo: 'people' },
          { name: 'flagged', type: 'checkbox' },
          { name: 'by', type: 'text', custom: scrubTag('person-name') },
          { name: 'at', type: 'date', custom: scrubTag('label') },
        ],
      },
    ],
  }
}

const SUBJECTS = { ...SUBJECT, audit: ['person'] }

function person(_id: ObjectId, who: string, over: Record<string, unknown> = {}) {
  return {
    _id,
    name: `${who} Name`,
    email: `${who.toLowerCase()}@real.test`,
    phone: '+1 202 555 0123',
    postal: 'SW1A 1AA',
    bio: `${who} bio`,
    birthYear: 1985,
    isMinor: false,
    apiToken: `${who} token`,
    hash: `${who} hash`,
    salt: `${who} salt`,
    home: [-0.1276, 51.5072],
    dob: new Date('1985-06-17T00:00:00.000Z'),
    handle: `${who}-handle`,
    keepReal: false,
    legacyField: `${who} legacy`,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  }
}

async function seed(db: Db): Promise<void> {
  await db.collection('people').insertMany([
    person(ids.ok, 'KEPT-ok', { keepReal: true }),
    person(ids.noAudit, 'LEAK-noaudit', { keepReal: true }),
    person(ids.inelig, 'LEAK-inelig', { keepReal: true, birthYear: 2015 }),
    person(ids.revoked, 'LEAK-revoked', { keepReal: true }),
    person(ids.plain, 'LEAK-plain'),
  ])
  await db.collection('audit').insertMany([
    { person: ids.ok, flagged: true, by: 'KEPT-admin', at: new Date('2026-02-01') },
    { person: ids.inelig, flagged: true, by: 'LEAK-admin', at: new Date('2026-02-01') },
    { person: ids.revoked, flagged: true, by: 'LEAK-admin', at: new Date('2026-02-01') },
    { person: ids.revoked, flagged: false, by: 'LEAK-admin', at: new Date('2026-03-01') },
  ])
  const o = (customer: ObjectId, who: string) => ({
    customer,
    lines: [{ id: 'l', sku: 'A-1', note: `${who} note`, qty: 2, junk: `${who} junk` }],
    total: 10,
    summary: { root: { type: 'root', children: [{ type: 'text', text: `${who} summary` }] } },
  })
  await db.collection('orders').insertMany([
    { _id: id(), ...o(ids.ok, 'KEPT-o1') },
    { _id: id(), ...o(ids.inelig, 'LEAK-o2') },
    { _id: id(), ...o(ids.plain, 'LEAK-o3') },
    { _id: id(), customer: null, lines: [], total: 1, summary: { root: { type: 'root', children: [{ type: 'text', text: 'LEAK-o4 names KEPT-ok in text only' }] } } },
  ])
  await db.collection('notes').insertMany([
    { _id: id(), author: ids.ok, reviewers: [], body: 'KEPT-n1 body' },
    { _id: id(), author: ids.ok, reviewers: [ids.ok, ids.plain], body: 'LEAK-n2 mixed body' },
    { _id: id(), author: ids.plain, reviewers: [], body: 'LEAK-n3 body' },
    { _id: id(), author: ids.noAudit, reviewers: [ids.ok], body: 'LEAK-n4 body' },
    { _id: id(), body: 'LEAK-n5 names KEPT-ok but links nobody' },
    { _id: id(), author: ids.ok, reviewers: [ids.ok, { relationTo: 'people', value: ids.ok }], body: 'KEPT-n6 body' },
  ])
  await db.collection('media').insertOne({ _id: id(), filename: 'LEAK-passport.png', url: '/m/LEAK-passport.png', alt: 'LEAK-alt' })
  await db.collection('pages').insertOne({
    _id: id(),
    title: { en: 'Home' },
    content: [{ blockType: 'quote', text: 'LEAK-quote' }, { blockType: 'retired', text: 'LEAK-retired' }],
    seo: { description: 'public', oldKey: 'LEAK-old' },
  })
  await db.collection('globals').insertMany([
    { _id: id(), globalType: 'settings', siteName: 'Site', contactEmail: 'LEAK-ops@real.test', oldKey: 'LEAK-x' },
    { _id: id(), globalType: 'retired', secretValue: 'LEAK-retired-global' },
  ])
  await db.collection('_people_versions').insertOne({ _id: id(), parent: ids.ok, latest: true, version: person(ids.ok, 'KEPT-ok', { keepReal: true }) })
  await db.collection('_orders_versions').insertOne({
    _id: id(),
    parent: id(),
    version: { customer: ids.ok, lines: [{ note: 'KEPT-version-note' }], total: 1 },
  })
  await db.collection('_settings_versions').insertOne({ _id: id(), version: { siteName: 'Site', contactEmail: 'LEAK-v@real.test' } })
  await db.collection('_gone_versions').insertOne({ _id: id(), version: { a: 'LEAK-gone' } })
  await db.collection('payload-preferences').insertOne({ _id: id(), key: 'LEAK-pref', value: { a: 'LEAK-pref-value' } })
  await db.collection('payload-locked-documents').insertOne({ _id: id(), document: 'LEAK-lock' })
  await db.collection('payload-jobs').insertOne({ _id: id(), input: { a: 'LEAK-job' } })
  await db.collection('payload-migrations').insertOne({ _id: id(), name: '20260101_init', batch: 1, junk: 'LEAK-mig' })
  await db.collection('hooks').insertOne({ _id: id(), url: 'https://hooks.real.test/LEAK' })
  await db.collection('mystery').insertOne({ _id: id(), note: 'LEAK-mystery' })
  await db.createCollection('people_view', { viewOn: 'people', pipeline: [] })
}

type Calls = Array<{ keys: string[]; collection: string; idCount: number; stillReal: boolean }>

function options(db: Db, calls: Calls = [], extra: Partial<ScrubDatabaseOptions> = {}): ScrubDatabaseOptions {
  return {
    db,
    config: config(),
    key,
    subject: SUBJECTS,
    dropCollections: ['hooks'],
    flag: {
      collection: 'people',
      isEligible: (doc) => typeof doc.birthYear === 'number' && doc.birthYear <= 2000,
      maxFlagged: 10,
      latestFlagChanges: async (args) => {
        // The host reads the audit trail in the temporary database, before any scrub.
        const row = await args.db.collection('people').findOne({ _id: ids.ok })
        const audit = await args.db.collection('audit').findOne({ by: 'KEPT-admin' })
        calls.push({ keys: Object.keys(args).sort(), collection: args.collection, idCount: args.ids.length, stillReal: row?.name === 'KEPT-ok Name' && audit?.by === 'KEPT-admin' })
        const rows = await args.db.collection('audit').find({}).sort({ at: 1 }).toArray()
        return new Map(rows.map((r) => [String(r.person), { at: r.at as Date, by: r.by, flagged: r.flagged as boolean }]))
      },
    },
    ...extra,
  }
}

const snapshot = async (db: Db) => {
  const out: Record<string, number> = {}
  for (const c of await db.listCollections().toArray()) out[c.name] = await db.collection(c.name).countDocuments({})
  return out
}
const dump = async (db: Db, name: string) => JSON.stringify(await db.collection(name).find({}).toArray())

describe.skipIf(!docker)('scrubbing a restored database in place', () => {
  it('keeps flagged records real only when every rule holds, and scrubs everything else', async () => {
    const db = freshDb()
    await seed(db)
    const calls: Calls = []
    const report = await scrubDatabase(options(db, calls))

    // The flag read happens once, first, and gets only the handle, the collection and the ids.
    expect(calls).toEqual([{ keys: ['collection', 'db', 'ids'], collection: 'people', idCount: 4, stillReal: true }])

    const people = await db.collection('people').find({}).toArray()
    expect(people).toHaveLength(5)
    const byId = (i: ObjectId) => people.find((p) => p._id.equals(i))!
    const ok = byId(ids.ok)
    expect(ok).toMatchObject({ name: 'KEPT-ok Name', email: 'kept-ok@real.test', bio: 'KEPT-ok bio', keepReal: true, handle: 'KEPT-ok-handle' })
    for (const secret of ['hash', 'salt', 'apiToken', 'legacyField']) expect(ok).not.toHaveProperty(secret)
    for (const [who, i] of [['noaudit', ids.noAudit], ['inelig', ids.inelig], ['revoked', ids.revoked], ['plain', ids.plain]] as const) {
      const p = byId(i)
      expect(p.name).toBe(fakePersonName(key, `LEAK-${who} Name`))
      expect(p.email).toBe(fakeEmail(key, `leak-${who}@real.test`))
      expect(p.keepReal).toBe(false)
      expect(p.bio).toBe('Scrubbed text.')
      for (const secret of ['hash', 'salt', 'apiToken', 'legacyField']) expect(p).not.toHaveProperty(secret)
      expect(p.birthYear).toBe(i.equals(ids.inelig) ? 2015 : 1985)
    }

    expect(report.flagged).toEqual({
      total: 4,
      copiedReal: 1,
      forcedToScrub: { 'no-audit-entry': 1, 'latest-change-not-flagged': 1, 'not-eligible': 1 },
      unflagged: 1,
    })
    expect(report.collections.people).toMatchObject({ kind: 'collection', action: 'scrubbed', read: 5, written: 5, recordsReal: 1, recordsScrubbed: 4, realEmailsKept: 1 })
    expect(report.collections.people?.unknownKeysDropped).toBe(5)
    expect(report.collections.people?.fieldsScrubbed.secret).toBe(15)
  })

  it('keeps a record real only when it links someone and every linked person is kept, and treats the rest as scrubbed or mixed', async () => {
    const db = freshDb()
    await seed(db)
    const report = await scrubDatabase(options(db))

    const orders = await db.collection('orders').find({}).toArray()
    const realOrder = orders.find((o) => o.customer?.equals?.(ids.ok))!
    expect(realOrder.lines[0]).toEqual({ id: 'l', sku: 'A-1', note: 'KEPT-o1 note', qty: 2 })
    expect(JSON.stringify(realOrder.summary)).toContain('KEPT-o1 summary')
    // An unknown key is dropped even on a record kept real.
    expect(report.collections.orders).toMatchObject({ recordsReal: 1, recordsScrubbed: 3, recordsMixed: 0 })
    for (const o of orders.filter((x) => x !== realOrder)) expect(JSON.stringify(o)).not.toContain('LEAK')
    // The order with no link names a kept person in text only, and is scrubbed.
    expect(JSON.stringify(orders.find((o) => o.customer === null))).not.toContain('KEPT-ok')
    expect(orders.find((o) => o.customer === null)?.lines).toEqual([])

    const notes = await db.collection('notes').find({}).toArray()
    expect(notes.filter((n) => n.body === 'Scrubbed text.')).toHaveLength(4)
    expect(notes.filter((n) => typeof n.body === 'string' && n.body.startsWith('KEPT-'))).toHaveLength(2)
    expect(report.collections.notes).toMatchObject({ recordsReal: 2, recordsMixed: 2, recordsScrubbed: 2 })
    // Links and ids stay in a mixed record: one kept author with a reviewer who is not kept, and the reverse.
    const mixed = notes.filter((n) => n.author?.equals?.(ids.ok) && n.reviewers.length === 2 && n.body === 'Scrubbed text.')
    expect(mixed).toHaveLength(1)
    expect(mixed[0]!.reviewers[1].equals(ids.plain)).toBe(true)
    expect(notes.some((n) => n.author?.equals?.(ids.noAudit) && n.reviewers[0].equals(ids.ok))).toBe(true)
  })

  describe('staff links', () => {
    const staffConfig = (): ScrubConfigInput => {
      const base = config()
      return {
        ...base,
        collections: [
          ...base.collections,
          {
            slug: 'tickets',
            fields: [
              { name: 'requester', type: 'relationship', relationTo: 'people' },
              { name: 'reviewedBy', type: 'relationship', relationTo: 'people' },
              { name: 'body', type: 'textarea' },
            ],
          },
        ],
      }
    }
    const tickets = (): Array<Record<string, unknown>> => [
      { _id: id(), requester: ids.ok, reviewedBy: ids.plain, body: 'KEPT-t1 flagged requester, unflagged reviewer' },
      { _id: id(), requester: ids.plain, reviewedBy: ids.ok, body: 'LEAK-t2 unflagged requester, flagged reviewer' },
      { _id: id(), reviewedBy: ids.ok, body: 'LEAK-t3 only a flagged reviewer' },
      { _id: id(), requester: ids.ok, reviewedBy: ids.ok, body: 'KEPT-t4 both flagged' },
      { _id: id(), requester: ids.plain, reviewedBy: ids.plain, body: 'LEAK-t5 nobody flagged' },
    ]
    const bodies = async (db: Db) => (await db.collection('tickets').find({}).toArray()).map((t) => String(t.body))
    const staffOptions = (db: Db, extra: Partial<ScrubDatabaseOptions>) =>
      options(db, [], { config: staffConfig(), ...extra })

    it('ignores a staff link when deciding subjects, so a flagged reviewer keeps nothing of other people', async () => {
      const db = freshDb()
      await seed(db)
      await db.collection('tickets').insertMany(tickets())
      const report = await scrubDatabase(
        staffOptions(db, { subject: { ...SUBJECTS, tickets: ['requester'] }, staff: { tickets: ['reviewedBy'] } }),
      )
      const out = await bodies(db)
      // Kept real: the two with a flagged requester. The unflagged reviewer on t1 makes no difference.
      expect(out.filter((b) => b.startsWith('KEPT-')).sort()).toEqual([
        'KEPT-t1 flagged requester, unflagged reviewer',
        'KEPT-t4 both flagged',
      ])
      // The flagged reviewer keeps neither t2 (other person's record) nor t3 (no subject at all).
      expect(out.filter((b) => b === 'Scrubbed text.')).toHaveLength(3)
      expect(out.join('')).not.toContain('LEAK')
      expect(report.collections.tickets).toMatchObject({ recordsReal: 2, recordsMixed: 0, recordsScrubbed: 3 })
      // The links stay, so the scrubbed copy still shows who reviewed what.
      const t3 = (await db.collection('tickets').find({ requester: { $exists: false } }).toArray())[0]!
      expect(t3.reviewedBy.equals(ids.ok)).toBe(true)
    })

    it('scrubs a record that has staff links and no subject', async () => {
      const db = freshDb()
      await seed(db)
      await db.collection('tickets').insertOne({ _id: id(), reviewedBy: ids.ok, body: 'LEAK-only staff' })
      await scrubDatabase(staffOptions(db, { subject: { ...SUBJECTS, tickets: ['requester'] }, staff: { tickets: ['reviewedBy'] } }))
      expect(await bodies(db)).toEqual(['Scrubbed text.'])
    })

    it('counts the link as a subject when it is not marked staff, as before', async () => {
      const db = freshDb()
      await seed(db)
      await db.collection('tickets').insertMany(tickets())
      const report = await scrubDatabase(staffOptions(db, { subject: { ...SUBJECTS, tickets: ['requester', 'reviewedBy'] } }))
      const out = await bodies(db)
      // The old result: t3 is kept real through its reviewer alone, and t1 and t2 are mixed.
      expect(out.filter((b) => b.startsWith('KEPT-') || b.startsWith('LEAK-t3'))).toEqual(['LEAK-t3 only a flagged reviewer', 'KEPT-t4 both flagged'])
      expect(report.collections.tickets).toMatchObject({ recordsReal: 2, recordsMixed: 2, recordsScrubbed: 1 })
    })

    it('stops before touching anything when a link is listed nowhere, or both ways', async () => {
      const db = freshDb()
      await seed(db)
      await db.collection('tickets').insertMany(tickets())
      const before = await snapshot(db)
      await expect(scrubDatabase(staffOptions(db, { subject: { ...SUBJECTS, tickets: ['requester'] } }))).rejects.toBeInstanceOf(ScrubCoverageError)
      await expect(
        scrubDatabase(staffOptions(db, { subject: { ...SUBJECTS, tickets: ['requester', 'reviewedBy'] }, staff: { tickets: ['reviewedBy'] } })),
      ).rejects.toBeInstanceOf(ScrubCoverageError)
      expect(await snapshot(db)).toEqual(before)
      expect(await dump(db, 'tickets')).toContain('LEAK-t2')
    })
  })

  it('scrubs version snapshots even of a kept record, and drops a version collection with no parent', async () => {
    const db = freshDb()
    await seed(db)
    const report = await scrubDatabase(options(db))
    for (const name of ['_people_versions', '_orders_versions', '_settings_versions']) {
      const text = await dump(db, name)
      expect(text).not.toMatch(/KEPT|LEAK/)
    }
    const v = (await db.collection('_people_versions').findOne({}))!
    expect(v.version.keepReal).toBe(false)
    expect(v.version).not.toHaveProperty('hash')
    expect(v.version.name).toBe(fakePersonName(key, 'KEPT-ok Name'))
    expect(v.parent.equals(ids.ok)).toBe(true)
    expect(await db.listCollections({ name: '_gone_versions' }).toArray()).toEqual([])
    expect(report.collections._gone_versions).toMatchObject({ action: 'dropped', reason: 'version-parent-missing', read: 1 })
    expect(report.collections._people_versions).toMatchObject({ kind: 'versions', recordsScrubbed: 1 })
  })

  it('applies rules to globals and Payload collections, and drops what has no rule', async () => {
    const db = freshDb()
    await seed(db)
    const report = await scrubDatabase(options(db))
    const globals = await db.collection('globals').find({}).toArray()
    expect(globals).toHaveLength(1)
    expect(globals[0]).toMatchObject({ globalType: 'settings', siteName: 'Site', contactEmail: fakeEmail(key, 'leak-ops@real.test') })
    expect(globals[0]).not.toHaveProperty('oldKey')
    expect(report.collections.globals).toMatchObject({ kind: 'globals', read: 2, written: 1, dropped: 1 })

    const gone = ['payload-preferences', 'payload-locked-documents', 'payload-jobs', 'hooks', 'mystery', 'people_view']
    const left = (await db.listCollections().toArray()).map((c) => c.name)
    for (const g of gone) expect(left).not.toContain(g)
    expect(report.collections['payload-preferences']).toMatchObject({ action: 'dropped', reason: 'payload-own', read: 1 })
    expect(report.collections.hooks).toMatchObject({ action: 'dropped', reason: 'listed-by-host' })
    expect(report.collections.mystery).toMatchObject({ action: 'dropped', reason: 'no-rule' })
    expect(report.collections.people_view).toMatchObject({ action: 'dropped', reason: 'view' })

    const mig = (await db.collection('payload-migrations').findOne({}))!
    expect(mig).toMatchObject({ name: '20260101_init', batch: 1 })
    expect(mig).not.toHaveProperty('junk')
  })

  it('drops the globals collection when the config has no global', async () => {
    const db = freshDb()
    await db.collection('globals').insertOne({ globalType: 'settings', a: 'LEAK-g' })
    const cfg = config()
    const report = await scrubDatabase({ ...options(db), config: { collections: cfg.collections } })
    expect(await db.listCollections({ name: 'globals' }).toArray()).toEqual([])
    expect(report.collections.globals).toMatchObject({ action: 'dropped', reason: 'no-global-has-a-rule' })
  })

  it('leaves no seeded marker in any scrubbed value, and keeps the real ones only on kept records', async () => {
    const db = freshDb()
    await seed(db)
    await scrubDatabase(options(db))
    for (const c of await db.listCollections().toArray()) {
      const text = await dump(db, c.name)
      expect(text, c.name).not.toContain('LEAK')
    }
    const kept = new Set<string>()
    for (const c of await db.listCollections().toArray()) if ((await dump(db, c.name)).includes('KEPT-')) kept.add(c.name)
    expect([...kept].sort()).toEqual(['audit', 'notes', 'orders', 'people'])
  })

  it('writes counts and paths only into the report', async () => {
    const db = freshDb()
    await seed(db)
    const report = await scrubDatabase(options(db))
    const text = JSON.stringify(report)
    expect(text).not.toMatch(/LEAK|KEPT|real\.test/)
    for (const i of Object.values(ids)) expect(text).not.toContain(i.toHexString())
    expect(report.overrides).toEqual([{ at: 'pages.seo.description', rule: 'keep', reason: 'a public summary' }])
    expect(report.collectionStatements).toEqual([{ slug: 'orders', kind: 'no-personal-data', reason: 'orders hold quantities and prices only' }])
  })

  it('keeps nobody real when no flag option is given, even for records with the flag on', async () => {
    const db = freshDb()
    await seed(db)
    const report = await scrubDatabase(options(db, [], { flag: undefined }))
    const ok = (await db.collection('people').findOne({ _id: ids.ok }))!
    expect(ok.name).toBe(fakePersonName(key, 'KEPT-ok Name'))
    expect(ok.email).toBe(fakeEmail(key, 'kept-ok@real.test'))
    for (const c of await db.listCollections().toArray()) expect(await dump(db, c.name), c.name).not.toMatch(/LEAK|KEPT/)
    expect(report.flagged.total).toBe(0)
  })

  it('treats a flag that is not exactly true as off', async () => {
    const db = freshDb()
    await db.collection('people').insertMany([person(id(), 'LEAK-a', { keepReal: 'true' }), person(id(), 'LEAK-b', { keepReal: [true] }), person(id(), 'LEAK-c', { keepReal: 1 })])
    const latest = vi.fn(async () => new Map())
    const report = await scrubDatabase({ ...options(db), flag: { collection: 'people', maxFlagged: 5, latestFlagChanges: latest } })
    expect(latest).not.toHaveBeenCalled()
    expect(report.flagged).toMatchObject({ total: 0, copiedReal: 0 })
    expect(await dump(db, 'people')).not.toContain('LEAK')
  })

  it('scrubs a flagged record when the host function returns nothing for it, and when it throws', async () => {
    const db = freshDb()
    await db.collection('people').insertOne(person(ids.ok, 'LEAK-x', { keepReal: true }))
    await scrubDatabase({ ...options(db), flag: { collection: 'people', maxFlagged: 5, isEligible: () => true, latestFlagChanges: async () => new Map() } })
    expect(await dump(db, 'people')).not.toContain('LEAK')

    const db2 = freshDb()
    await db2.collection('people').insertOne(person(ids.ok, 'LEAK-y', { keepReal: true }))
    const before = await snapshot(db2)
    await expect(
      scrubDatabase({ ...options(db2), flag: { collection: 'people', maxFlagged: 5, isEligible: () => true, latestFlagChanges: async () => { throw new Error('audit down') } } }),
    ).rejects.toThrow('audit down')
    expect(await snapshot(db2)).toEqual(before)
    expect(await dump(db2, 'people')).toContain('LEAK-y')
  })

  it('stops before touching anything when more records are flagged than the ceiling', async () => {
    const db = freshDb()
    await seed(db)
    const before = await snapshot(db)
    const calls: Calls = []
    await expect(scrubDatabase(options(db, calls, { flag: { ...options(db).flag!, maxFlagged: 3 } }))).rejects.toBeInstanceOf(ScrubEngineError)
    expect(calls).toEqual([])
    expect(await snapshot(db)).toEqual(before)
    expect(await dump(db, 'people')).toContain('LEAK-plain')
  })

  it('stops before touching anything when the config has a field it cannot place', async () => {
    const db = freshDb()
    await seed(db)
    const before = await snapshot(db)
    const cfg = config()
    cfg.collections[1]!.fields = [...cfg.collections[1]!.fields, { name: 'blob', type: 'json' }]
    const calls: Calls = []
    const err = await scrubDatabase(options(db, calls, { config: cfg })).catch((e) => e)
    expect(err).toBeInstanceOf(ScrubCoverageError)
    expect(err.plan.untyped.map((u: { path: string }) => u.path)).toEqual(['blob'])
    expect(calls).toEqual([])
    expect(await snapshot(db)).toEqual(before)
    expect(await dump(db, 'people')).toContain('LEAK-plain')
  })

  it('stops when a person link is missing from subject, and when a tag is stale', async () => {
    const db = freshDb()
    await seed(db)
    await expect(scrubDatabase(options(db, [], { subject: { orders: ['customer'] } }))).rejects.toBeInstanceOf(ScrubCoverageError)
    await expect(scrubDatabase(options(db, [], { declaredPaths: ['people.gone'] }))).rejects.toBeInstanceOf(ScrubCoverageError)
    expect(await dump(db, 'people')).toContain('LEAK-plain')
  })

  it('refuses a flag option that does not fit the config', async () => {
    const db = freshDb()
    await expect(scrubDatabase({ ...options(db), flag: { ...options(db).flag!, name: 'nope' } })).rejects.toBeInstanceOf(ScrubConfigError)
    await expect(scrubDatabase({ ...options(db), flag: { ...options(db).flag!, maxFlagged: -1 } })).rejects.toBeInstanceOf(ScrubConfigError)
    await expect(scrubDatabase({ ...options(db), key: Buffer.alloc(32) })).rejects.toBeInstanceOf(ScrubConfigError)
    await expect(scrubDatabase({ ...options(db), batchSize: 0 })).rejects.toBeInstanceOf(ScrubConfigError)
  })

  it('scrubs each document once across batches', async () => {
    const db = freshDb()
    const rows = Array.from({ length: 7 }, (_, i) => person(id(), `LEAK-b${i}`))
    await db.collection('people').insertMany(rows)
    const report = await scrubDatabase({ ...options(db), batchSize: 2, flag: undefined })
    const after = await db.collection('people').find({}).toArray()
    expect(after).toHaveLength(7)
    const expected = new Set(rows.map((r) => fakePersonName(key, r.name)))
    expect(new Set(after.map((r) => r.name))).toEqual(expected)
    expect(report.collections.people).toMatchObject({ read: 7, written: 7 })
  })

  it('scrubs every document when ids are of mixed types, across batches', async () => {
    const db = freshDb()
    const mixed = [id(), 5, 7, id(), 9, 3, id(), 4, 11]
    const rows = mixed.map((_id, i) => person(_id as unknown as ObjectId, `LEAK-m${i}`))
    await db.collection('people').insertMany(rows)
    const report = await scrubDatabase({ ...options(db), batchSize: 2, flag: undefined })
    const after = await db.collection('people').find({}).toArray()
    expect(after).toHaveLength(9)
    expect(JSON.stringify(after)).not.toMatch(/LEAK-m/)
    expect(report.collections.people).toMatchObject({ read: 9, written: 9 })
  })

  it('stops when a document is added while the run is working', async () => {
    const db = freshDb()
    await db.collection('people').insertMany([person(id(), 'LEAK-l1'), person(id(), 'LEAK-l2')])
    let added = false
    const wrapped = new Proxy(db, {
      get(target, prop) {
        if (prop !== 'collection') return Reflect.get(target, prop).bind?.(target) ?? Reflect.get(target, prop)
        return (name: string) => {
          const col = target.collection(name)
          return new Proxy(col, {
            get(c, p) {
              const v = Reflect.get(c, p)
              if (p !== 'bulkWrite' || name !== 'people') return typeof v === 'function' ? v.bind(c) : v
              return async (...args: unknown[]) => {
                if (!added) {
                  added = true
                  await c.insertOne(person(id(), 'LEAK-late'))
                }
                return (v as (...a: unknown[]) => unknown).apply(c, args)
              }
            },
          })
        }
      },
    }) as Db
    await expect(scrubDatabase({ ...options(wrapped), batchSize: 1, flag: undefined })).rejects.toThrow(/changed during the run/)
  })

  it('stops on a text _id the config does not declare', async () => {
    const db = freshDb()
    await db.collection('people').insertMany([person(id(), 'LEAK-t1'), person('dave@school.test' as unknown as ObjectId, 'LEAK-t2')])
    await expect(scrubDatabase({ ...options(db), flag: undefined })).rejects.toThrow(/text _id/)
  })

  it('stops on a binary or object _id', async () => {
    for (const bad of [new Binary(Buffer.from('0123456789abcdef'), 4), { who: 'LEAK-o' }, new Date(0)]) {
      const db = freshDb()
      await db.collection('people').insertMany([person(id(), 'LEAK-b1'), person(bad as unknown as ObjectId, 'LEAK-b2')])
      await expect(scrubDatabase({ ...options(db), flag: undefined })).rejects.toThrow(/unsupported _id/)
    }
  })

  it('writes nothing when a later collection has a text _id', async () => {
    const db = freshDb()
    await db.collection('people').insertMany([person(id(), 'LEAK-w1'), person(id(), 'LEAK-w2')])
    await db.collection('zzz-late').insertOne({ _id: 'dave@school.test' as unknown as ObjectId, name: 'LEAK-w3' })
    const before = await db.collection('people').find({}).toArray()
    await expect(scrubDatabase({ ...options(db), flag: undefined })).rejects.toThrow(/text _id/)
    expect(await db.collection('people').find({}).toArray()).toEqual(before)
    expect(await db.collection('zzz-late').countDocuments({})).toBe(1)
  })

  it('takes the city of a stored street address from the list cityNames picks, version snapshots included', async () => {
    const places: ScrubConfigInput = {
      collections: [{ slug: 'places', fields: [{ name: 'address', type: 'text', custom: scrubTag('street-address') }] }],
    }
    const real = new Set(REAL_CITIES.map((c) => c.toLowerCase()))
    for (const [cityNames, list] of [[undefined, REAL_CITIES], ['real', REAL_CITIES], ['made-up', MADE_UP_CITIES]] as const) {
      const db = freshDb()
      await db.collection('places').insertMany(Array.from({ length: 40 }, (_, n) => ({ _id: id(), address: `${n} LEAK Street` })))
      await db.collection('_places_versions').insertOne({ _id: id(), parent: id(), version: { address: '99 LEAK Street' } })
      await scrubDatabase({ db, config: places, key, cityNames })
      const stored = [
        ...(await db.collection('places').find({}).toArray()).map((d) => String(d.address)),
        String((await db.collection('_places_versions').findOne({}))!.version.address),
      ]
      expect(stored).toHaveLength(41)
      for (const address of stored) {
        const city = address.split(', ')[1]!
        expect(list as readonly string[], String(cityNames)).toContain(city)
        if (cityNames === 'made-up') expect(real.has(city.toLowerCase())).toBe(false)
        expect(address).not.toContain('LEAK')
      }
    }
  })

  it('stops before touching anything on a cityNames value it does not know', async () => {
    const db = freshDb()
    await seed(db)
    const before = await snapshot(db)
    for (const cityNames of ['fake', '', null]) {
      const calls: Calls = []
      await expect(scrubDatabase(options(db, calls, { cityNames: cityNames as never }))).rejects.toBeInstanceOf(ScrubConfigError)
      expect(calls).toEqual([])
    }
    expect(await snapshot(db)).toEqual(before)
    expect(await dump(db, 'people')).toContain('LEAK-plain')
  })

  it('leaves system collections alone', async () => {
    const db = freshDb()
    await db.collection('people').insertOne(person(id(), 'LEAK-s'))
    await scrubDatabase({ ...options(db), flag: undefined })
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name)
    expect(names).toContain('people')
  })
})
