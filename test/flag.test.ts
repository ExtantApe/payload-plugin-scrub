import { describe, expect, it, vi } from 'vitest'
import { ScrubConfigError, evaluateEligibility, flagField } from '../src/index.js'
import { mergeRecord } from '../src/flag.js'

type Doc = { role?: string; adult?: boolean }
const allow = () => true
const eligible = (doc: Doc) => doc.adult === true
// A reader that returns the made-up record under the requested id, as a database would.
const stored = (doc: Doc | null | undefined, id: string | number = '1') => async () =>
  doc === null || doc === undefined ? doc : { id, ...doc }

describe('flag field', () => {
  it('is an unflagged checkbox with the default name and label', () => {
    const f = flagField({ access: allow, collection: 'people' })
    expect(f).toMatchObject({
      name: 'keepReal',
      type: 'checkbox',
      label: 'Keep my real data on test copies',
      defaultValue: false,
      custom: { scrubFlag: true },
    })
    expect(f.admin).toMatchObject({ readOnly: false, disableListColumn: false, disableListFilter: false })
  })

  it('uses the host access function for create and update, with no role names of its own', () => {
    const f = flagField({ access: () => true, collection: 'people' })
    expect(typeof f.access.create).toBe('function')
    expect(typeof f.access.update).toBe('function')
    expect(JSON.stringify(f)).not.toMatch(/admin-role|owner|staff/i)
  })

  it('can be made read-only and renamed', () => {
    const f = flagField({ access: allow, collection: 'people', name: 'keepForTests', label: 'Keep', readOnly: true })
    expect(f.name).toBe('keepForTests')
    expect(f.label).toBe('Keep')
    expect(f.admin.readOnly).toBe(true)
  })
})

describe('building the field', () => {
  it('refuses a missing access', () => {
    expect(() => flagField({ collection: 'people' } as never)).toThrow(/access is required/)
    expect(() => flagField(undefined as never)).toThrow()
  })

  it('refuses an access that is not a function', () => {
    for (const bad of [true, 'admin', {}, { update: allow }, null, 1]) {
      expect(() => flagField({ access: bad as never, collection: 'people' })).toThrow(ScrubConfigError)
    }
  })

  it('grants access only on an exact true', async () => {
    for (const [answer, expected] of [
      [true, true],
      ['yes', false],
      [1, false],
      [{}, false],
      [undefined, false],
      [null, false],
      [false, false],
    ] as const) {
      const f = flagField({ access: () => answer as never, collection: 'people' })
      expect(await f.access.update({})).toBe(expected)
      expect(await f.access.create({})).toBe(expected)
      const asyncField = flagField({ access: async () => answer as never, collection: 'people' })
      expect(await asyncField.access.update({})).toBe(expected)
    }
  })

  it('denies when the access function throws, and passes it the arguments', async () => {
    const f = flagField({
      access: () => {
        throw new Error('boom')
      },
      collection: 'people',
    })
    expect(await f.access.update({})).toBe(false)
    const seen = vi.fn(() => true)
    await flagField({ access: seen, collection: 'people' }).access.update({ req: 1 })
    expect(seen).toHaveBeenCalledWith({ req: 1 })
  })

  it('accepts a function access, sync or async', () => {
    expect(() => flagField({ access: () => false, collection: 'people' })).not.toThrow()
    expect(() => flagField({ access: async () => true, collection: 'people' })).not.toThrow()
  })

  it('refuses names that are unusable or reach the prototype', () => {
    for (const name of ['keep real', '', '__proto__', 'constructor', 'prototype', '1abc']) {
      expect(() => flagField({ access: allow, collection: 'people', name })).toThrow(ScrubConfigError)
    }
  })

  it('refuses a non-function option', () => {
    expect(() => flagField({ access: allow, collection: 'people', isEligible: true as never })).toThrow(ScrubConfigError)
    expect(() => flagField({ access: allow, collection: 'people', onFlagChange: 'x' as never })).toThrow(ScrubConfigError)
    expect(() => flagField({ access: allow, collection: 'people', readRecord: 'x' as never })).toThrow(ScrubConfigError)
  })

  it('needs a way to read the stored record', () => {
    expect(() => flagField({ access: allow })).toThrow(/readRecord/)
    expect(() => flagField({ access: allow, collection: '' })).toThrow(/readRecord/)
    expect(() => flagField({ access: allow, readRecord: stored({}) })).not.toThrow()
  })
})

describe('eligibility', () => {
  it('answers no unless the function returns exactly true', () => {
    expect(evaluateEligibility(undefined, {})).toBe(false)
    expect(evaluateEligibility(() => true, {})).toBe(true)
    expect(evaluateEligibility(() => false, {})).toBe(false)
    expect(evaluateEligibility((() => 'yes') as never, {})).toBe(false)
    expect(evaluateEligibility((() => 1) as never, {})).toBe(false)
    expect(evaluateEligibility((() => undefined) as never, {})).toBe(false)
    expect(
      evaluateEligibility(() => {
        throw new Error('boom')
      }, {}),
    ).toBe(false)
  })
})

describe('validate', () => {
  const make = (doc: Doc | null | undefined) => flagField<Doc>({ access: allow, isEligible: eligible, readRecord: stored(doc) })

  it('always allows leaving the flag off', async () => {
    const { validate } = make({})
    expect(await validate(false, { id: '1' })).toBe(true)
    expect(await validate(undefined, {})).toBe(true)
    expect(await validate(null, {})).toBe(true)
  })

  it('allows the flag when the stored record is eligible', async () => {
    expect(await make({ adult: true }).validate(true, { id: '1' })).toBe(true)
  })

  it('refuses when the stored record is not eligible, whatever the request data says', async () => {
    const { validate } = make({ adult: false })
    const claim = { adult: true, keepReal: true }
    expect(await validate(true, { id: '1', data: claim, siblingData: claim })).toEqual(
      expect.stringContaining('cannot be kept real'),
    )
  })

  it('refuses when the request data is empty and the stored record is not eligible', async () => {
    expect(await make({}).validate(true, { id: '1', data: {} })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses when the stored record is eligible only in the request data and not on file', async () => {
    const check = vi.fn(eligible)
    const f = flagField<Doc>({ access: allow, isEligible: check, readRecord: stored({ adult: false }) })
    await f.validate(true, { id: '1', data: { adult: true } })
    expect(check).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledWith({ id: '1', adult: false })
  })

  it('refuses when the record cannot be read', async () => {
    for (const doc of [null, undefined]) {
      expect(await make(doc).validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
    }
    const throws = flagField<Doc>({
      access: allow,
      isEligible: () => true,
      readRecord: () => {
        throw new Error('db down')
      },
    })
    expect(await throws.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
    const rejects = flagField<Doc>({
      access: allow,
      isEligible: () => true,
      readRecord: async () => {
        throw new Error('db down')
      },
    })
    expect(await rejects.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses an update that makes the record ineligible while turning the flag on', async () => {
    const { validate } = make({ adult: true })
    const update = { adult: false, keepReal: true }
    expect(await validate(true, { id: '1', data: update, siblingData: update })).toEqual(
      expect.stringContaining('cannot be kept real'),
    )
  })

  it('accepts when the stored record and the merged result are both eligible', async () => {
    const { validate } = make({ adult: true })
    expect(await validate(true, { id: '1', data: { keepReal: true } })).toBe(true)
    expect(await validate(true, { id: '1', data: { adult: true, keepReal: true, role: 'member' } })).toBe(true)
    expect(await validate(true, { id: '1' })).toBe(true)
    expect(await validate(true, { id: '1', data: null })).toBe(true)
  })

  it('refuses when the stored record is not eligible even if the update would make it so', async () => {
    const { validate } = make({ adult: false })
    expect(await validate(true, { id: '1', data: { adult: true, keepReal: true } })).toEqual(
      expect.stringContaining('cannot be kept real'),
    )
  })

  describe('nested groups', () => {
    type Nested = { profile?: { a?: boolean; b?: boolean; list?: number[] } }
    const check = (d: Nested) => d.profile?.a === true && d.profile?.b === true
    const build = (doc: Nested) => flagField<Nested>({ access: allow, isEligible: check, readRecord: async () => ({ id: '1', ...doc }) })
    const refused = expect.stringContaining('cannot be kept real')

    it('keeps the rest of a stored group when a save sends part of it', async () => {
      const { validate } = build({ profile: { a: true, b: true } })
      expect(await validate(true, { id: '1', data: { profile: { a: true } } })).toBe(true)
    })

    it('refuses when the part sent, joined to the stored group, makes the record ineligible', async () => {
      // Eligible unless both fields are set. The part sent looks fine on its own: only the merge shows both set.
      const bothSet = (d: Nested) => !(d.profile?.a === true && d.profile?.b === true)
      const { validate } = flagField<Nested>({ access: allow, isEligible: bothSet, readRecord: async () => ({ id: '1', profile: { a: true, b: false } }) })
      expect(await validate(true, { id: '1', data: { profile: { b: true } } })).toEqual(refused)
      expect(await validate(true, { id: '1', data: { profile: { b: false } } })).toBe(true)
    })

    it('refuses a stored record that is ineligible, even if the part sent fixes one field', async () => {
      const { validate } = build({ profile: { a: false, b: true } })
      expect(await validate(true, { id: '1', data: { profile: { a: true } } })).toEqual(refused)
    })

    it('replaces arrays and leaves its inputs unchanged', () => {
      const record = { profile: { a: true, b: true, list: [1, 2, 3] } }
      const incoming = { profile: { list: [9] } }
      expect(mergeRecord(record, incoming)).toEqual({ profile: { a: true, b: true, list: [9] } })
      expect(record.profile.list).toEqual([1, 2, 3])
      expect(incoming).toEqual({ profile: { list: [9] } })
    })

    it('ignores prototype keys in the incoming data', async () => {
      const incoming = JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"profile":{"__proto__":{"polluted":true}}}')
      const merged = mergeRecord({ profile: { a: true } }, incoming)
      expect(({} as Record<string, unknown>).polluted).toBeUndefined()
      expect(Object.keys(merged)).toEqual(['profile'])
      expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
      expect(Object.getPrototypeOf(merged.profile)).toBe(Object.prototype)
      expect(Object.keys(merged.profile as object)).toEqual(['a'])
      const { validate } = build({ profile: { a: true, b: true } })
      expect(await validate(true, { id: '1', data: incoming })).toBe(true)
    })
  })

  it('refuses a reader result that is empty, an array, not an object or the wrong record', async () => {
    const results: unknown[] = [{}, [], [{ id: '1', adult: true }], 'text', 7, true, { id: '2', adult: true }, { adult: true }, { id: null, adult: true }, { id: {}, adult: true }]
    for (const result of results) {
      const f = flagField<Doc>({ access: allow, isEligible: () => true, readRecord: async () => result as never })
      expect(await f.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
    }
  })

  it('matches the record id as text, so a number and its string agree', async () => {
    const f = flagField<Doc>({ access: allow, isEligible: eligible, readRecord: async () => ({ id: 7, adult: true }) })
    expect(await f.validate(true, { id: '7' })).toBe(true)
    expect(await f.validate(true, { id: 8 })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses a new record, since nothing is stored yet', async () => {
    const reader = vi.fn(async () => ({ adult: true }))
    const f = flagField<Doc>({ access: allow, isEligible: eligible, readRecord: reader })
    for (const id of [undefined, null, '', {}]) {
      expect(await f.validate(true, { id: id as never, data: { adult: true } })).toEqual(
        expect.stringContaining('cannot be kept real'),
      )
    }
    expect(reader).not.toHaveBeenCalled()
  })

  it('refuses when no isEligible was given', async () => {
    const f = flagField<Doc>({ access: allow, readRecord: stored({ adult: true }) })
    expect(await f.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses when isEligible throws or answers with something other than true', async () => {
    const throws = flagField<Doc>({
      access: allow,
      readRecord: stored({}),
      isEligible: () => {
        throw new Error('boom')
      },
    })
    expect(await throws.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
    const truthy = flagField<Doc>({ access: allow, readRecord: stored({}), isEligible: (() => 'yes') as never })
    expect(await truthy.validate(true, { id: '1' })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses a value that is only truthy', async () => {
    expect(await make({ adult: true }).validate('true', { id: '1' })).toEqual(expect.stringContaining('on or off'))
  })

  it('passes the id and the request to the reader', async () => {
    const reader = vi.fn(async () => ({ adult: true }))
    const f = flagField<Doc>({ access: allow, isEligible: eligible, readRecord: reader })
    const req = { marker: 1 }
    await f.validate(true, { id: 7, req })
    expect(reader).toHaveBeenCalledWith({ id: 7, req })
  })

  it('reads through req.payload.findByID when given a collection', async () => {
    const findByID = vi.fn(async () => ({ id: 'abc', adult: true }))
    const f = flagField<Doc>({ access: allow, isEligible: eligible, collection: 'people' })
    const req = { payload: { findByID } }
    expect(await f.validate(true, { id: 'abc', req })).toBe(true)
    expect(findByID).toHaveBeenCalledWith({ collection: 'people', id: 'abc', depth: 0, overrideAccess: true, req })
  })

  it('refuses with the default reader when the request carries no payload', async () => {
    const f = flagField<Doc>({ access: allow, isEligible: () => true, collection: 'people' })
    expect(await f.validate(true, { id: 'abc', req: {} })).toEqual(expect.stringContaining('cannot be kept real'))
    expect(await f.validate(true, { id: 'abc' })).toEqual(expect.stringContaining('cannot be kept real'))
  })
})

describe('onFlagChange', () => {
  const run = async (f: ReturnType<typeof flagField>, value: unknown, previousValue: unknown) => {
    const hook = f.hooks.afterChange[0]!
    return hook({ value, previousValue, data: { role: 'member' }, req: { id: 'r' } })
  }
  const make = (onFlagChange?: (c: never) => void) =>
    flagField<Doc>({ access: allow, collection: 'people', onFlagChange: onFlagChange as never })

  it('runs when the flag turns on or off, with the old and new values', async () => {
    const onFlagChange = vi.fn()
    const f = make(onFlagChange)
    await run(f, true, false)
    await run(f, false, true)
    expect(onFlagChange).toHaveBeenNthCalledWith(1, { doc: { role: 'member' }, previous: false, next: true, req: { id: 'r' } })
    expect(onFlagChange).toHaveBeenNthCalledWith(2, { doc: { role: 'member' }, previous: true, next: false, req: { id: 'r' } })
  })

  it('treats a new record set to on as a change, and a missing previous value as off', async () => {
    const onFlagChange = vi.fn()
    await run(make(onFlagChange), true, undefined)
    expect(onFlagChange).toHaveBeenCalledTimes(1)
  })

  it('does not run when nothing changed', async () => {
    const onFlagChange = vi.fn()
    const f = make(onFlagChange)
    await run(f, false, false)
    await run(f, true, true)
    await run(f, undefined, false)
    expect(onFlagChange).not.toHaveBeenCalled()
  })

  it('returns the value unchanged, and lets a failing host callback fail the save', async () => {
    const failing = make(() => {
      throw new Error('audit write failed')
    })
    expect(await run(make(), true, false)).toBe(true)
    await expect(run(failing, true, false)).rejects.toThrow('audit write failed')
  })
})
