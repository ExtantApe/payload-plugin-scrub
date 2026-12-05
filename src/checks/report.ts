import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ScrubReport } from '../engine/report.js'
import type { CheckResult } from './types.js'

// The run report. It holds counts, collection names, field paths and the host's own reasons. It never holds a stored
// value, an id or a fake. `report.json` is for tools and `report.md` is for people.

export type CopyStatus = 'passed' | 'failed' | 'refused'

export type CopyReport = {
  status: CopyStatus
  startedAt: string
  finishedAt: string
  // The step the run stopped in, when it did not pass.
  stoppedAt?: string
  // A short plain reason with no values.
  reason?: string
  // True once the run changed anything on the target database (stage collections count).
  targetTouched: boolean
  archive?: { ageHours: number; bytes: number }
  checks: CheckResult[]
  // Checks that ran again on the stage copy (check 10), by the check's id.
  stageChecks: CheckResult[]
  engine?: ScrubReport
  realEmailsKept: number
  carryOver?: Record<string, { added: number; replaced: number }>
  swap?: {
    db: string
    // `not-started`, `rolled-back`, `swapped` or `complete`.
    state: string
    collections: Array<{ name: string; prev: string | null; state: string }>
    prevDropped: boolean
    // Collections on the target the copy does not cover. They were left as they were.
    leftInPlace: number
  }
  postCopy?: Array<{ name: string; ok: boolean }>
  cleanup?: { removed: number; kept: string[]; ignored?: string[] }
}

export function writeReport(dir: string, report: CopyReport): { json: string; md: string } {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const json = join(dir, 'report.json')
  const md = join(dir, 'report.md')
  writeFileSync(`${json}.tmp`, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 })
  renameSync(`${json}.tmp`, json)
  writeFileSync(`${md}.tmp`, renderMarkdown(report), { mode: 0o600 })
  renameSync(`${md}.tmp`, md)
  return { json, md }
}

function checkLines(checks: CheckResult[]): string[] {
  const lines: string[] = []
  for (const c of checks) {
    lines.push(`- ${c.passed ? 'Passed' : 'FAILED'}: check ${c.id}, ${c.name}.`)
    const counts = Object.entries(c.counts)
    if (counts.length > 0) lines.push(`  Counts: ${counts.map(([k, v]) => `${k} ${v}`).join(', ')}.`)
    for (const p of c.problems.slice(0, 20)) lines.push(`  Problem: ${p}.`)
    if (c.problems.length > 20) lines.push(`  ${c.problems.length - 20} more problems are in report.json.`)
  }
  return lines
}

export function renderMarkdown(r: CopyReport): string {
  const out: string[] = []
  out.push('# Scrub copy report', '')
  out.push(`Result: **${r.status}**. Started ${r.startedAt}, finished ${r.finishedAt}.`)
  if (r.stoppedAt) out.push(`Stopped at: ${r.stoppedAt}.${r.reason ? ` ${r.reason}.` : ''}`)
  out.push(r.targetTouched ? 'The target database was changed.' : 'The target database was not changed.', '')
  if (r.archive) out.push(`The archive is ${Math.round(r.archive.ageHours * 10) / 10} hours old and ${r.archive.bytes} bytes.`, '')

  if (r.checks.length > 0) out.push('## Checks', '', ...checkLines(r.checks), '')
  if (r.stageChecks.length > 0) out.push('## Checks on the stage copy', '', ...checkLines(r.stageChecks), '')

  if (r.engine) {
    const e = r.engine
    out.push('## Documents', '')
    for (const [name, c] of Object.entries(e.collections)) {
      out.push(
        `- ${name} (${c.kind}, ${c.action}${c.reason ? `, ${c.reason}` : ''}): read ${c.read}, written ${c.written}, dropped ${c.dropped}.`,
      )
    }
    out.push('', '## Fields scrubbed', '')
    for (const [name, c] of Object.entries(e.collections)) {
      const types = Object.entries(c.fieldsScrubbed)
      if (types.length > 0) out.push(`- ${name}: ${types.map(([t, n]) => `${t} ${n}`).join(', ')}.`)
      if (c.unknownKeysDropped > 0) out.push(`- ${name}: ${c.unknownKeysDropped} stored keys with no field definition were dropped.`)
      if (c.unexpectedShapeDropped > 0) out.push(`- ${name}: ${c.unexpectedShapeDropped} values with an unexpected shape were dropped.`)
    }
    out.push('', '## Flagged records', '')
    out.push(
      `- Flag on: ${e.flagged.total}. Copied real: ${e.flagged.copiedReal}. Flag off: ${e.flagged.unflagged}.`,
      `- Scrubbed although flagged: no audit entry ${e.flagged.forcedToScrub['no-audit-entry']}, latest change not flagged ${e.flagged.forcedToScrub['latest-change-not-flagged']}, not eligible ${e.flagged.forcedToScrub['not-eligible']}.`,
      `- Flagged records that kept a real email: ${r.realEmailsKept}.`,
    )
    out.push('')
    if (e.fellToDefault.length > 0) out.push('## Fields that fell to a default', '', ...e.fellToDefault.map((p) => `- ${p}`), '')
    if (e.overrides.length > 0) out.push('## Overrides in use', '', ...e.overrides.map((o) => `- ${o.at}: ${o.rule}. ${o.reason}`), '')
    if (e.collectionStatements.length > 0) {
      out.push('## Collection statements', '', ...e.collectionStatements.map((s) => `- ${s.slug}: ${s.kind}. ${s.reason}`), '')
    }
  }

  if (r.realEmailsKept > 0) {
    out.push('## Mail', '', `${r.realEmailsKept} flagged records kept a real email. A kept real email can receive real mail from the test site. Stop outgoing mail there before the first copy.`, '')
  }
  if (r.carryOver) {
    out.push('## Carry-over', '')
    for (const [c, n] of Object.entries(r.carryOver)) out.push(`- ${c}: ${n.added} documents carried over, ${n.replaced} scrubbed rows replaced.`)
    out.push('')
  }
  if (r.swap) {
    out.push('## Swap', '', `- Target database: ${r.swap.db}. State: ${r.swap.state}.`)
    for (const c of r.swap.collections) out.push(`- ${c.name}: ${c.state}${c.prev ? `, previous copy ${c.prev}` : ''}.`)
    out.push(`- Previous copies dropped: ${r.swap.prevDropped ? 'yes' : 'no'}.`, `- Collections on the target that the copy does not cover, left as they were: ${r.swap.leftInPlace}.`, '')
  }
  if (r.postCopy) {
    out.push('## Post-copy commands', '', ...r.postCopy.map((p) => `- ${p.name}: ${p.ok ? 'ok' : 'FAILED'}.`), '')
  }
  if (r.cleanup) {
    out.push('## Clean-up', '', `- Removed ${r.cleanup.removed} items listed in the manifest.`)
    for (const k of r.cleanup.kept) out.push(`- Kept: ${k}.`)
    for (const k of r.cleanup.ignored ?? []) out.push(`- Ignored: ${k}.`)
    out.push('')
  }
  return out.join('\n')
}
