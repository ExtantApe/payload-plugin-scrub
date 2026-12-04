import { createHmac, randomBytes } from 'node:crypto'
import { ScrubConfigError } from '../types.js'

export type RunKey = Buffer

/** A new random key for one run. Make it at the start of a run and drop it when the run ends. */
export function newRunKey(): RunKey {
  return randomBytes(32)
}

const KEY_BYTES = 32

export function assertKey(key: unknown): asserts key is RunKey {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new ScrubConfigError(`the run key must be a Buffer of exactly ${KEY_BYTES} bytes`)
  }
  if (key.every((b) => b === 0)) throw new ScrubConfigError('the run key must not be all zeros')
}

/** Lowercase, trimmed, Unicode-normalized, so small differences in typing give one fake. */
export function normalize(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
}

/**
 * HMAC-SHA256 of the normalized value, with the faker's name mixed in so the same input
 * gives unrelated output in different fakers.
 */
export function keyedHash(key: RunKey, kind: string, value: string): Buffer {
  assertKey(key)
  if (typeof value !== 'string') throw new TypeError(`${kind}: expected a string`)
  return createHmac('sha256', key).update(`${kind}\0${normalize(value)}`).digest()
}

/** Picks from a list by reading bytes of the hash. Each call uses its own two bytes. */
export function pick<T>(hash: Buffer, slot: number, list: readonly T[]): T {
  const n = hash.readUInt16BE((slot * 2) % (hash.length - 1))
  return list[n % list.length] as T
}
