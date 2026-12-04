# Test audit

Kept by this repo's owning session, per `~/Code/CLAUDE.md`, "Test self-audits". Newest first.

## 2026-12-04: after the first code slice

- Promises covered by tests: one rule per data type; defaults by Payload type; `number`, `date`, `select` and `radio` need a tag or a collection statement; checkbox needs a tag in a person collection; a secret can't be weakened; an untyped `code` or `json` field is reported; same fake for the same input within a run and a new fake under a new key; birth date keeps month and year and lands on a valid day; flag is off by default, fails closed on eligibility and refuses an ineligible flag.
- Gaps added after review: the flag check runs on the stored record, not the request; access is required; own-property reads; key length and all-zero key; phone spread; short postal codes; reserved field names.
- Gaps skipped: the walker, the engine, the checks and the copy pipeline, which are not built yet.

## 2026-12-03: first audit (starter kit)

- Promises: none yet.
- Covered: none yet.
- Gaps added: none.
- Gaps skipped (and why): none.
