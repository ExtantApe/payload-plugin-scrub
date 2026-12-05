import { describe, expect, it } from 'vitest'
import {
  type ConfigField,
  type ScrubConfigInput,
  ScrubConfigError,
  buildPlan,
  findUntypedFields,
  isCovered,
  scrubCollection,
  scrubOverride,
  scrubTag,
} from '../src/index.js'
import { FLAG, PERSON_FIELDS, SUBJECT, makeConfig } from './helpers/fixtures.js'

const one = (fields: ConfigField[], extra: Partial<ScrubConfigInput['collections'][number]> = {}): ScrubConfigInput => ({
  collections: [{ slug: 'things', fields, ...extra }],
})
const paths = (r: ReturnType<typeof findUntypedFields>) => r.untyped.map((u) => `${u.slug}.${u.path}:${u.reason}`)

describe('walker', () => {
  it('finds nothing in a fully tagged config', () => {
    const r = findUntypedFields(makeConfig(), { subject: SUBJECT })
    expect(r).toEqual({ untyped: [], stale: [], missingSubject: [], invalidSubject: [] })
    expect(isCovered(r)).toBe(true)
  })

  it('reports an untagged code field, an untagged json field and an unknown field type', () => {
    const r = findUntypedFields(
      one([
        { name: 'snippet', type: 'code' },
        { name: 'blob', type: 'json' },
        { name: 'odd', type: 'madeUpType' },
      ]),
    )
    expect(paths(r)).toEqual(['things.snippet:no-type', 'things.blob:no-type', 'things.odd:unknown-field-type'])
    expect(isCovered(r)).toBe(false)
  })

  it('accepts a code or json field once it is tagged', () => {
    const r = findUntypedFields(
      one([
        { name: 'snippet', type: 'code', custom: scrubTag('label') },
        { name: 'blob', type: 'json', custom: scrubTag('json-structure') },
        { name: 'other', type: 'json', custom: scrubTag('json') },
      ]),
    )
    expect(r.untyped).toEqual([])
  })

  it('reports an unknown tag and a tag on a container', () => {
    const r = findUntypedFields(
      one([
        { name: 'a', type: 'text', custom: { scrub: 'not-a-type' } },
        { name: 'g', type: 'group', custom: scrubTag('label'), fields: [] },
      ]),
    )
    expect(paths(r)).toEqual(['things.a:unknown-tag', 'things.g:tag-on-container'])
  })

  it('reports a number, date, select or radio outside a collection that states it holds no personal data', () => {
    const fields: ConfigField[] = ['number', 'date', 'select', 'radio'].map((type) => ({ name: `f_${type}`, type }))
    expect(findUntypedFields(one(fields)).untyped).toHaveLength(4)
    const tagged = findUntypedFields(one(fields, { custom: scrubCollection('no-personal-data', 'counts only') }))
    expect(tagged.untyped).toEqual([])
  })

  it('does not let the collection statement cover a person collection', () => {
    const r = findUntypedFields(
      one([{ name: 'age', type: 'number' }, { name: 'minor', type: 'checkbox' }], {
        auth: true,
        custom: scrubCollection('no-personal-data', 'wrongly stated'),
      }),
    )
    expect(paths(r)).toEqual(['things.age:needs-tag-in-person-collection', 'things.minor:needs-tag-in-person-collection'])
  })

  it('treats a collection the host lists as a person collection like an auth collection, and the host list only adds', () => {
    const cfg = one([{ name: 'age', type: 'number' }])
    expect(findUntypedFields(cfg, { personCollections: ['things'] }).untyped).toHaveLength(1)
    expect(findUntypedFields(cfg, { personCollections: [] }).untyped).toHaveLength(1)
  })

  it('exempts the plugin flag field in a person collection', () => {
    const r = findUntypedFields(one([FLAG], { auth: true }))
    expect(r.untyped).toEqual([])
  })

  it('finds fields inside groups, arrays, blocks, named tabs, rows and unnamed tabs, with their paths', () => {
    const r = findUntypedFields(
      one([
        { name: 'g', type: 'group', fields: [{ name: 'deep', type: 'code' }] },
        { name: 'a', type: 'array', fields: [{ name: 'item', type: 'code' }] },
        { name: 'b', type: 'blocks', blocks: [{ slug: 'x', fields: [{ name: 'inBlock', type: 'code' }] }] },
        { type: 'row', fields: [{ name: 'inRow', type: 'code' }] },
        {
          type: 'tabs',
          tabs: [
            { name: 'named', fields: [{ name: 'inTab', type: 'code' }] },
            { fields: [{ name: 'inPlainTab', type: 'code' }] },
          ],
        },
        { type: 'collapsible', fields: [{ name: 'inCollapsible', type: 'code' }] },
      ]),
    )
    expect(r.untyped.map((u) => u.path).sort()).toEqual(
      ['a.item', 'b.inBlock', 'g.deep', 'inCollapsible', 'inPlainTab', 'inRow', 'named.inTab'].sort(),
    )
  })

  it('finds fields that sit in a localized field', () => {
    const r = findUntypedFields(one([{ name: 'l', type: 'group', localized: true, fields: [{ name: 'x', type: 'code' }] }]))
    expect(paths(r)).toEqual(['things.l.x:no-type'])
  })

  it('walks globals', () => {
    const r = findUntypedFields({ collections: [], globals: [{ slug: 'site', fields: [{ name: 'k', type: 'code' }] }] })
    expect(r.untyped).toEqual([{ kind: 'global', slug: 'site', path: 'k', fieldType: 'code', reason: 'no-type' }])
  })

  it('resolves blocks given by slug, and reports one it cannot find', () => {
    const ok = findUntypedFields({
      collections: [{ slug: 'p', fields: [{ name: 'c', type: 'blocks', blocks: ['hero'] }] }],
      blocks: [{ slug: 'hero', fields: [{ name: 'h', type: 'code' }] }],
    })
    expect(ok.untyped.map((u) => u.path)).toEqual(['c.h'])
    const missing = findUntypedFields({ collections: [{ slug: 'p', fields: [{ name: 'c', type: 'blocks', blocks: ['gone'] }] }] })
    expect(paths(missing)).toEqual(['p.c:unresolved-block'])
  })

  it('does not judge a number id, which holds no text', () => {
    expect(findUntypedFields(one([{ name: 'id', type: 'number' }])).untyped).toEqual([])
  })

  it('refuses a collection whose custom id is text, since the id lives in _id and links', () => {
    const r = findUntypedFields(one([{ name: 'id', type: 'text', custom: scrubTag('label') }, { name: 'x', type: 'text', custom: scrubTag('label') }]))
    expect(paths(r)).toEqual(['things.id:custom-text-id'])
    expect(isCovered(r)).toBe(false)
    expect(paths(findUntypedFields(one([{ name: 'id', type: 'email' }])))).toEqual(['things.id:custom-text-id'])
  })

  it('reports a field with no name and one with an unsafe name', () => {
    const r = findUntypedFields(one([{ type: 'text' }, { name: '__proto__', type: 'text' }]))
    expect(paths(r)).toEqual(['things.(text):unnamed-field', 'things.__proto__:unsafe-name'])
  })

  it('does not judge the keys the database and Payload add', () => {
    const r = findUntypedFields(
      one([
        { name: 'createdAt', type: 'date' },
        { name: 'updatedAt', type: 'date' },
        { name: 'id', type: 'number' },
        { name: 'rows', type: 'array', fields: [{ name: 'id', type: 'text' }, { name: 'x', type: 'text', custom: scrubTag('label') }] },
      ]),
    )
    expect(r.untyped).toEqual([])
  })

  it('does not judge auth and upload system fields, and still judges the host fields beside them', () => {
    const r = findUntypedFields(
      one(
        [
          { name: 'hash', type: 'text' },
          { name: 'salt', type: 'text' },
          { name: 'loginAttempts', type: 'number' },
          { name: 'filesize', type: 'number' },
          { name: 'focalX', type: 'number' },
          { name: 'extra', type: 'code' },
        ],
        { auth: true, upload: true },
      ),
    )
    expect(paths(r)).toEqual(['things.extra:no-type'])
  })

  it('treats a latitude and longitude number pair as coordinates, and a lone one as untyped', () => {
    const pair = findUntypedFields(one([{ name: 'lat', type: 'number' }, { name: 'lng', type: 'number' }]))
    expect(pair.untyped).toEqual([])
    const lone = findUntypedFields(one([{ name: 'latitude', type: 'number' }]))
    expect(lone.untyped).toHaveLength(1)
    const plan = buildPlan(one([{ name: 'lat', type: 'number' }, { name: 'lng', type: 'number' }]))
    const nodes = plan.targets[0]?.level.nodes ?? []
    expect(nodes.map((n) => (n.kind === 'leaf' ? `${n.axis}:${n.resolved.type}:${n.resolved.rule}` : ''))).toEqual([
      'lat:geo-point:coarse',
      'lon:geo-point:coarse',
    ])
  })

  it('stops on an untagged text field only in strict mode, and notes the default otherwise', () => {
    const cfg = one([{ name: 'note', type: 'text' }])
    expect(findUntypedFields(cfg).untyped).toEqual([])
    expect(buildPlan(cfg).info.fellToDefault).toEqual(['things.note'])
    expect(paths(findUntypedFields(cfg, { strictText: true }))).toEqual(['things.note:strict-text'])
  })

  it('lists overrides, refused overrides and collection statements for the report', () => {
    const plan = buildPlan(
      one(
        [
          { name: 'a', type: 'text', custom: { ...scrubTag('label'), ...scrubOverride('drop', 'not needed on test') } },
          { name: 'tok', type: 'text', custom: { ...scrubTag('secret'), ...scrubOverride('keep', 'wanted') } },
        ],
        { custom: scrubCollection('public', 'files are public') },
      ),
    )
    expect(plan.info.overrides).toEqual([{ at: 'things.a', rule: 'drop', reason: 'not needed on test' }])
    expect(plan.info.overridesRefused).toEqual(['things.tok'])
    expect(plan.info.statements).toEqual([{ slug: 'things', kind: 'public', reason: 'files are public' }])
  })

  it('reports an override that needs a faker the type lacks', () => {
    const r = findUntypedFields(one([{ name: 'a', type: 'text', custom: { ...scrubTag('label'), ...scrubOverride('fake', 'x') } }]))
    expect(paths(r)).toEqual(['things.a:invalid-override'])
  })

  describe('declared tags and overrides', () => {
    it('reports one whose path is gone', () => {
      const cfg = makeConfig()
      const r = findUntypedFields(cfg, { subject: SUBJECT, declaredPaths: ['people.name', 'orders.lines.note', 'people.oldField'] })
      expect(r.stale).toEqual(['people.oldField'])
      expect(isCovered(r)).toBe(false)
    })
  })

  describe('person links', () => {
    it('fails on a relationship to a person collection that subject does not list', () => {
      const r = findUntypedFields(makeConfig(), { subject: { orders: ['customer'], notes: ['author'] } })
      expect(r.missingSubject).toEqual([{ slug: 'notes', path: 'reviewers', persons: ['people'] }])
    })

    it('fails on every link when no subject map is given', () => {
      const r = findUntypedFields(makeConfig())
      expect(r.missingSubject.map((m) => `${m.slug}.${m.path}`).sort()).toEqual(['notes.author', 'notes.reviewers', 'orders.customer'])
    })

    it('counts a link that sits inside an array or a group', () => {
      const cfg: ScrubConfigInput = {
        collections: [
          { slug: 'people', auth: true, fields: [] },
          {
            slug: 'teams',
            fields: [
              { name: 'members', type: 'array', fields: [{ name: 'who', type: 'relationship', relationTo: 'people' }] },
              { name: 'meta', type: 'group', fields: [{ name: 'lead', type: 'upload', relationTo: ['people'] }] },
            ],
          },
        ],
      }
      expect(findUntypedFields(cfg).missingSubject.map((m) => m.path)).toEqual(['members.who', 'meta.lead'])
      expect(isCovered(findUntypedFields(cfg, { subject: { teams: ['members.who', 'meta.lead'] } }))).toBe(true)
    })

    it('ignores relationships to collections that are not about people', () => {
      const r = findUntypedFields({
        collections: [
          { slug: 'people', auth: true, fields: [] },
          { slug: 'tags', fields: [] },
          { slug: 'posts', fields: [{ name: 'tag', type: 'relationship', relationTo: 'tags' }] },
        ],
      })
      expect(r.missingSubject).toEqual([])
    })

    it('rejects subject entries that name nothing, or a link to no person', () => {
      const r = findUntypedFields(makeConfig(), {
        subject: { ...SUBJECT, ghosts: ['x'], orders: ['customer', 'nope'], pages: ['title'], media: [] },
      })
      expect(r.invalidSubject).toEqual([
        { slug: 'orders', path: 'nope', reason: 'not-a-person-link' },
        { slug: 'ghosts', path: 'x', reason: 'unknown-owner' },
        { slug: 'pages', path: 'title', reason: 'not-a-person-link' },
      ])
      const notPerson = findUntypedFields(
        {
          collections: [
            { slug: 'people', auth: true, fields: [] },
            { slug: 'tags', fields: [] },
            { slug: 'posts', fields: [{ name: 'tag', type: 'relationship', relationTo: 'tags' }] },
          ],
        },
        { subject: { posts: ['tag'] } },
      )
      expect(notPerson.invalidSubject).toEqual([{ slug: 'posts', path: 'tag', reason: 'not-a-person-link' }])
    })
  })

  describe('staff links', () => {
    it('covers a link listed under staff, and still fails one listed nowhere', () => {
      const covered = findUntypedFields(makeConfig(), { subject: { orders: ['customer'], notes: ['author'] }, staff: { notes: ['reviewers'] } })
      expect(covered).toEqual({ untyped: [], stale: [], missingSubject: [], invalidSubject: [] })
      const open = findUntypedFields(makeConfig(), { subject: { orders: ['customer'] }, staff: { notes: ['reviewers'] } })
      expect(open.missingSubject).toEqual([{ slug: 'notes', path: 'author', persons: ['people'] }])
    })

    it('changes nothing when staff is left out or empty', () => {
      const plain = findUntypedFields(makeConfig(), { subject: SUBJECT })
      expect(findUntypedFields(makeConfig(), { subject: SUBJECT, staff: {} })).toEqual(plain)
      expect(buildPlan(makeConfig(), { subject: SUBJECT, staff: {} }).missingSubject).toEqual([])
    })

    it('rejects staff entries that name nothing, a link to no person, or a path also listed as a subject', () => {
      const r = findUntypedFields(makeConfig(), {
        subject: SUBJECT,
        staff: { ghosts: ['x'], orders: ['nope'], pages: ['title'], notes: ['reviewers'] },
      })
      expect(r.invalidSubject).toEqual([
        { slug: 'ghosts', path: 'x', reason: 'unknown-owner' },
        { slug: 'orders', path: 'nope', reason: 'not-a-person-link' },
        { slug: 'pages', path: 'title', reason: 'not-a-person-link' },
        { slug: 'notes', path: 'reviewers', reason: 'subject-and-staff' },
      ])
      expect(isCovered(r)).toBe(false)
    })
  })

  describe('maps that inherit entries', () => {
    const inherit = (own: Record<string, string[]>, base: Record<string, string[]>) => Object.assign(Object.create(base), own) as Record<string, string[]>

    it('does not count an inherited staff entry as coverage', () => {
      const staff = inherit({}, { notes: ['reviewers'] })
      const r = findUntypedFields(makeConfig(), { subject: { orders: ['customer'], notes: ['author'] }, staff })
      expect(r.missingSubject).toEqual([{ slug: 'notes', path: 'reviewers', persons: ['people'] }])
      expect(isCovered(r)).toBe(false)
    })

    it('does not count an inherited subject entry as coverage', () => {
      const subject = inherit({ orders: ['customer'] }, { notes: ['author'] })
      const r = findUntypedFields(makeConfig(), { subject, staff: { notes: ['reviewers'] } })
      expect(r.missingSubject).toEqual([{ slug: 'notes', path: 'author', persons: ['people'] }])
    })

    it('does not hide an overlap that sits in an inherited map', () => {
      const staff = inherit({}, { notes: ['reviewers'] })
      const r = findUntypedFields(makeConfig(), { subject: { ...SUBJECT, notes: ['author', 'reviewers'] }, staff })
      expect(r.invalidSubject).toEqual([])
      expect(r.missingSubject).toEqual([])
      // The same overlap in own entries still fails.
      const own = findUntypedFields(makeConfig(), { subject: { ...SUBJECT, notes: ['author', 'reviewers'] }, staff: { notes: ['reviewers'] } })
      expect(own.invalidSubject).toEqual([{ slug: 'notes', path: 'reviewers', reason: 'subject-and-staff' }])
    })

    it('does not run the owner and person-link checks on inherited entries', () => {
      const staff = inherit({}, { ghosts: ['x'], orders: ['nope'] })
      const r = findUntypedFields(makeConfig(), { subject: SUBJECT, staff })
      expect(r.invalidSubject).toEqual([])
    })

    it('treats a plain map as before', () => {
      const r = findUntypedFields(makeConfig(), { subject: { orders: ['customer'], notes: ['author'] }, staff: { notes: ['reviewers'] } })
      expect(r).toEqual({ untyped: [], stale: [], missingSubject: [], invalidSubject: [] })
    })
  })

  describe('Payload collections and the host drop list', () => {
    it('does not walk Payload own collections', () => {
      const r = findUntypedFields({
        collections: [
          { slug: 'payload-preferences', fields: [{ name: 'value', type: 'json' }] },
          { slug: 'payload-jobs', fields: [{ name: 'input', type: 'json' }] },
          { slug: 'payload-locked-documents', fields: [{ name: 'document', type: 'relationship', relationTo: ['x'] }] },
          { slug: 'payload-migrations', fields: [{ name: 'batch', type: 'number' }] },
        ],
      })
      expect(r.untyped).toEqual([])
    })

    it('does not walk a collection the host lists as dropped', () => {
      const cfg: ScrubConfigInput = { collections: [{ slug: 'hooks', dbName: 'hook_rows', fields: [{ name: 'url', type: 'json' }] }] }
      expect(findUntypedFields(cfg).untyped).toHaveLength(1)
      expect(findUntypedFields(cfg, { dropCollections: ['hooks'] }).untyped).toEqual([])
      expect(findUntypedFields(cfg, { dropCollections: ['hook_rows'] }).untyped).toEqual([])
    })
  })

  it('refuses a config with a repeated slug or stored name', () => {
    expect(() => buildPlan({ collections: [{ slug: 'a', fields: [] }, { slug: 'a', fields: [] }] })).toThrow(ScrubConfigError)
    expect(() => buildPlan({ collections: [{ slug: 'a', fields: [] }, { slug: 'b', dbName: 'a', fields: [] }] })).toThrow(ScrubConfigError)
    expect(() => buildPlan({ collections: [{ slug: 'globals', fields: [] }] })).toThrow(ScrubConfigError)
  })

  it('keeps the person fixture covered when the flag field is present', () => {
    const r = findUntypedFields({ collections: [{ slug: 'people', auth: true, fields: PERSON_FIELDS }, { slug: 'media', upload: true, fields: [] }] })
    expect(r.untyped).toEqual([])
  })
})
