import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CopyFailedError } from './errors.js'

// mongodump and mongorestore run without a shell, quiet, with their output thrown away. Their error output can print
// document values, so it is never echoed, kept or put in an error. The connection string goes in a config file in the
// run's scratch folder (mode 0600), so it is not on the command line where other users can read it.

// The tools this process started and that are still running, so a stop signal or the end of this process can end them.
// Each runs in a process group of its own, so the kill reaches whatever the tool started too.
const running = new Set<ChildProcess>()
let exitHookSet = false

function killGroup(child: ChildProcess): void {
  try {
    if (child.pid !== undefined && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
    else child.kill('SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // Already gone.
    }
  }
}

export function killRunningTools(): void {
  for (const child of running) killGroup(child)
}

// If this process is killed with no chance to react (SIGKILL), the tool would carry on without it and keep writing to
// the target. The tool runs under a small `sh` that polls for this process once a second and kills the whole group
// when it is gone.
const WATCHDOG =
  'parent=$1; shift; "$@" & child=$!; ' +
  '(while kill -0 "$parent" 2>/dev/null; do sleep 1; done; kill -KILL -- "-$$" 2>/dev/null) & dog=$!; ' +
  'wait "$child"; code=$?; kill "$dog" 2>/dev/null; exit $code'

function run(program: string, args: string[], options: { watchdog?: boolean } = {}): Promise<void> {
  if (!exitHookSet) {
    exitHookSet = true
    process.on('exit', killRunningTools)
  }
  return new Promise((resolve, reject) => {
    const guarded = options.watchdog === true && process.platform !== 'win32'
    const child = guarded
      ? spawn('sh', ['-c', WATCHDOG, 'sh', String(process.pid), program, ...args], { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
      : spawn(program, args, { detached: process.platform !== 'win32', stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true })
    running.add(child)
    child.once('error', (error) => {
      running.delete(child)
      const code = (error as { code?: unknown }).code
      if (code === 'ENOENT') return reject(new CopyFailedError(`${program} was not found on PATH`))
      reject(new CopyFailedError(`${program} failed (it did not start)`))
    })
    child.once('close', (code, signal) => {
      running.delete(child)
      // Anything the tool left in its group goes with it.
      killGroup(child)
      if (code === 0) return resolve()
      if (guarded && code === 127) return reject(new CopyFailedError(`${program} was not found on PATH`))
      reject(new CopyFailedError(`${program} failed (${typeof code === 'number' ? `exit ${code}` : signal ? 'it was stopped' : 'it did not finish'})`))
    })
  })
}

function configFile(dir: string, name: string, uri: string): string {
  const file = join(dir, name)
  writeFileSync(file, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 })
  return file
}

export type RestoreOptions = {
  scratchDir: string
  uri: string
  archive: string
  gzip?: boolean
  // The database name inside the archive.
  fromDb: string
  // The database to restore into.
  toDb: string
  // Put in front of every restored collection name. Left out, names stay.
  collectionPrefix?: string
}

export async function restoreArchive(options: RestoreOptions): Promise<void> {
  const config = configFile(options.scratchDir, 'restore.yml', options.uri)
  const args = [
    `--config=${config}`,
    `--archive=${options.archive}`,
    '--quiet',
    `--nsInclude=${options.fromDb}.*`,
    // The server's own system collections (system.js, system.views and the rest) are not copied.
    `--nsExclude=${options.fromDb}.system.*`,
    `--nsFrom=${options.fromDb}.$col$`,
    `--nsTo=${options.toDb}.${options.collectionPrefix ?? ''}$col$`,
  ]
  if (options.gzip) args.push('--gzip')
  await run('mongorestore', args, { watchdog: true })
}

export async function dumpDatabase(options: { scratchDir: string; uri: string; db: string; archive: string }): Promise<void> {
  const config = configFile(options.scratchDir, 'dump.yml', options.uri)
  // The archive holds the scrubbed copy and nothing else reads it, so only this user may.
  writeFileSync(options.archive, '', { mode: 0o600 })
  await run('mongodump', [`--config=${config}`, `--db=${options.db}`, `--archive=${options.archive}`, '--quiet'], { watchdog: true })
  chmodSync(options.archive, 0o600)
}

export async function runCommand(command: string, args: string[] = []): Promise<void> {
  await run(command, args)
}

export function toolsAvailable(): Promise<boolean> {
  const check = (program: string) =>
    new Promise<boolean>((resolve) => {
      execFile(program, ['--version'], { windowsHide: true }, (error) => resolve(!error))
    })
  return Promise.all([check('mongodump'), check('mongorestore')]).then(([a, b]) => a && b)
}
