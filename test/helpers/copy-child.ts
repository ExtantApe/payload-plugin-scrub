import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runCopy } from '../../src/index.js'
import { type BuildParams, buildCopyConfig } from './copyconfig.js'

// A child process for the tests that need a real kill or a real signal. It runs the copy and stops at the point the
// test names, so the test can send SIGKILL, SIGTERM or SIGINT while the run is there.
//   pause = { swap: 'audit:old:after' }  stops at a rename, as collection:kind:before|after
//   pause = { step: 'scrub' }            stops at the start of a step

type Params = BuildParams & { pause?: { swap?: string; step?: string } }

const params = JSON.parse(readFileSync(process.argv[2] as string, 'utf8')) as Params
const hang = (): Promise<void> => {
  console.log('PAUSED')
  return new Promise<void>(() => {})
}

// A pause inside the swap lasts until the test creates a file named `resume` in the test's folder, so a test can send a
// signal while the swap waits and then let it go on. Without the file it waits for ever, which the kill tests rely on.
const waitForResume = async (): Promise<void> => {
  console.log('PAUSED')
  while (!existsSync(join(params.dir, 'resume'))) await new Promise((r) => setTimeout(r, 50))
}

const report = await runCopy(buildCopyConfig(params), {
  log: () => {},
  onStep: (step) => (params.pause?.step === step ? hang() : undefined),
  swapHooks: {
    beforeRename: (c, k) => (params.pause?.swap === `${c}:${k}:before` ? waitForResume() : undefined),
    afterRename: (c, k) => (params.pause?.swap === `${c}:${k}:after` ? waitForResume() : undefined),
  },
})
console.log(`DONE ${report.status}`)
