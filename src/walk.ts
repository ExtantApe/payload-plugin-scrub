import {
  type InvalidSubject,
  type MissingSubject,
  type PlanOptions,
  type ScrubConfigInput,
  type UntypedField,
  buildPlan,
} from './plan.js'

export type WalkResult = {
  /** Field paths with no type: no tag and no default, or a tag that cannot apply. */
  untyped: UntypedField[]
  /** `<slug>.<path>` entries from `declaredPaths` that are not in the config. */
  stale: string[]
  /** Relationships to a person collection that neither `subject` nor `staff` lists. */
  missingSubject: MissingSubject[]
  /** `subject` or `staff` entries that name no collection, no field, or a field that links no person. */
  invalidSubject: InvalidSubject[]
}

/**
 * Walks the built Payload config, after every plugin has run, and returns what the copy would stop on.
 * It covers groups, arrays, blocks, tabs, rows, localized fields and fields other plugins add.
 * Run it in the host's own test suite so a new field of unclear type fails the day it is added.
 * Payload's own collections and the collections the host lists as dropped are not walked.
 */
export function findUntypedFields(config: ScrubConfigInput, options: PlanOptions = {}): WalkResult {
  const { untyped, stale, missingSubject, invalidSubject } = buildPlan(config, options)
  return { untyped, stale, missingSubject, invalidSubject }
}

/** True when the walk found nothing to stop on. */
export function isCovered(result: WalkResult): boolean {
  return (
    result.untyped.length === 0 &&
    result.stale.length === 0 &&
    result.missingSubject.length === 0 &&
    result.invalidSubject.length === 0
  )
}
