import { readFileSync } from 'node:fs'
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

const report = await runCopy(buildCopyConfig(params), {
  log: () => {},
  onStep: (step) => (params.pause?.step === step ? hang() : undefined),
  swapHooks: {
    beforeRename: (c, k) => (params.pause?.swap === `${c}:${k}:before` ? hang() : undefined),
    afterRename: (c, k) => (params.pause?.swap === `${c}:${k}:after` ? hang() : undefined),
  },
})
console.log(`DONE ${report.status}`)
