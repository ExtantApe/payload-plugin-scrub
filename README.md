# payload-plugin-scrub

Scrub for Payload: copy production into test with personal data replaced by consistent fake values, flagged test accounts kept as they are, and a copy that stops on any field the map doesn't cover.

**Status:** early. Only the parts that need no database exist so far: the data types, the tag helpers, the flag field definition and the fake-value generators. They pass unit tests on made-up values. The walker, the copy command and anything that touches MongoDB are not written, and nothing has run against a real database.

## What it does

So far, as a library:

- **Data types and defaults.** 17 data types, each with one rule (keep, fake, text, coarse, drop, placeholder or structure), and a default for each Payload field type. `resolveField` places one field, and returns `untyped` for anything it can't place, such as an untagged `code` or `json` field.
- **Tags.** `scrubTag`, `scrubOverride` and `scrubCollection` write the `custom` property. An override needs a reason and can't change a `secret`.
- **Flag field.** `flagField()` returns a checkbox definition, off by default. The host must supply `access`, and a way to read the stored record (`readRecord` or the collection slug). Turning the flag on checks the record as stored and as it will be after the save. With no `isEligible`, no record can be flagged.
- **Fakers.** Keyed by a random per-run key, so one input gives one fake inside a run and a different one in the next. Email, person name, organization, phone, street address (the city is a real US city by default, or a made-up one if you set `cityNames` to `made-up`; a real name can match a real place by chance), personal URL, postal code, coordinates and birth date.

The design for the rest is in `docs/design.md`.

## Install or build

Not published yet. To build from a clone: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. Node 22 or newer.

## Commands

## License

MIT. Copyright (c) 2026 EXTANT APE. See `LICENSE`.
