import { describe, expect, it } from 'vitest'
import {
  DATA_TYPES,
  DATA_TYPE_RULES,
  ScrubConfigError,
  defaultFor,
  readCollectionTag,
  resolveField,
  scrubCollection,
  scrubOverride,
  scrubTag,
} from '../src/index.js'

const person = { personCollection: true, noPersonalData: false }
const other = { personCollection: false, noPersonalData: false }
const quiet = { personCollection: false, noPersonalData: true }

describe('data types', () => {
  it('gives every data type exactly one rule', () => {
    for (const t of DATA_TYPES) expect(typeof DATA_TYPE_RULES[t]).toBe('string')
    expect(DATA_TYPE_RULES.email).toBe('fake')
    expect(DATA_TYPE_RULES['postal-code']).toBe('coarse')
    expect(DATA_TYPE_RULES['free-text']).toBe('text')
    expect(DATA_TYPE_RULES.secret).toBe('drop')
    expect(DATA_TYPE_RULES.json).toBe('drop')
  })

  it('treats a Payload field type it does not know as having no default', () => {
    expect(defaultFor('somePluginField')).toEqual({ kind: 'none' })
    expect(defaultFor('constructor')).toEqual({ kind: 'none' })
    expect(defaultFor('__proto__')).toEqual({ kind: 'none' })
  })
})

describe('tag helpers', () => {
  it('spells a tag', () => {
    expect(scrubTag('email')).toEqual({ scrub: 'email' })
  })

  it('refuses an unknown data type', () => {
    expect(() => scrubTag('emial' as never)).toThrow(ScrubConfigError)
    expect(() => scrubTag('constructor' as never)).toThrow(ScrubConfigError)
  })

  it('requires a reason on an override', () => {
    expect(scrubOverride('keep', ' a plain label ')).toEqual({ scrubOverride: { rule: 'keep', reason: 'a plain label' } })
    expect(() => scrubOverride('keep', '')).toThrow(ScrubConfigError)
    expect(() => scrubOverride('keep', '   ')).toThrow(ScrubConfigError)
    expect(() => scrubOverride('nope' as never, 'why')).toThrow(ScrubConfigError)
  })

  it('requires a kind and a reason on a collection statement', () => {
    const tag = scrubCollection('no-personal-data', 'only product codes')
    expect(readCollectionTag(tag)).toEqual({ kind: 'no-personal-data', reason: 'only product codes' })
    expect(() => scrubCollection('no-personal-data', '')).toThrow(ScrubConfigError)
    expect(() => scrubCollection('other' as never, 'why')).toThrow(ScrubConfigError)
  })

  it('reads a malformed collection statement as no statement', () => {
    expect(readCollectionTag(undefined)).toBeUndefined()
    expect(readCollectionTag({ scrubCollection: { kind: 'no-personal-data' } })).toBeUndefined()
    expect(readCollectionTag({ scrubCollection: { kind: 'bogus', reason: 'x' } })).toBeUndefined()
  })
})

describe('resolveField: defaults from the Payload type', () => {
  it('maps the typed defaults', () => {
    expect(resolveField({ type: 'email' }, other)).toMatchObject({ status: 'typed', type: 'email', rule: 'fake' })
    expect(resolveField({ type: 'textarea' }, other)).toMatchObject({ type: 'free-text', rule: 'text' })
    expect(resolveField({ type: 'richText' }, other)).toMatchObject({ type: 'free-text', rule: 'text' })
    expect(resolveField({ type: 'point' }, other)).toMatchObject({ type: 'geo-point', rule: 'coarse' })
    expect(resolveField({ type: 'upload' }, other)).toMatchObject({ type: 'upload', rule: 'placeholder' })
  })

  it('keeps relationship and join', () => {
    expect(resolveField({ type: 'relationship' }, person)).toMatchObject({ status: 'typed', rule: 'keep' })
    expect(resolveField({ type: 'join' }, other)).toMatchObject({ status: 'typed', rule: 'keep' })
  })

  it('treats containers as containers', () => {
    for (const type of ['group', 'array', 'blocks', 'tabs', 'row', 'collapsible', 'ui']) {
      expect(resolveField({ type }, person)).toEqual({ status: 'container' })
    }
  })

  it('scrubs an untagged text field as free text and marks it as a default', () => {
    expect(resolveField({ type: 'text' }, other)).toMatchObject({
      type: 'free-text',
      rule: 'text',
      fellToDefault: true,
    })
  })

  it('stops on an untagged text field when strictText is on', () => {
    expect(resolveField({ type: 'text' }, { ...other, strictText: true })).toEqual({
      status: 'untyped',
      reason: 'strict-text',
    })
    expect(resolveField({ type: 'text', custom: scrubTag('label') }, { ...other, strictText: true })).toMatchObject({
      status: 'typed',
      rule: 'keep',
    })
  })
})

describe('resolveField: refusals that fail closed', () => {
  it('has no type for an untagged code or json field', () => {
    expect(resolveField({ type: 'code' }, other)).toEqual({ status: 'untyped', reason: 'no-type' })
    expect(resolveField({ type: 'json' }, other)).toEqual({ status: 'untyped', reason: 'no-type' })
  })

  it('has no type for a field type it does not list', () => {
    expect(resolveField({ type: 'madeUp' }, other)).toEqual({ status: 'untyped', reason: 'unknown-field-type' })
  })

  it('refuses an unknown tag instead of ignoring it', () => {
    expect(resolveField({ type: 'text', custom: { scrub: 'emial' } }, other)).toEqual({
      status: 'untyped',
      reason: 'unknown-tag',
    })
    expect(resolveField({ type: 'text', custom: { scrub: 'toString' } }, other)).toEqual({
      status: 'untyped',
      reason: 'unknown-tag',
    })
  })

  it('refuses a tag on a container', () => {
    expect(resolveField({ type: 'group', custom: scrubTag('label') }, other)).toEqual({
      status: 'untyped',
      reason: 'tag-on-container',
    })
  })

  it('never defaults number, date, select or radio to keep on its own', () => {
    for (const type of ['number', 'date', 'select', 'radio']) {
      expect(resolveField({ type }, other)).toEqual({ status: 'untyped', reason: 'needs-tag-or-collection-statement' })
      expect(resolveField({ type }, person)).toEqual({ status: 'untyped', reason: 'needs-tag-in-person-collection' })
    }
  })

  it('keeps those four inside a collection stated to hold no personal data', () => {
    for (const type of ['number', 'date', 'select', 'radio']) {
      expect(resolveField({ type }, quiet)).toMatchObject({ status: 'typed', rule: 'keep', source: 'collection' })
    }
  })

  it('does not let the no-personal-data statement open a person collection', () => {
    const both = { personCollection: true, noPersonalData: true }
    expect(resolveField({ type: 'number' }, both)).toEqual({
      status: 'untyped',
      reason: 'needs-tag-in-person-collection',
    })
    expect(resolveField({ type: 'checkbox' }, both)).toEqual({
      status: 'untyped',
      reason: 'needs-tag-in-person-collection',
    })
  })

  it('needs a tag on a checkbox in a person collection, except the plugin flag field', () => {
    expect(resolveField({ type: 'checkbox' }, person)).toEqual({
      status: 'untyped',
      reason: 'needs-tag-in-person-collection',
    })
    expect(resolveField({ type: 'checkbox' }, { ...person, isFlagField: true })).toMatchObject({ rule: 'keep' })
    expect(resolveField({ type: 'checkbox', custom: scrubTag('label') }, person)).toMatchObject({ rule: 'keep' })
    expect(resolveField({ type: 'checkbox' }, other)).toMatchObject({ rule: 'keep' })
  })

  it('has no type for an untagged json field even with a no-personal-data collection', () => {
    expect(resolveField({ type: 'json' }, quiet)).toEqual({ status: 'untyped', reason: 'no-type' })
  })
})

describe('resolveField: own properties only', () => {
  it('ignores a tag or override that sits on the prototype chain', () => {
    const inheritedTag = Object.create({ scrub: 'email' })
    expect(resolveField({ type: 'text', custom: inheritedTag }, other)).toMatchObject({
      type: 'free-text',
      fellToDefault: true,
    })
    const inheritedOverride = Object.create({ scrubOverride: { rule: 'keep', reason: 'inherited' } })
    const result = resolveField({ type: 'text', custom: inheritedOverride }, other)
    expect(result).toMatchObject({ rule: 'text' })
    expect(result).not.toHaveProperty('override')
  })

  it('ignores an inherited tag on a container and on a number field', () => {
    const inherited = Object.create({ scrub: 'label' })
    expect(resolveField({ type: 'group', custom: inherited }, other)).toEqual({ status: 'container' })
    expect(resolveField({ type: 'number', custom: inherited }, other)).toEqual({
      status: 'untyped',
      reason: 'needs-tag-or-collection-statement',
    })
  })

  it('ignores an inherited collection statement', () => {
    const inherited = Object.create({ scrubCollection: { kind: 'no-personal-data', reason: 'x' } })
    expect(readCollectionTag(inherited)).toBeUndefined()
    expect(readCollectionTag(scrubCollection('public', 'files are public'))).toEqual({
      kind: 'public',
      reason: 'files are public',
    })
    expect(readCollectionTag('text')).toBeUndefined()
    expect(readCollectionTag({ scrubCollection: 'public' })).toBeUndefined()
  })

  it('still reads an own tag', () => {
    expect(resolveField({ type: 'text', custom: { scrub: 'label' } }, other)).toMatchObject({ type: 'label' })
  })
})

describe('resolveField: tags and overrides', () => {
  it('lets a tag set the type of a number field', () => {
    expect(resolveField({ type: 'number', custom: scrubTag('label') }, person)).toMatchObject({
      type: 'label',
      rule: 'keep',
      source: 'tag',
    })
  })

  it('lets a json field be tagged json-structure', () => {
    expect(resolveField({ type: 'json', custom: scrubTag('json-structure') }, other)).toMatchObject({
      type: 'json-structure',
      rule: 'structure',
    })
  })

  it('applies an override and records it', () => {
    const custom = { ...scrubTag('free-text'), ...scrubOverride('keep', 'public note') }
    expect(resolveField({ type: 'text', custom }, other)).toMatchObject({
      rule: 'keep',
      override: { rule: 'keep', reason: 'public note' },
    })
  })

  it('ignores an override on a secret and says so', () => {
    const custom = { ...scrubTag('secret'), ...scrubOverride('keep', 'we need it') }
    const result = resolveField({ type: 'text', custom }, other)
    expect(result).toMatchObject({ type: 'secret', rule: 'drop', overrideRefused: true })
    expect(result).not.toHaveProperty('override')
  })

  it('refuses an override whose rule needs a faker the type does not have', () => {
    const custom = { ...scrubTag('label'), ...scrubOverride('fake', 'why') }
    expect(resolveField({ type: 'text', custom }, other)).toEqual({ status: 'untyped', reason: 'invalid-override' })
    const custom2 = { ...scrubTag('email'), ...scrubOverride('coarse', 'why') }
    expect(resolveField({ type: 'text', custom: custom2 }, other)).toEqual({
      status: 'untyped',
      reason: 'invalid-override',
    })
  })

  it('refuses a hand-written override with no reason', () => {
    const custom = { scrub: 'label', scrubOverride: { rule: 'drop', reason: '' } }
    expect(resolveField({ type: 'text', custom }, other)).toEqual({ status: 'untyped', reason: 'invalid-override' })
    expect(resolveField({ type: 'text', custom: { scrubOverride: 'keep' } }, other)).toEqual({
      status: 'untyped',
      reason: 'invalid-override',
    })
  })

  it('allows an override to drop anything', () => {
    const custom = { ...scrubTag('label'), ...scrubOverride('drop', 'internal only') }
    expect(resolveField({ type: 'text', custom }, other)).toMatchObject({ rule: 'drop' })
  })
})
