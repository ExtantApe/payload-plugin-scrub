// Reading the host names out of a MongoDB connection string, so the pipeline can compare them.
// Credentials are cut off first and never kept.

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1'])

function isLoopbackName(host: string): boolean {
  return LOOPBACK.has(host) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
}

// `host:port` in lower case. Loopback names all become `127.0.0.1`. The default port 27017 is dropped, so `db` and
// `db:27017` match.
export function normalizeHost(raw: string): string {
  let host = raw.trim().toLowerCase()
  let port = ''
  const bracket = /^\[([^\]]+)\](?::(\d+))?$/.exec(host)
  if (bracket) {
    host = bracket[1] as string
    port = bracket[2] ?? ''
  } else {
    const colon = host.lastIndexOf(':')
    if (colon > -1 && host.indexOf(':') === colon) {
      port = host.slice(colon + 1)
      host = host.slice(0, colon)
    }
  }
  if (isLoopbackName(host)) host = '127.0.0.1'
  if (port === '27017') port = ''
  return port === '' ? host : `${host}:${port}`
}

export function isLoopbackHost(normalized: string): boolean {
  const colon = normalized.lastIndexOf(':')
  const host = colon > -1 && normalized.indexOf(':') === colon ? normalized.slice(0, colon) : normalized
  return isLoopbackName(host)
}

// The normalized hosts of a connection string. Returns an empty list when the string has no host.
export function uriHosts(uri: string): string[] {
  const m = /^mongodb(?:\+srv)?:\/\/(.*)$/i.exec(uri.trim())
  if (!m) return []
  const rest = m[1] as string
  const end = rest.search(/[/?]/)
  const authority = end === -1 ? rest : rest.slice(0, end)
  const at = authority.lastIndexOf('@')
  const hosts = at === -1 ? authority : authority.slice(at + 1)
  return hosts
    .split(',')
    .filter((h) => h.trim() !== '')
    .map((h) => normalizeHost(h))
}

export function hostsOverlap(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a)
  return b.some((h) => set.has(h))
}
