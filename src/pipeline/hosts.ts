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
    .map((h) => normalizeHost(decode(h)))
}

export function hostsOverlap(a: readonly string[], b: readonly string[]): boolean {
  const set = new Set(a)
  return b.some((h) => set.has(h))
}

// Percent-decoding as the driver does it. Text that does not decode is kept as written.
function decode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// The query options of a connection string, with the names decoded and in lower case, and the values decoded. The
// driver decodes both, so `%70roxyHost` is `proxyHost`.
export function uriOptions(uri: string): Map<string, string> {
  const out = new Map<string, string>()
  const q = uri.indexOf('?')
  if (q === -1) return out
  for (const pair of uri.slice(q + 1).split('&')) {
    if (pair === '') continue
    const eq = pair.indexOf('=')
    const key = decode(eq === -1 ? pair : pair.slice(0, eq)).toLowerCase()
    out.set(key, eq === -1 ? '' : decode(pair.slice(eq + 1)))
  }
  return out
}

export function isSrvUri(uri: string): boolean {
  return /^mongodb\+srv:\/\//i.test(uri.trim())
}

// What makes a connection string reach beyond the host it names: a DNS lookup that supplies hosts, a proxy, a replica
// set name (the driver then connects to whichever members the set lists), or several hosts that are not pinned with
// directConnection. Returns a plain reason, or undefined when the string stays on the host it names.
export function uriReachesElsewhere(uri: string): string | undefined {
  if (isSrvUri(uri)) return 'it uses a mongodb+srv address, which looks the hosts up in DNS'
  const options = uriOptions(uri)
  for (const key of ['proxyhost', 'proxyport', 'proxyusername', 'proxypassword']) {
    if (options.has(key)) return 'it names a proxy'
  }
  if (options.has('replicaset')) return 'it names a replica set, so the driver would connect to the members the set lists'
  if (options.get('loadbalanced')?.toLowerCase() === 'true') return 'it uses a load balancer'
  if (uriHosts(uri).length > 1 && options.get('directconnection')?.toLowerCase() !== 'true') {
    return 'it lists several hosts without directConnection=true, so the driver would discover more'
  }
  return undefined
}

// The members a server says it belongs to, from its hello answer. Every one must be on this machine.
export function helloHosts(hello: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of ['hosts', 'passives', 'arbiters']) {
    const v = hello[key]
    if (Array.isArray(v)) for (const h of v) out.push(String(h))
  }
  for (const key of ['primary', 'me']) {
    const v = hello[key]
    if (typeof v === 'string' && v !== '') out.push(v)
  }
  return out.map((h) => normalizeHost(h))
}
