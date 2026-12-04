# Test audit

Kept by this repo's owning session, per `~/Code/CLAUDE.md`, "Test self-audits". Newest first.

## 2026-12-04, round 3: after the follow-up fixes

- Promises covered by tests: fake phones always end in 555-0100 to 555-0199 under an area code that is none of N11, 456, toll-free or 900, with at most one collision over 50,000 inputs; the flag check sees the stored record with nested groups merged, so a partial group update is judged on the whole group; arrays are replaced; prototype keys are ignored and no prototype is changed; a postal code is cut by whole characters.
- Gaps added: tests for each of those, including a stored record that is ineligible while the update fixes one field.
- Gaps skipped: whether Payload passes the merged document to validate, which needs a running Payload; the walker, the engine, the checks and the copy pipeline, which are not built yet.

## 2026-12-04, round 2: after the second review

- Promises covered by tests: turning the flag on needs both the stored record and the record as it will be after the save to be eligible; a reader result that is empty, an array, not an object or for another id is refused; the access function grants only on an exact true; a phone fake carries an area code, an extension and no service area code, with at most one collision over 50,000 inputs; a postal code never keeps more than 3 characters or the whole code.
- Gaps added: tests for each of those, including the update that sets the record ineligible and the flag on in one save.
- Gaps skipped: the walker, the engine, the checks and the copy pipeline, which are not built yet. The flag field inside a running Payload config is still untested.

## 2026-12-04: after the first code slice

- Promises covered by tests: one rule per data type; defaults by Payload type; `number`, `date`, `select` and `radio` need a tag or a collection statement; checkbox needs a tag in a person collection; a secret can't be weakened; an untyped `code` or `json` field is reported; same fake for the same input within a run and a new fake under a new key; birth date keeps month and year and lands on a valid day; flag is off by default, fails closed on eligibility and refuses an ineligible flag.
- Gaps added after review: the flag check runs on the stored record, not the request; access is required; own-property reads; key length and all-zero key; phone spread; short postal codes; reserved field names.
- Gaps skipped: the walker, the engine, the checks and the copy pipeline, which are not built yet.

## 2026-12-03: first audit (starter kit)

- Promises: none yet.
- Covered: none yet.
- Gaps added: none.
- Gaps skipped (and why): none.
