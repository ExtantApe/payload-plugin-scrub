import { type ChildProcess, execFile } from 'node:child_process'
import { chmodSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CopyFailedError } from './errors.js'

// mongodump and mongorestore run without a shell, quiet, with their output thrown away. Their error output can print
// document values, so it is never echoed, kept or put in an error. The connection string goes in a config file in the
// run's scratch folder (mode 0600), so it is not on the command line where other users can read it.

// The tools this process started and that are still running, so a stop signal can end them.
const running = new Set<ChildProcess>()

export function killRunningTools(): void {
  for (const child of running) child.kill('SIGKILL')
}

function run(program: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFile(program, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error) => {
      running.delete(child)
      if (!error) return resolve()
      const code = (error as { code?: unknown }).code
      if (code === 'ENOENT') return reject(new CopyFailedError(`${program} was not found on PATH`))
      reject(new CopyFailedError(`${program} failed (${typeof code === 'number' ? `exit ${code}` : 'it did not finish'})`))
    })
    running.add(child)
    child.stdout?.resume()
    child.stderr?.resume()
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
  await run('mongorestore', args)
}

export async function dumpDatabase(options: { scratchDir: string; uri: string; db: string; archive: string }): Promise<void> {
  const config = configFile(options.scratchDir, 'dump.yml', options.uri)
  // The archive holds the scrubbed copy and nothing else reads it, so only this user may.
  writeFileSync(options.archive, '', { mode: 0o600 })
  await run('mongodump', [`--config=${config}`, `--db=${options.db}`, `--archive=${options.archive}`, '--quiet'])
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
