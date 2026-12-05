import { CITY_NAMES, type CityNames, DEFAULT_CITY_NAMES, ScrubConfigError } from '../types.js'
import { type RunKey, assertKey, keyedHash, pick } from './seed.js'
import { FIRST_NAMES, LAST_NAMES, MADE_UP_CITIES, ORG_SUFFIXES, REAL_CITIES, ORG_WORDS, STREET_SUFFIXES, STREET_WORDS } from './words.js'

export { type RunKey, newRunKey, normalize, keyedHash } from './seed.js'

// Every faker takes the run key and a string. A value that is not a string throws, so a
// number or an object never slips past a rule by accident. An empty string stays empty,
// since an empty value holds nothing to protect.

function str(kind: string, value: unknown): string {
  if (typeof value !== 'string') throw new TypeError(`${kind}: expected a string`)
  return value
}

/** `<hash>@scrub.invalid`, keyed on the normalized address. */
export function fakeEmail(key: RunKey, value: string): string {
  if (str('email', value).trim() === '') return ''
  return `${keyedHash(key, 'email', value).toString('hex').slice(0, 24)}@scrub.invalid`
}

/** A first and last name from the word lists. Also used for typed signatures. */
export function fakePersonName(key: RunKey, value: string): string {
  if (str('person-name', value).trim() === '') return ''
  const h = keyedHash(key, 'person-name', value)
  return `${pick(h, 0, FIRST_NAMES)} ${pick(h, 1, LAST_NAMES)}`
}

export function fakeOrgName(key: RunKey, value: string): string {
  if (str('org-name', value).trim() === '') return ''
  const h = keyedHash(key, 'org-name', value)
  return `${pick(h, 0, ORG_WORDS)} ${pick(h, 1, ORG_WORDS)} ${pick(h, 2, ORG_SUFFIXES)}`
}

// A fixed list of long-standing US geographic area codes (Alabama to Missouri, 201 to 314). The 555-0100 to
// 555-0199 range is reserved for fiction only inside geographic codes, so nothing here is toll-free, premium,
// non-geographic, Canadian or Caribbean. The hash picks one.
const AREA_CODES = [
  201, 202, 203, 205, 206, 207, 208, 209, 210, 212, 213, 214, 215, 216, 217, 218, 219, 224, 225, 228, 229, 231, 234,
  239, 240, 248, 251, 252, 253, 254, 256, 260, 262, 267, 269, 270, 301, 302, 303, 304, 305, 307, 308, 309, 310, 312,
  313, 314,
] as const

/**
 * `+1 NXX 555 01xx x12345`: an area code from the hash, the number range reserved for fiction, and a
 * 5-digit extension from the hash. The reserved range alone has 100 numbers per area code, which
 * would collide often; the extension keeps the full value distinct while the number itself can
 * never ring a real line. 48 area codes, so about 480 million values.
 */
export function fakePhone(key: RunKey, value: string): string {
  if (str('phone', value).trim() === '') return ''
  const h = keyedHash(key, 'phone', value)
  const area = AREA_CODES[h.readUInt16BE(0) % AREA_CODES.length]
  const line = String(h.readUInt16BE(2) % 100).padStart(2, '0')
  const ext = String(h.readUInt32BE(4) % 100000).padStart(5, '0')
  return `+1 ${area} 555 01${line} x${ext}`
}

export type FakeStreetAddress = { line1: string; city: string }

/**
 * Street line and city. Region and country are not touched by this faker. The city comes from a list of
 * real US cities by default, or from made-up names when `cityNames` is `made-up`. A real name can match a
 * real place by chance.
 */
export function fakeStreetAddress(
  key: RunKey,
  value: string,
  cityNames: CityNames = DEFAULT_CITY_NAMES,
): FakeStreetAddress | '' {
  if (!(CITY_NAMES as readonly string[]).includes(cityNames)) {
    throw new ScrubConfigError(`cityNames must be one of ${CITY_NAMES.join(', ')}`)
  }
  if (str('street-address', value).trim() === '') return ''
  const h = keyedHash(key, 'street-address', value)
  const number = 1 + (h.readUInt16BE(0) % 998)
  return {
    line1: `${number} ${pick(h, 1, STREET_WORDS)} ${pick(h, 2, STREET_SUFFIXES)}`,
    city: pick(h, 3, cityNames === 'made-up' ? MADE_UP_CITIES : REAL_CITIES),
  }
}

// Only the street line of an address, for a host that keeps the city, state, postal code and country as stored.
// The same value gives the same line as `street-address` does.
export function fakeStreetLine(key: RunKey, value: string): string {
  if (str('street-line', value).trim() === '') return ''
  const h = keyedHash(key, 'street-address', value)
  const number = 1 + (h.readUInt16BE(0) % 998)
  return `${number} ${pick(h, 1, STREET_WORDS)} ${pick(h, 2, STREET_SUFFIXES)}`
}

export function fakePersonalUrl(key: RunKey, value: string): string {
  if (str('url-personal', value).trim() === '') return ''
  return `https://example.invalid/${keyedHash(key, 'url-personal', value).toString('hex').slice(0, 24)}`
}

/** The text rule: a fixed line that records only whether the field was empty. */
export const SCRUBBED_TEXT = 'Scrubbed text.'
export function scrubText(value: string): string {
  return str('free-text', value).trim() === '' ? '' : SCRUBBED_TEXT
}

/**
 * For a free-text field with a unique index, where one fixed line would collide.
 * Derived from the keyed hash, as the email fake is.
 */
export function fakeUniqueText(key: RunKey, value: string): string {
  if (str('free-text', value).trim() === '') return ''
  return `scrubbed-${keyedHash(key, 'unique-text', value).toString('hex').slice(0, 24)}`
}

/* ---------- coarse rules ---------- */

/**
 * Keeps a short prefix of the code after dropping whitespace: at most `length` characters (3 by
 * default, never more than 3), and always at least one character fewer than the whole code. A long
 * code keeps 3 characters and a short one keeps less, so no code comes back whole or nearly whole.
 */
export function coarsePostalCode(value: string, length = 3): string {
  if (!Number.isInteger(length) || length < 1 || length > 3) {
    throw new ScrubConfigError('postal code length must be a whole number from 1 to 3')
  }
  // Counted in whole characters (code points), so a character outside the basic plane is never split.
  const compact = Array.from(str('postal-code', value).replace(/\s+/g, ''))
  return compact.slice(0, Math.min(length, Math.max(compact.length - 1, 0))).join('')
}

/** Rounds one latitude or longitude to 1 decimal place, about 11 km. Out-of-range values throw. */
export function coarseCoordinate(value: number, axis: 'lat' | 'lon'): number {
  const limit = axis === 'lat' ? 90 : 180
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit) {
    throw new RangeError(`${axis}: expected a finite number within ${limit}`)
  }
  const out = Math.round(value * 10) / 10
  return Object.is(out, -0) ? 0 : out
}

/** A Payload `point` is `[longitude, latitude]`. */
export function coarsePoint(value: readonly [number, number]): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new TypeError('point: expected [longitude, latitude]')
  return [coarseCoordinate(value[0], 'lon'), coarseCoordinate(value[1], 'lat')]
}

const DATE_SHAPE = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/

function daysIn(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

/**
 * The real month and year stay. The day comes from the keyed hash, so it is stable inside
 * one run and always valid for that month. Takes a Date or an ISO string ("2001-04-17" or a
 * full timestamp) and returns the same kind. A value that is not a real date throws.
 */
export function coarseBirthDate(key: RunKey, value: Date): Date
export function coarseBirthDate(key: RunKey, value: string): string
export function coarseBirthDate(key: RunKey, value: Date | string): Date | string {
  assertKey(key)
  let year: number
  let month: number
  let original: string
  let timeSuffix: string | undefined
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError('birth-date: invalid date')
    year = value.getUTCFullYear()
    month = value.getUTCMonth() + 1
    original = value.toISOString()
  } else if (typeof value === 'string') {
    const m = DATE_SHAPE.exec(value)
    if (!m) throw new RangeError('birth-date: expected an ISO date')
    year = Number(m[1])
    month = Number(m[2])
    const day = Number(m[3])
    if (month < 1 || month > 12 || day < 1 || day > daysIn(year, month)) {
      throw new RangeError('birth-date: not a real calendar date')
    }
    original = value
    timeSuffix = m[4] === undefined ? undefined : 'T00:00:00.000Z'
  } else {
    throw new TypeError('birth-date: expected a Date or an ISO string')
  }
  const hash = keyedHash(key, 'birth-date', original)
  const day = 1 + (hash.readUInt16BE(0) % daysIn(year, month))
  const ym = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
  const iso = `${ym}-${String(day).padStart(2, '0')}`
  if (value instanceof Date) return new Date(`${iso}T00:00:00.000Z`)
  return timeSuffix === undefined ? iso : `${iso}${timeSuffix}`
}
