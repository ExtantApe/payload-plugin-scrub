# Changelog

## Unreleased

- **Package scaffolding.** TypeScript, ESM, Node 22 or newer, Vitest, build to `dist`. The package stays `private` until the first release.
- **Data types and defaults** (`src/types.ts`). 17 data types with one rule each, the defaults table for Payload field types, and `resolveField`, which places one field or reports why it can't. `number`, `date`, `select` and `radio` never default to keep outside a collection stated to hold no personal data, and a person collection needs a tag on them and on every `checkbox`.
- **Tag API.** `scrubTag`, `scrubOverride(rule, reason)` and `scrubCollection(kind, reason)`. An unknown tag, a tag on a container, an override with no reason and an override that needs a faker the type lacks all come back as untyped. An override on a `secret` is ignored and flagged.
- **Flag field** (`src/flag.ts`). `flagField()` builds the `keepReal` checkbox: off by default, host-supplied access, an eligibility check that fails closed, a validate hook that refuses a flag on an ineligible record, and an `onFlagChange` hook that runs on a real change.
- **Fakers** (`src/fakers`). HMAC-SHA256 under a random per-run key for email, person name, organization name, phone, street address, personal URL and unique text. Text, postal code, coordinate, point and birth date rules. Every function throws on a value of the wrong type and on a missing or short key.
  - Tested: 67 unit tests on made-up values. Same input and key give the same fake; another key gives another fake; case, spacing and Unicode form don't change the result; empty stays empty; wrong types, bad keys, impossible dates and out-of-range coordinates are refused; birth dates keep month and year and always land on a real day, including February.
  - Not tested: the walker, the copy pipeline and anything on MongoDB (none of it exists yet); the flag field inside a running Payload config; the `afterChange` hook argument names against a live Payload version.
