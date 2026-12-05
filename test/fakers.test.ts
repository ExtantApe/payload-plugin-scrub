import { describe, expect, it } from 'vitest'
import {
  SCRUBBED_TEXT,
  ScrubConfigError,
  coarseBirthDate,
  coarseCoordinate,
  coarsePoint,
  coarsePostalCode,
  fakeEmail,
  fakeOrgName,
  fakeStreetLine,
  fakePersonName,
  fakePersonalUrl,
  fakePhone,
  fakeStreetAddress,
  fakeUniqueText,
  newRunKey,
  scrubText,
} from '../src/index.js'
import { MADE_UP_CITIES, REAL_CITIES } from '../src/fakers/words.js'

const keyA = Buffer.alloc(32, 1)
const keyB = Buffer.alloc(32, 2)

describe('seeding', () => {
  it('gives the same fake for the same input and key', () => {
    expect(fakeEmail(keyA, 'ada@example.test')).toBe(fakeEmail(keyA, 'ada@example.test'))
    expect(fakePersonName(keyA, 'Ada Test')).toBe(fakePersonName(keyA, 'Ada Test'))
  })

  it('gives a different fake under another key', () => {
    expect(fakeEmail(keyA, 'ada@example.test')).not.toBe(fakeEmail(keyB, 'ada@example.test'))
    expect(fakePersonalUrl(keyA, 'https://x.test/a')).not.toBe(fakePersonalUrl(keyB, 'https://x.test/a'))
  })

  it('makes a fresh random key each time', () => {
    const a = newRunKey()
    const b = newRunKey()
    expect(a.length).toBe(32)
    expect(a.equals(b)).toBe(false)
  })

  it('refuses a missing, short or non-buffer key', () => {
    for (const bad of [undefined, null, 'secretsecretsecret', Buffer.alloc(0), Buffer.alloc(15), Buffer.alloc(16, 1), Buffer.alloc(33, 1)]) {
      expect(() => fakeEmail(bad as never, 'a@b.test')).toThrow(ScrubConfigError)
      expect(() => coarseBirthDate(bad as never, '2001-04-17')).toThrow(ScrubConfigError)
    }
  })

  it('refuses an all-zero key, however it is built', () => {
    expect(() => fakeEmail(Buffer.alloc(32), 'a@b.test')).toThrow(/all zeros/)
    expect(() => fakePhone(Buffer.alloc(32, 0), '555')).toThrow(ScrubConfigError)
    expect(() => coarseBirthDate(Buffer.alloc(32), '2001-04-17')).toThrow(ScrubConfigError)
    expect(() => fakeEmail(Buffer.alloc(32, 1), 'a@b.test')).not.toThrow()
    const almost = Buffer.alloc(32)
    almost[31] = 1
    expect(() => fakeEmail(almost, 'a@b.test')).not.toThrow()
  })

  it('treats case, spacing and Unicode form as the same input', () => {
    expect(fakeEmail(keyA, 'ADA@example.test ')).toBe(fakeEmail(keyA, 'ada@example.test'))
    expect(fakePersonName(keyA, 'Zoé')).toBe(fakePersonName(keyA, 'Zoé'))
  })

  it('gives unrelated output from different fakers for one input', () => {
    const e = fakeEmail(keyA, 'same').split('@')[0]
    const u = fakePersonalUrl(keyA, 'same').split('/').pop()
    expect(e).not.toBe(u)
  })
})

describe('fakers', () => {
  it('fakes an email on the invalid domain, with no part of the original', () => {
    const out = fakeEmail(keyA, 'ada.lovelace@example.test')
    expect(out).toMatch(/^[0-9a-f]{24}@scrub\.invalid$/)
    expect(out).not.toContain('ada')
  })

  it('fakes names from the lists', () => {
    const name = fakePersonName(keyA, 'Ada Lovelace')
    expect(name).toMatch(/^[A-Z][a-z]+ [A-Z][A-Za-z]+$/)
    expect(name.toLowerCase()).not.toContain('lovelace')
    expect(fakeOrgName(keyA, 'Example Labs')).toMatch(/^\S+ \S+ \S+$/)
  })

  it('fakes a phone in the fictional 555-01xx range, with an extension and no service area codes', () => {
    const areas = new Set<string>()
    for (let i = 0; i < 5000; i++) {
      const out = fakePhone(keyA, `+1 202 555 ${i}`)
      expect(out).toMatch(/^\+1 [2-3]\d\d 555 01\d\d x\d{5}$/)
      areas.add(out.slice(3, 6))
    }
    // Every code in the fixed list of US geographic codes turns up, and nothing else does.
    expect(areas.size).toBe(48)
    for (const a of areas) {
      expect(Number(a)).toBeGreaterThanOrEqual(201)
      expect(Number(a)).toBeLessThanOrEqual(314)
      expect(a.slice(1)).not.toBe('11')
    }
  })

  it('collides almost never over 10,000 distinct inputs', () => {
    // About 480 million values, so about 0.1 collisions are expected by chance. The key is fixed,
    // so the count is the same on every run.
    const seen = new Set<string>()
    let collisions = 0
    for (let i = 0; i < 10_000; i++) {
      const out = fakePhone(keyA, `person-${i}`)
      if (seen.has(out)) collisions++
      seen.add(out)
    }
    expect(collisions).toBeLessThanOrEqual(1)
  })

  it('fakes the street line alone, the same as the line of a full address', () => {
    const line = fakeStreetLine(keyA, '12 Real Street')
    expect(line).toMatch(/^\d+ \S+ \S+$/)
    expect(line).not.toContain('Real')
    expect((fakeStreetAddress(keyA, '12 Real Street') as { line1: string }).line1).toBe(line)
    expect(fakeStreetLine(keyA, '12 Real Street')).toBe(line)
    expect(fakeStreetLine(keyA, '   ')).toBe('')
  })

  it('fakes a street line and a city', () => {
    const out = fakeStreetAddress(keyA, '12 Real Street')
    expect(out).toMatchObject({ line1: expect.stringMatching(/^\d+ \S+ \S+$/), city: expect.any(String) })
    expect(JSON.stringify(out)).not.toContain('Real')
  })

  it('takes the city from the real list by default', () => {
    for (let i = 0; i < 200; i++) {
      const out = fakeStreetAddress(keyA, `${i} Real Street`)
      expect(REAL_CITIES as readonly string[]).toContain((out as { city: string }).city)
    }
  })

  it('takes the city from the made-up list when asked, and never from the real list', () => {
    const real = new Set(REAL_CITIES.map((c) => c.toLowerCase()))
    for (const name of MADE_UP_CITIES) expect(real.has(name.toLowerCase())).toBe(false)
    const seen = new Set<string>()
    for (let i = 0; i < 400; i++) {
      const { city } = fakeStreetAddress(keyA, `${i} Real Street`, 'made-up') as { city: string }
      expect(MADE_UP_CITIES as readonly string[]).toContain(city)
      expect(real.has(city.toLowerCase())).toBe(false)
      seen.add(city)
    }
    expect(seen.size).toBeGreaterThan(8)
  })

  it('gives the same city for the same input and setting, and the setting leaves the street line alone', () => {
    expect(fakeStreetAddress(keyA, '1 A St', 'made-up')).toEqual(fakeStreetAddress(keyA, '1 A St', 'made-up'))
    const real = fakeStreetAddress(keyA, '1 A St') as { line1: string }
    const made = fakeStreetAddress(keyA, '1 A St', 'made-up') as { line1: string }
    expect(real.line1).toBe(made.line1)
  })

  it('refuses a city setting it does not know', () => {
    expect(() => fakeStreetAddress(keyA, '1 A St', 'fake' as never)).toThrow(ScrubConfigError)
  })

  it('keeps an empty street address empty under either city setting', () => {
    expect(fakeStreetAddress(keyA, '', 'made-up')).toBe('')
  })

  it('fakes a personal URL on the invalid domain', () => {
    expect(fakePersonalUrl(keyA, 'https://social.test/ada')).toMatch(/^https:\/\/example\.invalid\/[0-9a-f]{24}$/)
  })

  it('fakes unique text from the hash and keeps equal inputs equal', () => {
    expect(fakeUniqueText(keyA, 'ada_l')).toMatch(/^scrubbed-[0-9a-f]{24}$/)
    expect(fakeUniqueText(keyA, 'ada_l')).not.toBe(fakeUniqueText(keyA, 'ada_m'))
  })

  it('keeps an empty value empty', () => {
    expect(fakeEmail(keyA, '')).toBe('')
    expect(fakePersonName(keyA, '  ')).toBe('')
    expect(fakeStreetAddress(keyA, '')).toBe('')
    expect(scrubText('')).toBe('')
  })

  it('refuses a value that is not a string', () => {
    for (const bad of [123, null, undefined, {}, ['a@b.test']]) {
      expect(() => fakeEmail(keyA, bad as never)).toThrow(TypeError)
      expect(() => fakePersonName(keyA, bad as never)).toThrow(TypeError)
      expect(() => fakePhone(keyA, bad as never)).toThrow(TypeError)
      expect(() => scrubText(bad as never)).toThrow(TypeError)
    }
  })

  it('collides rarely over a made-up set of 2,000 addresses', () => {
    const seen = new Set<string>()
    for (let i = 0; i < 2000; i++) seen.add(fakeEmail(keyA, `user${i}@example.test`))
    expect(seen.size).toBe(2000)
  })
})

describe('text rule', () => {
  it('records only whether the field was empty', () => {
    expect(scrubText('Call me at the shop')).toBe(SCRUBBED_TEXT)
    expect(scrubText('x')).toBe(SCRUBBED_TEXT)
    expect(scrubText('   ')).toBe('')
  })
})

describe('coarse rules', () => {
  it('keeps the first 3 characters of a postal code, or a set length', () => {
    expect(coarsePostalCode('K1A 0B1')).toBe('K1A')
    expect(coarsePostalCode('90210')).toBe('902')
    expect(coarsePostalCode('90210', 2)).toBe('90')
  })

  it('never returns a postal code whole, even a short one', () => {
    expect(coarsePostalCode('12')).toBe('1')
    expect(coarsePostalCode('K1A')).toBe('K1')
    expect(coarsePostalCode('7')).toBe('')
    expect(coarsePostalCode('  ')).toBe('')
    for (const code of ['1', '12', '123', '1234', '12345', 'AB1 2CD']) {
      expect(coarsePostalCode(code, 3)).not.toBe(code.replace(/\s+/g, ''))
    }
  })

  it('keeps at most 3 characters of a long code', () => {
    expect(coarsePostalCode('ABCDEFGHIJ')).toBe('ABC')
    expect(coarsePostalCode('1234567890')).toBe('123')
    expect(coarsePostalCode('12345 6789')).toBe('123')
    expect(coarsePostalCode('1234567890', 3).length).toBeLessThanOrEqual(3)
  })

  it('slices a postal code by whole characters, so an emoji is never split', () => {
    expect(coarsePostalCode('😀AB12')).toBe('😀AB')
    expect(coarsePostalCode('😀😀😀😀', 2)).toBe('😀😀')
    expect(coarsePostalCode('😀😀')).toBe('😀')
    expect(coarsePostalCode('😀')).toBe('')
    // Spaces dropped, then 3 characters kept of a 5-character code.
    expect(coarsePostalCode('A😀 B😀')).toBe('A😀B')
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
    for (const out of [coarsePostalCode('😀AB12'), coarsePostalCode('😀😀😀😀', 2)]) {
      expect(out).not.toMatch(lone)
    }
  })

  it('refuses a bad postal length and a non-string', () => {
    for (const bad of [0, -1, 1.5, 4, 11, Number.NaN]) expect(() => coarsePostalCode('90210', bad)).toThrow(ScrubConfigError)
    expect(() => coarsePostalCode(90210 as never)).toThrow(TypeError)
  })

  it('rounds coordinates to 1 decimal place', () => {
    expect(coarseCoordinate(40.7128, 'lat')).toBe(40.7)
    expect(coarseCoordinate(-74.006, 'lon')).toBe(-74)
    expect(coarsePoint([-74.006, 40.7128])).toEqual([-74, 40.7])
    expect(coarseCoordinate(-0.04, 'lat')).toBe(0)
    expect(Object.is(coarseCoordinate(-0.04, 'lat'), -0)).toBe(false)
  })

  it('refuses a coordinate that is not a real position', () => {
    for (const bad of [Number.NaN, Infinity, 91, -91, '40.7' as never, null as never]) {
      expect(() => coarseCoordinate(bad, 'lat')).toThrow()
    }
    expect(() => coarseCoordinate(181, 'lon')).toThrow(RangeError)
    expect(coarseCoordinate(179.96, 'lon')).toBe(180)
    expect(() => coarsePoint([1] as never)).toThrow(TypeError)
  })
})

describe('birth date', () => {
  it('keeps the real month and year and always makes a valid day', () => {
    for (let month = 1; month <= 12; month++) {
      for (const year of [1999, 2000, 2001, 2024]) {
        for (const day of [1, 15]) {
          const input = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
          const out = coarseBirthDate(keyA, input)
          expect(out.slice(0, 7)).toBe(input.slice(0, 7))
          const d = new Date(`${out}T00:00:00.000Z`)
          expect(d.getUTCMonth() + 1).toBe(month)
          expect(d.getUTCFullYear()).toBe(year)
        }
      }
    }
  })

  it('is stable inside a run and changes with the key', () => {
    expect(coarseBirthDate(keyA, '2001-04-17')).toBe(coarseBirthDate(keyA, '2001-04-17'))
    const days = new Set<string>()
    for (let i = 0; i < 20; i++) days.add(coarseBirthDate(Buffer.alloc(32, i + 1), '2001-04-17'))
    expect(days.size).toBeGreaterThan(1)
  })

  it('never makes a day past the end of February', () => {
    for (let i = 0; i < 200; i++) {
      const key = Buffer.alloc(32, i + 1)
      expect(coarseBirthDate(key, '2023-02-10') <= '2023-02-28').toBe(true)
      expect(coarseBirthDate(key, '2024-02-10') <= '2024-02-29').toBe(true)
    }
  })

  it('takes a full timestamp or a Date and returns the same kind', () => {
    expect(coarseBirthDate(keyA, '2001-04-17T08:30:00.000Z')).toMatch(/^2001-04-\d\dT00:00:00\.000Z$/)
    const d = coarseBirthDate(keyA, new Date('2001-04-17T08:30:00.000Z'))
    expect(d).toBeInstanceOf(Date)
    expect(d.getUTCFullYear()).toBe(2001)
    expect(d.getUTCMonth()).toBe(3)
  })

  it('refuses anything that is not a real date', () => {
    for (const bad of ['', 'April 17, 2001', '2001-13-01', '2001-02-30', '2023-02-29', '2001-00-10', '17/04/2001']) {
      expect(() => coarseBirthDate(keyA, bad)).toThrow(RangeError)
    }
    expect(() => coarseBirthDate(keyA, new Date('nope'))).toThrow(RangeError)
    expect(() => coarseBirthDate(keyA, 20010417 as never)).toThrow(TypeError)
    expect(() => coarseBirthDate(keyA, null as never)).toThrow(TypeError)
  })
})
