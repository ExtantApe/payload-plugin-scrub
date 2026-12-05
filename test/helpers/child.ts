import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import { existsSync, rmSync, readdirSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Builds the child script and runs it, for the tests that send a real signal. The build goes to a folder of its own
// under the repo, named by this process, and `removeBuild` deletes that folder and nothing else.

const root = fileURLToPath(new URL('../../', import.meta.url))
const buildRoot = join(root, '.test-build')
const outDir = join(buildRoot, String(process.pid))

export function buildChild(): string {
  const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  execFileSync(
    process.execPath,
    [
      tsc, 'test/helpers/copy-child.ts', '--outDir', outDir, '--rootDir', '.', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
      '--target', 'ES2022', '--lib', 'ES2023', '--strict', '--skipLibCheck', '--esModuleInterop', '--types', 'node',
    ],
    { cwd: root, stdio: 'pipe' },
  )
  return join(outDir, 'test', 'helpers', 'copy-child.js')
}

export function removeBuild(): void {
  rmSync(outDir, { recursive: true, force: true })
  try {
    if (existsSync(buildRoot) && readdirSync(buildRoot).length === 0) rmdirSync(buildRoot)
  } catch {
    // Another run's folder is in there. It stays.
  }
}

export type Child = {
  process: ChildProcess
  // Resolves when the child prints the line, rejects if it ends first.
  waitFor: (line: string, timeoutMs?: number) => Promise<void>
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
}

export function startChild(script: string, paramsFile: string, env?: NodeJS.ProcessEnv): Child {
  const child = spawn(process.execPath, [script, paramsFile], { stdio: ['ignore', 'pipe', 'ignore'], env: env ?? process.env })
  let out = ''
  const waiters: Array<{ line: string; ok: () => void }> = []
  child.stdout?.on('data', (d: Buffer) => {
    out += d.toString()
    for (const w of [...waiters]) {
      if (out.split('\n').includes(w.line)) {
        waiters.splice(waiters.indexOf(w), 1)
        w.ok()
      }
    }
  })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on('exit', (code, signal) => resolve({ code, signal }))
  })
  return {
    process: child,
    exited,
    waitFor: (line, timeoutMs = 120_000) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL')
          reject(new Error(`the child did not print ${line}`))
        }, timeoutMs)
        waiters.push({ line, ok: () => (clearTimeout(timer), resolve()) })
        void exited.then(() => {
          clearTimeout(timer)
          reject(new Error(`the child ended before it printed ${line}`))
        })
      }),
  }
}
