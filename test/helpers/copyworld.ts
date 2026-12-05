import { mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ObjectId } from 'mongodb'
import type { ScrubConfigInput, ScrubCopyConfig } from '../../src/index.js'
import { scrubTag } from '../../src/index.js'
import { uriHosts } from '../../src/pipeline/hosts.js'
import { dumpDatabase } from '../../src/pipeline/tools.js'
import { SUBJECT, makeConfig } from './fixtures.js'
import type { TestMongo } from './mongo.js'

// A made-up site for the copy tests. Source data goes into the first server and is dumped to an archive. The target
// lives on the second server. Everything is recorded as it is made, and `cleanup` removes exactly those things.

export const ids = {
  kept: new ObjectId(),
  plain: new ObjectId(),
  loose1: new ObjectId(),
  loose2: new ObjectId(),
}

export function copyConfigInput(): ScrubConfigInput {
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
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  }
}

export const MARKERS = ['LEAK-plain', 'LEAK-loose1', 'LEAK-loose2', 'LEAK-o3', 'LEAK-n3', 'LEAK-quote', 'LEAK-ops', 'LEAK-admin']

export type World = {
  dir: string
  archive: string
  stateDir: string
  names: { src: string; temp: string; target: string }
  config: ScrubCopyConfig
  carryIds: { sameId: ObjectId; clash: ObjectId }
  calls: string[]
}

export type WorldOptions = {
  // Extra source documents, added to the named collections before the archive is made.
  extraSource?: Record<string, Array<Record<string, unknown>>>
  carryOver?: ScrubCopyConfig['carryOver']
  // Extra live documents on the target.
  extraTarget?: Record<string, Array<Record<string, unknown>>>
  postCopy?: ScrubCopyConfig['postCopy']
  isMaintenanceOn?: () => boolean
  keepSentinel?: boolean
}

export class Worlds {
  private readonly dirs: string[] = []
  private readonly sourceDbs: string[] = []
  private readonly tempDbs: string[] = []
  private readonly targetDbs: string[] = []
  private readonly root: string

  constructor(private readonly mongo: TestMongo) {
    this.root = mkdtempSync(join(tmpdir(), 'payload-scrub-test-'))
  }

  async make(options: WorldOptions = {}): Promise<World> {
    const second = this.mongo.second
    if (!second) throw new Error('the test server needs a second server')
    const tag = Math.random().toString(36).slice(2, 10)
    const names = { src: `src_${tag}`, temp: `tmp_${tag}`, target: `tgt_${tag}` }
    this.sourceDbs.push(names.src)
    this.tempDbs.push(names.temp)
    this.targetDbs.push(names.target)
    const dir = join(this.root, tag)
    mkdirSync(dir)
    this.dirs.push(dir)
    const stateDir = join(dir, 'state')
    const archive = join(dir, 'source.archive')

    // The source, on the first server.
    const src = this.mongo.client.db(names.src)
    const o = (customer: ObjectId, who: string) => ({
      customer,
      lines: [{ id: 'l', sku: 'A-1', note: `${who} note`, qty: 2 }],
      total: 10,
      summary: { root: { type: 'root', children: [{ type: 'text', text: `${who} summary` }] } },
    })
    await src.collection('people').insertMany([
      person(ids.kept, 'KEPT-ok', { keepReal: true }),
      person(ids.plain, 'LEAK-plain', { birthYear: 1990 }),
      person(ids.loose1, 'LEAK-loose1', { birthYear: 2000 }),
      person(ids.loose2, 'LEAK-loose2', { birthYear: 2001 }),
    ])
    await src.collection('people').createIndex({ birthYear: 1 }, { unique: true })
    await src.collection('audit').insertOne({ person: ids.kept, flagged: true, by: 'KEPT-admin', at: new Date('2026-02-01') })
    await src.collection('orders').insertMany([
      { _id: new ObjectId(), ...o(ids.kept, 'KEPT-o1') },
      { _id: new ObjectId(), ...o(ids.plain, 'LEAK-o3') },
    ])
    await src.collection('notes').insertMany([
      { _id: new ObjectId(), author: ids.kept, reviewers: [], body: 'KEPT-n1 body' },
      { _id: new ObjectId(), author: ids.plain, reviewers: [], body: 'LEAK-n3 body' },
    ])
    await src.collection('pages').insertOne({
      _id: new ObjectId(),
      title: { en: 'Home' },
      content: [{ blockType: 'quote', text: 'LEAK-quote' }],
      seo: { description: 'public' },
    })
    await src.collection('globals').insertOne({ _id: new ObjectId(), globalType: 'settings', siteName: 'Site', contactEmail: 'LEAK-ops@real.test' })
    await src.collection('hooks').insertOne({ _id: new ObjectId(), url: 'https://hooks.real.test/LEAK' })
    await src.collection('mystery').insertOne({ _id: new ObjectId(), note: 'LEAK-mystery' })
    for (const [c, docs] of Object.entries(options.extraSource ?? {})) await src.collection(c).insertMany(docs)
    await dumpDatabase({ scratchDir: dir, uri: this.mongo.uri, db: names.src, archive })
    await this.mongo.client.db(names.src).dropDatabase()

    // The target, on the second server.
    const target = second.client.db(names.target)
    const carryIds = { sameId: ids.loose1, clash: new ObjectId() }
    if (!options.keepSentinel) await target.collection('scrub_sentinel').insertOne({ _id: 'sentinel-1' as never })
    await target.collection('people').insertMany([
      { _id: new ObjectId(), name: 'OLD-live person', birthYear: 1970 },
      { _id: carryIds.sameId, name: 'Carry Same Id', email: 'carry-a@example.test', birthYear: 2000, carry: true },
      { _id: carryIds.clash, name: 'Carry Clash', email: 'carry-b@example.test', birthYear: 2001, carry: true },
    ])
    await target.collection('orders').insertOne({ _id: new ObjectId(), customer: null, total: 1, marker: 'OLD-live order' })
    await target.collection('unrelated').insertOne({ _id: new ObjectId(), marker: 'OLD-unrelated' })
    for (const [c, docs] of Object.entries(options.extraTarget ?? {})) await target.collection(c).insertMany(docs)

    const calls: string[] = []
    const config: ScrubCopyConfig = {
      payloadConfig: copyConfigInput(),
      scrub: {
        subject: { ...SUBJECT, audit: ['person'] },
        dropCollections: ['hooks'],
        flag: {
          collection: 'people',
          isEligible: (doc) => typeof doc.birthYear === 'number' && doc.birthYear <= 2000,
          maxFlagged: 5,
          latestFlagChanges: async (args) => {
            calls.push(`flag:${Object.keys(args).sort().join(',')}`)
            const rows = await args.db.collection('audit').find({}).sort({ at: 1 }).toArray()
            return new Map(rows.map((r) => [String(r.person), { at: r.at as Date, by: r.by, flagged: r.flagged as boolean }]))
          },
        },
      },
      source: { archive, db: names.src, host: 'source.example:27017', maxAgeHours: 24 },
      temp: { uri: this.mongo.uri, db: names.temp },
      target: { uri: second.uri, db: names.target, allowedDbs: [names.target], allowedHosts: uriHosts(second.uri) },
      sentinel: { collection: 'scrub_sentinel', id: 'sentinel-1' },
      carryOver: options.carryOver ?? [{ collection: 'people', filter: { carry: true } }],
      postCopy: options.postCopy,
      isMaintenanceOn: options.isMaintenanceOn ?? (() => true),
      stateDir,
      reportDir: join(dir, 'report'),
      scratchDir: dir,
      targetFreeBytes: () => 10 ** 12,
    }
    return { dir, archive, stateDir, names, config, carryIds, calls }
  }

  // Makes the archive look old, by its modified time.
  age(world: World, hours: number): void {
    const t = new Date(Date.now() - hours * 3_600_000)
    utimesSync(world.archive, t, t)
  }

  // Removes the databases and folders these tests made, by the names they recorded, and nothing else.
  async cleanup(): Promise<void> {
    for (const n of this.sourceDbs.splice(0)) await this.mongo.client.db(n).dropDatabase()
    for (const n of this.tempDbs.splice(0)) await this.mongo.client.db(n).dropDatabase()
    for (const n of this.targetDbs.splice(0)) await this.mongo.second?.client.db(n).dropDatabase()
  }

  removeFiles(): void {
    this.dirs.splice(0)
    rmSync(this.root, { recursive: true, force: true })
  }

  get rootDir(): string {
    return this.root
  }
}
