import { join } from 'node:path'
import type { ScrubConfigInput, ScrubCopyConfig } from '../../src/index.js'
import { scrubTag } from '../../src/index.js'
import { uriHosts } from '../../src/pipeline/hosts.js'
import { SUBJECT, makeConfig } from './fixtures.js'

export function copyConfigInput(): ScrubConfigInput {
  const base = makeConfig()
  return {
    ...base,
    collections: [
      ...base.collections,
      {
        slug: 'audit',
        fields: [
          { name: 'person', type: 'relationship', relationTo: 'people' },
          { name: 'flagged', type: 'checkbox' },
          { name: 'by', type: 'text', custom: scrubTag('person-name') },
          { name: 'at', type: 'date', custom: scrubTag('label') },
        ],
      },
    ],
  }
}


export type BuildParams = {
  archive: string
  names: { src: string; temp: string; target: string }
  tempUri: string
  targetUri: string
  stateDir: string
  dir: string
  calls?: string[]
  carryOver?: ScrubCopyConfig['carryOver']
  postCopy?: ScrubCopyConfig['postCopy']
  isMaintenanceOn?: () => boolean
  targetFreeBytes?: ScrubCopyConfig['targetFreeBytes']
}

// The copy config the tests use, for the made-up site. A child process builds the same one from the same parameters.
export function buildCopyConfig(p: BuildParams): ScrubCopyConfig {
  const calls = p.calls ?? []
  return {
    payloadConfig: copyConfigInput(),
    scrub: {
      subject: { ...SUBJECT, audit: ['person'] },
      dropCollections: ['hooks'],
      flag: {
        collection: 'people',
        isEligible: (doc) => typeof doc.birthYear === 'number' && doc.birthYear <= 2000,
        maxFlagged: 5,
        latestFlagChanges: async (args) => {
          calls.push(`flag:${Object.keys(args).sort().join(',')}`)
          const rows = await args.db.collection('audit').find({}).sort({ at: 1 }).toArray()
          return new Map(rows.map((r) => [String(r.person), { at: r.at as Date, by: r.by, flagged: r.flagged as boolean }]))
        },
      },
    },
    source: { archive: p.archive, db: p.names.src, host: 'source.example:27017', maxAgeHours: 24 },
    temp: { uri: p.tempUri, db: p.names.temp },
    target: { uri: p.targetUri, db: p.names.target, allowedDbs: [p.names.target], allowedHosts: uriHosts(p.targetUri) },
    sentinel: { collection: 'scrub_sentinel', id: 'sentinel-1' },
    carryOver: p.carryOver ?? [{ collection: 'people', filter: { carry: true } }],
    postCopy: p.postCopy,
    isMaintenanceOn: p.isMaintenanceOn ?? (() => true),
    stateDir: p.stateDir,
    reportDir: join(p.dir, 'report'),
    scratchDir: p.dir,
    targetFreeBytes: p.targetFreeBytes ?? (() => 10 ** 12),
  }
}
