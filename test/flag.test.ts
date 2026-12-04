import { describe, expect, it, vi } from 'vitest'
import { ScrubConfigError, evaluateEligibility, flagField } from '../src/index.js'

type Doc = { role?: string }
const adultOnly = (doc: Doc) => doc.role === 'member'

describe('flag field', () => {
  it('is an unflagged checkbox with the default name and label', () => {
    const f = flagField()
    expect(f).toMatchObject({
      name: 'keepReal',
      type: 'checkbox',
      label: 'Keep my real data on test copies',
      defaultValue: false,
      custom: { scrubFlag: true },
    })
    expect(f.admin).toMatchObject({ readOnly: false, disableListColumn: false, disableListFilter: false })
  })

  it('passes the host access object through and carries no role names', () => {
    const access = { read: () => true, update: () => false }
    expect(flagField({ access }).access).toBe(access)
    expect(flagField().access).toBeUndefined()
    expect(JSON.stringify(flagField())).not.toMatch(/admin-role|owner|staff/i)
  })

  it('can be made read-only and renamed', () => {
    const f = flagField({ name: 'keepForTests', label: 'Keep', readOnly: true })
    expect(f.name).toBe('keepForTests')
    expect(f.label).toBe('Keep')
    expect(f.admin.readOnly).toBe(true)
  })

  it('refuses a bad name or a non-function option', () => {
    expect(() => flagField({ name: 'keep real' })).toThrow(ScrubConfigError)
    expect(() => flagField({ name: '' })).toThrow(ScrubConfigError)
    expect(() => flagField({ isEligible: true as never })).toThrow(ScrubConfigError)
    expect(() => flagField({ onFlagChange: 'x' as never })).toThrow(ScrubConfigError)
  })
})

describe('eligibility', () => {
  it('fails closed', () => {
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
  it('always allows leaving the flag off', () => {
    const { validate } = flagField<Doc>()
    expect(validate(false, { data: {} })).toBe(true)
    expect(validate(undefined, { data: {} })).toBe(true)
    expect(validate(null, { data: {} })).toBe(true)
  })

  it('refuses a flag when no isEligible was given', () => {
    const { validate } = flagField<Doc>()
    expect(validate(true, { data: { role: 'member' } })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses a flag on a record that is not eligible and allows one that is', () => {
    const { validate } = flagField<Doc>({ isEligible: adultOnly })
    expect(validate(true, { data: { role: 'guest' } })).toEqual(expect.stringContaining('cannot be kept real'))
    expect(validate(true, { data: { role: 'member' } })).toBe(true)
  })

  it('refuses when isEligible throws', () => {
    const { validate } = flagField<Doc>({
      isEligible: () => {
        throw new Error('boom')
      },
    })
    expect(validate(true, { data: {} })).toEqual(expect.stringContaining('cannot be kept real'))
  })

  it('refuses a value that is only truthy', () => {
    const { validate } = flagField<Doc>({ isEligible: adultOnly })
    expect(validate('true', { data: { role: 'member' } })).toEqual(expect.stringContaining('on or off'))
  })
})

describe('onFlagChange', () => {
  const run = async (f: ReturnType<typeof flagField>, value: unknown, previousValue: unknown) => {
    const hook = f.hooks.afterChange[0]!
    return hook({ value, previousValue, data: { role: 'member' }, req: { id: 'r' } })
  }

  it('runs when the flag turns on or off, with the old and new values', async () => {
    const onFlagChange = vi.fn()
    const f = flagField<Doc>({ onFlagChange })
    await run(f, true, false)
    await run(f, false, true)
    expect(onFlagChange).toHaveBeenNthCalledWith(1, { doc: { role: 'member' }, previous: false, next: true, req: { id: 'r' } })
    expect(onFlagChange).toHaveBeenNthCalledWith(2, { doc: { role: 'member' }, previous: true, next: false, req: { id: 'r' } })
  })

  it('treats a new record set to on as a change, and a missing previous value as off', async () => {
    const onFlagChange = vi.fn()
    const f = flagField<Doc>({ onFlagChange })
    await run(f, true, undefined)
    expect(onFlagChange).toHaveBeenCalledTimes(1)
  })

  it('does not run when nothing changed', async () => {
    const onFlagChange = vi.fn()
    const f = flagField<Doc>({ onFlagChange })
    await run(f, false, false)
    await run(f, true, true)
    await run(f, undefined, false)
    expect(onFlagChange).not.toHaveBeenCalled()
  })

  it('returns the value unchanged, and lets a failing host callback fail the save', async () => {
    const f = flagField<Doc>({
      onFlagChange: () => {
        throw new Error('audit write failed')
      },
    })
    expect(await run(flagField(), true, false)).toBe(true)
    await expect(run(f, true, false)).rejects.toThrow('audit write failed')
  })
})
