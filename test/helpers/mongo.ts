import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'

// A disposable MongoDB 7 in Docker, started by the test run and removed by exact name when it ends.
// Nothing else is touched: no other container, no other database.

export function dockerAvailable(): boolean {
  try {
    execFileSync('docker', ['info'], { stdio: 'ignore', timeout: 20_000 })
    return true
  } catch {
    return false
  }
}

const started = new Set<string>()

function removeContainer(name: string): void {
  if (!started.has(name)) return
  try {
    execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore', timeout: 60_000 })
  } catch {
    // Already gone.
  }
  started.delete(name)
}

// If the process ends in a way that skips afterAll, the containers this run started still go.
process.on('exit', () => {
  for (const name of [...started]) removeContainer(name)
})

export type TestMongo = {
  client: MongoClient
  uri: string
  containerName: string
  // Only when started with `{ second: true }`: a second server inside the same container, on its own port.
  second?: { client: MongoClient; uri: string }
  stop: () => Promise<void>
}

function docker(args: string[]): string {
  // stderr is piped, not shown: mongosh prints connection errors while the server is still starting.
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

// With `second`, the container also runs a second mongod on another loopback port. The copy tests need two servers
// with different host:port strings (the temp server and the target server), and this keeps it to one container.
export async function startMongo(options: { second?: boolean } = {}): Promise<TestMongo> {
  const name = `scrub-test-${process.pid}-${randomBytes(4).toString('hex')}`
  started.add(name)
  let client: MongoClient | undefined
  let secondClient: MongoClient | undefined
  const stop = async (): Promise<void> => {
    try {
      await secondClient?.close()
      await client?.close()
    } finally {
      removeContainer(name)
    }
  }
  try {
    docker([
      'run', '-d', '--label', 'co.ci=1', '--name', name, '--tmpfs', '/data/db:rw,size=512m', '-p', '127.0.0.1::27017', ...(options.second ? ['-p', '127.0.0.1::27018'] : []),
      'mongo:7.0', '--replSet', 'rs0', '--bind_ip_all', '--wiredTigerCacheSizeGB', '0.25',
    ])
    const port = /:(\d+)\s*$/m.exec(docker(['port', name, '27017/tcp']))?.[1]
    if (!port) throw new Error('could not read the published port')
    const evalJs = (js: string) => docker(['exec', name, 'mongosh', '--quiet', '--eval', js])
    for (let i = 0; ; i++) {
      try {
        evalJs('db.runCommand({ping:1}).ok')
        break
      } catch (e) {
        if (i > 60) throw e
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
    evalJs('rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})')
    client = new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { serverSelectionTimeoutMS: 30_000 })
    await client.connect()
    for (let i = 0; ; i++) {
      const hello = await client.db('admin').command({ hello: 1 })
      if (hello.isWritablePrimary) break
      if (i > 60) throw new Error('the replica set did not elect a primary')
      await new Promise((r) => setTimeout(r, 500))
    }
    const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`
    let second: TestMongo['second']
    if (options.second) {
      const port2 = /:(\d+)\s*$/m.exec(docker(['port', name, '27018/tcp']))?.[1]
      if (!port2) throw new Error('could not read the second published port')
      docker(['exec', name, 'sh', '-c', 'mkdir -p /data/db2 && mongod --port 27018 --dbpath /data/db2 --bind_ip_all --fork --logpath /tmp/second.log --wiredTigerCacheSizeGB 0.25 >/dev/null'])
      const uri2 = `mongodb://127.0.0.1:${port2}/?directConnection=true`
      secondClient = new MongoClient(uri2, { serverSelectionTimeoutMS: 30_000 })
      await secondClient.connect()
      await secondClient.db('admin').command({ ping: 1 })
      second = { client: secondClient, uri: uri2 }
    }
    return { client, uri, containerName: name, second, stop }
  } catch (e) {
    await stop()
    throw e
  }
}
