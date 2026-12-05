#!/usr/bin/env node
import { realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ScrubCopyConfig } from './pipeline/config.js'
import { describeError } from './pipeline/errors.js'
import { runCopy } from './pipeline/run.js'

const USAGE = `Usage: payload-scrub copy --config <file>

Copies the newest production archive into the test database with personal data replaced.
The config file exports a ScrubCopyConfig (or a function that returns one) as its default export.
A .ts file needs a Node version that runs TypeScript, or a loader such as tsx. A .js or .mjs file always works.

Exit codes: 0 the copy finished, 1 it stopped or was refused, 2 the command line was wrong.
`

export type CliIo = { out: (line: string) => void; err: (line: string) => void }

const defaultIo: CliIo = { out: (l) => console.log(l), err: (l) => console.error(l) }

function parseArgs(argv: string[]): { command?: string; config?: string; help: boolean; bad?: string } {
  const out: { command?: string; config?: string; help: boolean; bad?: string } = { help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--config') {
      const v = argv[++i]
      if (v === undefined || v.startsWith('--')) out.bad = '--config needs a file'
      else out.config = v
    } else if (a.startsWith('--config=')) out.config = a.slice('--config='.length)
    else if (a.startsWith('-')) out.bad = `unknown option ${a}`
    else if (out.command === undefined) out.command = a
    else out.bad = `unexpected argument ${a}`
  }
  return out
}

async function loadConfig(file: string): Promise<ScrubCopyConfig> {
  const mod = (await import(pathToFileURL(resolve(file)).href)) as { default?: unknown; config?: unknown }
  let value = mod.default ?? mod.config
  if (typeof value === 'function') value = await (value as () => unknown)()
  if (typeof value !== 'object' || value === null) throw new Error('the config file has no default export')
  return value as ScrubCopyConfig
}

export async function main(argv: string[], io: CliIo = defaultIo): Promise<number> {
  const args = parseArgs(argv)
  if (args.help) {
    io.out(USAGE)
    return 0
  }
  if (args.bad || args.command !== 'copy' || !args.config) {
    io.err(args.bad ?? 'Run: payload-scrub copy --config <file>')
    io.err(USAGE)
    return 2
  }
  let config: ScrubCopyConfig
  try {
    config = await loadConfig(args.config)
  } catch (error) {
    io.err(`The config could not be loaded (${describeError(error)}).`)
    return 1
  }
  const report = await runCopy(config, { log: io.out })
  const failed = [...report.checks, ...report.stageChecks].filter((c) => !c.passed)
  io.out(`Result: ${report.status}. ${failed.length} checks failed.`)
  return report.status === 'passed' ? 0 : 1
}

function isMain(): boolean {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code
    },
    (error) => {
      console.error(`payload-scrub stopped: ${describeError(error)}`)
      process.exitCode = 1
    },
  )
}
