import { Decimal128, Int32, Long, ObjectId } from 'mongodb'
import { describe, expect, it } from 'vitest'
import {
  type ConfigField,
  type DocContext,
  type DocMode,
  buildPlan,
  fakeEmail,
  fakePersonName,
  fakeUniqueText,
  newDocCounts,
  newRunKey,
  scrubCollection,
  scrubDocument,
  scrubTag,
  scrubVersionDocument,
} from '../src/index.js'
import { MADE_UP_CITIES, REAL_CITIES } from '../src/fakers/words.js'
import { makeConfig } from './helpers/fixtures.js'

const key = newRunKey()
const plan = buildPlan(makeConfig(), { subject: { orders: ['customer'], notes: ['author', 'reviewers'] } })
const target = (slug: string) => {
  const t = plan.targets.find((x) => x.slug === slug)
  if (!t) throw new Error(`no target ${slug}`)
  return t
}
const ctxOf = (mode: DocMode = 'scrub'): DocContext => ({ key, mode, counts: newDocCounts(), postalLength: 3 })
const miniPlan = (fields: ConfigField[], custom?: unknown) =>
  buildPlan({ collections: [{ slug: 't', fields, custom }] }).targets[0]!

const person = () => ({
  _id: 'p1',
  name: 'Zed Marker',
  email: 'Zed.Marker@example.com',
  phone: '+1 202 555 0123',
  postal: 'SW1A 1AA',
  bio: 'Zed likes ferns',
  birthYear: 1990,
  isMinor: false,
  apiToken: 'tok-123',
  hash: 'h4sh',
  salt: 's4lt',
  home: [-0.1276, 51.5072],
  dob: new Date('1990-03-17T00:00:00.000Z'),
  handle: 'zedm',
  avatar: 'm1',
  keepReal: true,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  legacyField: 'Zed old value',
})

describe('scrubbing one document', () => {
  it('replaces each type by its rule and keeps ids, links, numbers and flags that hold no personal data', () => {
    const ctx = ctxOf()
    const out = scrubDocument(target('people').level, person(), ctx)
    expect(out.name).toBe(fakePersonName(key, 'Zed Marker'))
    expect(out.email).toBe(fakeEmail(key, 'zed.marker@example.com'))
    expect(String(out.email)).toMatch(/@scrub\.invalid$/)
    expect(out.phone).toMatch(/^\+1 \d{3} 555 01\d\d x\d{5}$/)
    expect(out.postal).toBe('SW1')
    expect(out.bio).toBe('Scrubbed text.')
    expect(out.handle).toBe(fakeUniqueText(key, 'zedm'))
    expect(out.home).toEqual([-0.1, 51.5])
    expect((out.dob as Date).toISOString().slice(0, 7)).toBe('1990-03')
    expect(out).toMatchObject({ _id: 'p1', birthYear: 1990, isMinor: false, avatar: 'm1' })
    expect(out.createdAt).toEqual(new Date('2026-01-01T00:00:00.000Z'))
  })

  it('drops secrets, system secrets and a stored key with no field, and counts the unknown key', () => {
    const ctx = ctxOf()
    const out = scrubDocument(target('people').level, person(), ctx)
    expect(out).not.toHaveProperty('apiToken')
    expect(out).not.toHaveProperty('hash')
    expect(out).not.toHaveProperty('salt')
    expect(out).not.toHaveProperty('legacyField')
    expect(ctx.counts.unknownKeysDropped).toBe(1)
    expect(ctx.counts.fieldsScrubbed.secret).toBe(3)
  })

  it('does not change its input', () => {
    const doc = person()
    const copy = structuredClone(doc)
    scrubDocument(target('people').level, doc, ctxOf())
    expect(doc).toEqual(copy)
  })

  it('keeps real values in real mode but still drops secrets and drops unknown keys', () => {
    const ctx = ctxOf('real')
    const out = scrubDocument(target('people').level, person(), ctx)
    expect(out).toMatchObject({
      name: 'Zed Marker',
      email: 'Zed.Marker@example.com',
      phone: '+1 202 555 0123',
      postal: 'SW1A 1AA',
      bio: 'Zed likes ferns',
      home: [-0.1276, 51.5072],
      handle: 'zedm',
    })
    expect(out.dob).toEqual(new Date('1990-03-17T00:00:00.000Z'))
    expect(out).not.toHaveProperty('apiToken')
    expect(out).not.toHaveProperty('hash')
    expect(out).not.toHaveProperty('salt')
    expect(out).not.toHaveProperty('legacyField')
    expect(ctx.counts.realEmailsKept).toBe(1)
  })

  it('drops a network id even in real mode', () => {
    const t = miniPlan([{ name: 'ip', type: 'text', custom: scrubTag('network-id') }])
    expect(scrubDocument(t.level, { _id: 1, ip: '192.0.2.1' }, ctxOf('real'))).toEqual({ _id: 1 })
  })

  it('replaces upload file names and blanks upload addresses, flagged records included', () => {
    const doc = {
      _id: 'm1',
      filename: 'zed-passport.png',
      prefix: 'uploads/zed',
      url: '/media/zed-passport.png',
      thumbnailURL: '/media/zed-passport-thumb.png',
      mimeType: 'image/png',
      filesize: 12,
      width: 4,
      sizes: { thumb: { filename: 'zed-passport-thumb.png', url: '/m/t.png', width: 2, extra: 'Zed' } },
      alt: 'Zed at home',
    }
    for (const mode of ['scrub', 'real'] as const) {
      const out = scrubDocument(target('media').level, doc, ctxOf(mode))
      expect(out.filename).toMatch(/^scrubbed-[0-9a-f]{24}\.png$/)
      expect(out.prefix).toMatch(/^scrubbed-[0-9a-f]{24}$/)
      expect(out).not.toHaveProperty('url')
      expect(out).not.toHaveProperty('thumbnailURL')
      expect(out.mimeType).toBe('image/png')
      expect(out.sizes).toEqual({ thumb: { filename: expect.stringMatching(/^scrubbed-[0-9a-f]{24}\.png$/), width: 2 } })
      expect(JSON.stringify(out)).not.toContain('zed-passport')
    }
    expect(scrubDocument(target('media').level, doc, ctxOf()).alt).toBe('Scrubbed text.')
  })

  it('keeps upload file names on a collection the host calls public', () => {
    const t = buildPlan({ collections: [{ slug: 'logos', upload: true, custom: scrubCollection('public', 'logos'), fields: [] }] }).targets[0]!
    const out = scrubDocument(t.level, { _id: 1, filename: 'logo.png', url: '/m/logo.png' }, ctxOf())
    expect(out).toEqual({ _id: 1, filename: 'logo.png', url: '/m/logo.png' })
  })

  it('gives one input one fake and keeps different inputs apart', () => {
    const t = target('people').level
    const a = scrubDocument(t, { _id: 1, name: 'Ann A', email: 'ann@x.test' }, ctxOf())
    const b = scrubDocument(t, { _id: 2, name: 'Ann A', email: 'ANN@x.test ' }, ctxOf())
    const c = scrubDocument(t, { _id: 3, name: 'Bob B', email: 'bob@x.test' }, ctxOf())
    expect(a.name).toBe(b.name)
    expect(a.email).toBe(b.email)
    expect(a.email).not.toBe(c.email)
  })

  it('scrubs inside groups, array items and block items, and drops unknown keys and block types at any depth', () => {
    const ctx = ctxOf()
    const orders = scrubDocument(
      target('orders').level,
      {
        _id: 'o1',
        customer: 'p1',
        lines: [{ id: 'l1', sku: 'A-1', note: 'for Zed', qty: 2, junk: 'Zed' }, 'not an item'],
        total: 10,
      },
      ctx,
    )
    expect(orders.lines).toEqual([{ id: 'l1', sku: 'A-1', note: 'Scrubbed text.', qty: 2 }])
    expect(ctx.counts.unknownKeysDropped).toBe(1)
    expect(ctx.counts.unexpectedShapeDropped).toBe(1)

    const ctx2 = ctxOf()
    const pages = scrubDocument(
      target('pages').level,
      {
        _id: 'g1',
        title: { en: 'Home', fr: 'Accueil' },
        content: [
          { id: 'b1', blockType: 'hero', blockName: 'Zed hero', headline: 'Hi', extra: 'Zed' },
          { id: 'b2', blockType: 'quote', text: 'Zed said hi' },
          { id: 'b3', blockType: 'retired', text: 'Zed' },
        ],
        seo: { description: 'a public line', old: 'Zed' },
      },
      ctx2,
    )
    expect(pages).toEqual({
      _id: 'g1',
      title: { en: 'Home', fr: 'Accueil' },
      content: [
        { id: 'b1', blockType: 'hero', blockName: 'Scrubbed text.', headline: 'Hi' },
        { id: 'b2', blockType: 'quote', text: 'Scrubbed text.' },
      ],
      seo: { description: 'a public line' },
    })
    expect(ctx2.counts.unknownKeysDropped).toBe(3)
  })

  it('applies a rule to each locale of a localized field', () => {
    const t = miniPlan([{ name: 'about', type: 'textarea', localized: true }])
    expect(scrubDocument(t.level, { _id: 1, about: { en: 'Zed', fr: 'Zède', de: '' } }, ctxOf()).about).toEqual({
      en: 'Scrubbed text.',
      fr: 'Scrubbed text.',
      de: '',
    })
  })

  it('keeps the shape of rich text and replaces the words in it', () => {
    const t = miniPlan([{ name: 'body', type: 'richText' }])
    const body = {
      root: {
        type: 'root',
        direction: 'ltr',
        children: [
          { type: 'paragraph', format: '', children: [{ type: 'text', text: 'Zed Marker lives at 4 Elm Road', version: 1 }] },
          { type: 'link', fields: { url: 'https://zed.example/me', newTab: true }, children: [{ type: 'text', text: 'Zed' }] },
        ],
      },
    }
    const out = scrubDocument(t.level, { _id: 1, body }, ctxOf()).body as typeof body
    expect(out.root.children[0]).toEqual({ type: 'paragraph', format: '', children: [{ type: 'text', text: 'Scrubbed text.', version: 1 }] })
    expect(JSON.stringify(out)).not.toMatch(/Zed|Elm|zed\.example/)
    expect(out.root.children[1]).toMatchObject({ type: 'link', fields: { newTab: true } })
  })

  it('scrubs the strings of a json-structure field and drops a plain json tag', () => {
    const t = miniPlan([
      { name: 'cfg', type: 'json', custom: scrubTag('json-structure') },
      { name: 'raw', type: 'json', custom: scrubTag('json') },
    ])
    const out = scrubDocument(t.level, { _id: 1, cfg: { a: ['Zed', 2, null, true], b: { c: 'Zed' } }, raw: { k: 'Zed' } }, ctxOf())
    expect(out).toEqual({ _id: 1, cfg: { a: ['Scrubbed text.', 0, null, true], b: { c: 'Scrubbed text.' } } })
  })

  it('drops a value whose shape does not fit its rule and counts it, instead of copying it', () => {
    const t = miniPlan([
      { name: 'who', type: 'text', custom: scrubTag('person-name') },
      { name: 'where', type: 'point' },
      { name: 'when', type: 'date', custom: scrubTag('birth-date') },
      { name: 'note', type: 'textarea' },
      { name: 'grp', type: 'group', fields: [] },
    ])
    const ctx = ctxOf()
    const out = scrubDocument(t.level, { _id: 1, who: 42, where: 'x', when: 'not a date', note: 7, grp: 'Zed' }, ctx)
    expect(out).toEqual({ _id: 1 })
    expect(ctx.counts.unexpectedShapeDropped).toBe(5)
  })

  it('keeps null as null and an empty string empty', () => {
    const t = target('people').level
    const out = scrubDocument(t, { _id: 1, name: null, bio: '', phone: '  ' }, ctxOf())
    expect(out).toMatchObject({ name: null, bio: '', phone: '' })
  })

  it('coarsens a latitude and longitude pair of numbers, and GeoJSON points', () => {
    const t = miniPlan([
      { name: 'lat', type: 'number' },
      { name: 'lng', type: 'number' },
      { name: 'spot', type: 'point' },
    ])
    expect(scrubDocument(t.level, { _id: 1, lat: 51.5072, lng: -0.1276, spot: { type: 'Point', coordinates: [-0.1276, 51.5072], extra: 1 } }, ctxOf())).toEqual({
      _id: 1,
      lat: 51.5,
      lng: -0.1,
      spot: { type: 'Point', coordinates: [-0.1, 51.5] },
    })
  })

  it('handles arrays of values for a many-valued field', () => {
    const t = miniPlan([{ name: 'emails', type: 'text', custom: scrubTag('email') }])
    const out = scrubDocument(t.level, { _id: 1, emails: ['a@x.test', 'b@x.test'] }, ctxOf())
    expect(out.emails).toEqual([fakeEmail(key, 'a@x.test'), fakeEmail(key, 'b@x.test')])
  })

  it('applies an override: keep leaves a value, drop removes it, and an override on a secret is ignored', () => {
    const t = miniPlan([
      { name: 'k', type: 'textarea', custom: { scrubOverride: { rule: 'keep', reason: 'public text' } } },
      { name: 'd', type: 'text', custom: { ...scrubTag('label'), scrubOverride: { rule: 'drop', reason: 'not needed' } } },
      { name: 's', type: 'text', custom: { ...scrubTag('secret'), scrubOverride: { rule: 'keep', reason: 'wrong' } } },
    ])
    expect(scrubDocument(t.level, { _id: 1, k: 'as written', d: 'x', s: 'secret' }, ctxOf())).toEqual({ _id: 1, k: 'as written' })
  })

  it('skips prototype keys in a stored document', () => {
    const doc = JSON.parse('{"_id":1,"name":"Zed","__proto__":{"polluted":true},"constructor":"x"}') as Record<string, unknown>
    const ctx = ctxOf()
    const out = scrubDocument(target('people').level, doc, ctx)
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.keys(out).sort()).toEqual(['_id', 'name'])
    expect(ctx.counts.unknownKeysDropped).toBe(2)
  })

  it('reads person links only at the listed paths, including polymorphic and many-valued ones', () => {
    const links: Array<{ collection: string | undefined; id: unknown }> = []
    const ctx = { ...ctxOf(), subjectPaths: new Set(['author', 'reviewers']), links }
    scrubDocument(target('notes').level, { _id: 1, author: 'p1', reviewers: ['p2', { relationTo: 'people', value: 'p3' }], body: 'x' }, ctx)
    expect(links).toEqual([
      { collection: 'people', id: 'p1' },
      { collection: 'people', id: 'p2' },
      { collection: 'people', id: 'p3' },
    ])
  })

  describe('version snapshots', () => {
    it('applies the parent plan under version, drops secrets and unknown keys, and never says a snapshot is kept real', () => {
      const ctx = ctxOf()
      const out = scrubVersionDocument(
        target('people').level,
        { _id: 'v1', parent: 'p1', latest: true, createdAt: new Date(0), version: person(), stray: 'Zed' },
        ctx,
        'keepReal',
      )
      expect(out).toMatchObject({ _id: 'v1', parent: 'p1', latest: true })
      expect(out).not.toHaveProperty('stray')
      const v = out.version as Record<string, unknown>
      expect(v.name).toBe(fakePersonName(key, 'Zed Marker'))
      expect(v).not.toHaveProperty('hash')
      expect(v).not.toHaveProperty('apiToken')
      expect(v).not.toHaveProperty('legacyField')
      expect(v.keepReal).toBe(false)
      expect(JSON.stringify(out)).not.toContain('Zed')
    })

    it('drops a version whose body is not an object', () => {
      const ctx = ctxOf()
      expect(scrubVersionDocument(target('people').level, { _id: 1, version: 'Zed' }, ctx)).toEqual({ _id: 1 })
      expect(ctx.counts.unexpectedShapeDropped).toBe(1)
    })
  })

  it('scrubs numbers and handle-like strings in a json-structure field, and keeps the structure words', () => {
    const t = miniPlan([{ name: 'cfg', type: 'json', custom: scrubTag('json-structure') }])
    const out = scrubDocument(
      t.level,
      { _id: 1, cfg: { age: 41, phone: 2025550123, lat: 51.5, tag: 'alicesmith2017', type: 'carol99', style: 'kid_42', mode: 'normal', version: 1, listType: 'bullet' } },
      ctxOf(),
    ).cfg as Record<string, unknown>
    expect(out.age).toBe(0)
    expect(out.phone).toBe(0)
    expect(out.lat).toBe(0)
    expect(JSON.stringify(out)).not.toMatch(/alicesmith2017|carol99|kid_42/)
    expect(out).toMatchObject({ mode: 'normal', version: 0, listType: 'bullet' })
  })

  it('turns every number in free-text Json into 0, and keeps the structure numbers only in rich text', () => {
    const free = miniPlan([{ name: 'cfg', type: 'json', custom: scrubTag('free-text') }])
    const out = scrubDocument(free.level, { _id: 1, cfg: { field: 'phone', value: 6025550142, start: 2017, version: 1, list: [{ indent: 3 }] } }, ctxOf()).cfg as Record<string, unknown>
    expect(JSON.stringify(out)).not.toMatch(/6025550142|2017/)
    expect(out).toMatchObject({ value: 0, start: 0, version: 0, list: [{ indent: 0 }] })
    const structure = miniPlan([{ name: 'cfg', type: 'json', custom: scrubTag('json-structure') }])
    const s2 = scrubDocument(structure.level, { _id: 1, cfg: { value: 6025550142, start: 2017, version: 1 } }, ctxOf()).cfg
    expect(s2).toEqual({ value: 0, start: 0, version: 0 })
    const rich = miniPlan([{ name: 'body', type: 'richText' }])
    const r = scrubDocument(rich.level, { _id: 1, body: { root: { type: 'root', version: 1, children: [{ type: 'list', start: 1, indent: 2, age: 41 }] } } }, ctxOf()).body as { root: { version: number; children: Array<Record<string, number>> } }
    expect(r.root.version).toBe(1)
    expect(r.root.children[0]).toMatchObject({ start: 1, indent: 2, age: 0 })
  })

  it('turns numbers in a rich text block fields into 0 even under structure keys', () => {
    const rich = miniPlan([{ name: 'body', type: 'richText' }])
    const body = { root: { type: 'root', version: 1, children: [{ type: 'block', version: 2, format: '', fields: { id: 'b1', blockType: 'form', value: 6025550142, start: 2017, indent: 4, phone: 6025550142 } }, { type: 'list', start: 3, children: [{ type: 'listitem', value: 2 }] }] } }
    const out = scrubDocument(rich.level, { _id: 1, body }, ctxOf()).body as { root: { version: number; children: Array<Record<string, unknown>> } }
    expect(JSON.stringify(out)).not.toMatch(/6025550142|2017/)
    expect(out.root.children[0]!.fields).toMatchObject({ value: 0, start: 0, indent: 0, phone: 0 })
    expect(out.root.children[0]).toMatchObject({ version: 2 })
    expect(out.root.children[1]).toMatchObject({ start: 3 })
    expect((out.root.children[1]!.children as Array<Record<string, number>>)[0]).toMatchObject({ value: 2 })
  })

  it('keeps a number only on the Lexical node type that owns the key, and inside its range', () => {
    const rich = miniPlan([{ name: 'body', type: 'richText' }])
    const run = (children: unknown[]) =>
      JSON.stringify(scrubDocument(rich.level, { _id: 1, body: { root: { type: 'root', version: 1, children } } }, ctxOf()).body)
    // A list item holds a small list position, so a phone-like value is content.
    expect(run([{ type: 'list', start: 1, children: [{ type: 'listitem', value: 6025550142 }] }])).not.toMatch(/6025550142/)
    // A node type the host made up owns no number.
    expect(run([{ type: 'custom-phone', value: 6025550142, start: 2017 }])).not.toMatch(/6025550142|2017/)
    // A node with no type owns no number.
    expect(run([{ data: { value: 6025550142 } }, { type: 'paragraph', children: [], data: { value: 6025550142 } }])).not.toMatch(/6025550142/)
    // A format number outside the bit range is content.
    expect(run([{ type: 'paragraph', format: 4805551234, children: [] }])).not.toMatch(/4805551234/)
    // A key another node type owns is not kept: `value` belongs to a list item, not a paragraph; `start` to a list.
    const wrongOwner = scrubDocument(rich.level, { _id: 1, body: { root: { type: 'root', version: 1, children: [{ type: 'paragraph', value: 2, start: 3, children: [] }] } } }, ctxOf()).body as { root: { children: Array<Record<string, number>> } }
    expect(wrongOwner.root.children[0]).toMatchObject({ value: 0, start: 0 })
  })

  it('keeps the structure numbers Lexical writes', () => {
    const rich = miniPlan([{ name: 'body', type: 'richText' }])
    const body = {
      root: {
        type: 'root', version: 1, indent: 0, format: '',
        children: [
          { type: 'paragraph', version: 1, indent: 2, format: 'center', textFormat: 3, children: [{ type: 'text', version: 1, format: 3, detail: 0, mode: 'normal', style: '', text: 'hi' }] },
          { type: 'list', version: 1, listType: 'number', start: 4, tag: 'ol', children: [{ type: 'listitem', version: 1, value: 9, children: [] }] },
          { type: 'table', version: 1, children: [{ type: 'tablerow', version: 1, children: [{ type: 'tablecell', version: 1, colSpan: 2, rowSpan: 1, headerState: 1, children: [] }] }] },
        ],
      },
    }
    const out = scrubDocument(rich.level, { _id: 1, body }, ctxOf()).body as { root: { version: number; children: Array<Record<string, unknown>> } }
    const [para, list, table] = out.root.children as Array<Record<string, unknown> & { children: Array<Record<string, unknown>> }>
    expect(out.root.version).toBe(1)
    expect(para).toMatchObject({ version: 1, indent: 2, textFormat: 3 })
    expect(para!.children[0]).toMatchObject({ version: 1, format: 3, detail: 0 })
    expect(list).toMatchObject({ start: 4, version: 1 })
    expect(list!.children[0]).toMatchObject({ value: 9, version: 1 })
    const cell = (table!.children[0]!.children as Array<Record<string, unknown>>)[0]
    expect(cell).toMatchObject({ colSpan: 2, rowSpan: 1, headerState: 1 })
  })

  it('turns number and date types of the database inside Json into 0 and the epoch, and keeps ids', () => {
    const oid = new ObjectId()
    const t = miniPlan([{ name: 'cfg', type: 'json', custom: scrubTag('free-text') }])
    const out = scrubDocument(
      t.level,
      { _id: 1, cfg: { a: Decimal128.fromString('6025550142'), b: Long.fromNumber(6025550142), c: new Date('2017-03-04T00:00:00Z'), d: oid, e: new Int32(5) } },
      ctxOf(),
    ).cfg as Record<string, unknown>
    expect(out.a).toBe(0)
    expect(out.b).toBe(0)
    expect(out.e).toBe(0)
    expect(out.c).toEqual(new Date(0))
    expect((out.d as ObjectId).equals(oid)).toBe(true)
    expect(JSON.stringify(out)).not.toMatch(/6025550142|2017/)
  })

  it('fakes the name, street line and phone of an address and keeps city, state, postal code and country', () => {
    const t = miniPlan([
      {
        name: 'ship',
        type: 'group',
        fields: [
          { name: 'name', type: 'text', custom: scrubTag('person-name') },
          { name: 'line1', type: 'text', custom: scrubTag('street-line') },
          { name: 'phone', type: 'text', custom: scrubTag('phone') },
          { name: 'city', type: 'text', custom: scrubTag('label') },
          { name: 'state', type: 'text', custom: scrubTag('label') },
          { name: 'postal', type: 'text', custom: scrubTag('label') },
          { name: 'country', type: 'text', custom: scrubTag('label') },
        ],
      },
    ])
    const ship = scrubDocument(
      t.level,
      { _id: 1, ship: { name: 'Zed Real', line1: '12 Real Street', phone: '+1 202 555 0123', city: 'Leeds', state: 'WY', postal: 'LS1 4AB', country: 'GB' } },
      ctxOf(),
    ).ship as Record<string, string>
    expect(ship).toMatchObject({ city: 'Leeds', state: 'WY', postal: 'LS1 4AB', country: 'GB' })
    expect(JSON.stringify(ship)).not.toMatch(/Zed|Real|0123/)
    expect(ship.line1).toMatch(/^\d+ \S+ \S+$/)
  })

  it('takes the city of a street address from the list the context names, real when it names none', () => {
    const t = miniPlan([{ name: 'address', type: 'text', custom: scrubTag('street-address') }])
    const real = new Set(REAL_CITIES.map((c) => c.toLowerCase()))
    const cityOf = (n: number, ctx: DocContext) =>
      String(scrubDocument(t.level, { _id: n, address: `${n} Real Street` }, ctx).address).split(', ')[1]!
    for (let n = 0; n < 100; n++) {
      expect(REAL_CITIES as readonly string[]).toContain(cityOf(n, ctxOf()))
      expect(REAL_CITIES as readonly string[]).toContain(cityOf(n, { ...ctxOf(), cityNames: 'real' }))
      const made = cityOf(n, { ...ctxOf(), cityNames: 'made-up' })
      expect(MADE_UP_CITIES as readonly string[]).toContain(made)
      expect(real.has(made.toLowerCase())).toBe(false)
    }
  })
})
