# Design

`@extantape/payload-plugin-scrub` copies a production Payload database into a test database with personal data replaced by fake values. Records keep their shape, ids and links. Records the host marks as "keep real" stay as they are. MIT licensed.

This file is the design before the code. Nothing here is built yet. Where a detail is still open it is listed in the last section.

## Goals

- Give a test site data that looks and behaves like production, with the personal parts replaced.
- Decide what happens to a field from its **data type**, so a new field of a known type is covered with no edit.
- Stop the copy when a field has no type it can rely on. A guess that leaks is worse than a copy that waits for a tag.
- Let the host mark individual records as real on the copy, through a checkbox the host controls.
- Leave the source untouched, and leave the target untouched until every check has passed.
- Keep the plugin free of any one site's names. The host supplies collection names, roles, schedule and tags.

## Data types and defaults

Every field ends up with one data type, either from a tag or from a default taken from its Payload field type. Each data type has one rule.

Rules: **keep** (value stays), **fake** (replaced by a keyed, consistent fake), **text** (replaced by a fixed line that records only whether the field was empty), **coarse** (value is made less precise), **drop** (value removed).

| Data type | Rule | Notes |
| --- | --- | --- |
| `email` | fake: `<hash>@scrub.invalid` | Keyed on the normalized address, so a free-typed address elsewhere matches the account's fake. |
| `person-name` | fake: first and last name from word lists | The same input gives the same name. Also typed signatures. |
| `org-name` | fake | Companies, labs, organizations. |
| `phone` | fake: `+1 555 01xx` pattern | |
| `street-address` | fake lines and city | Region and country stay. |
| `postal-code` | coarse: first 3 characters | The length is a plugin setting. |
| `geo-point` | coarse: 1 decimal place | Payload `point` fields and latitude and longitude number pairs. About 11 km. |
| `birth-date` | coarse: month and year only | Reachable only by a tag. |
| `free-text` | text | Notes, messages, comments, bios. |
| `url-personal` | fake: `https://example.invalid/<hash>` | Social links and personal sites. |
| `upload` | keep the record; the file points at a placeholder | File bytes are never copied. File name, alt text and caption are faked or blanked on private uploads. |
| `secret` | drop | Password hashes, salts, sessions, tokens, keys, codes, payment ids, credentials. Not overridable. |
| `network-id` | drop | IP address, user agent. |
| `label` | keep | Names of things, codes, plain labels. |
| `public-url` | keep | |
| `json` | drop, unless tagged | A tagged value such as `json-structure` keeps the shape and scrubs the strings inside by the `free-text` rule. |

### Defaults from the Payload field type

| Payload field type | Default data type |
| --- | --- |
| `email` | `email` |
| `textarea`, `richText` | `free-text` |
| `point` | `geo-point` |
| `upload` | `upload` |
| `number`, `date`, `checkbox`, `select`, `radio`, `relationship`, `join` | keep |
| `group`, `array`, `blocks`, `tabs`, `row`, `collapsible`, `ui` | containers: the rule goes to the fields inside |
| `text` | `free-text` |
| `code` | no default |
| `json` | no default: dropped unless tagged |

A plain `text` field may hold a name, an email, a code or a label. With no tag the plugin scrubs it as `free-text` and lists it in the report as a field that fell to a default. A host that wants the copy to stop instead sets `strictText: true`.

An untagged `code` field and an unlabelled `json` field have no type. They stop the copy, and `findUntypedFields` reports them.

On collections the walker marks as person collections, `date`, `number`, `select` and `checkbox` also need a tag. That keeps a later birth date or birth year from defaulting to keep.

## The tag API

A field is tagged with Payload's own `custom` property:

```ts
{ name: 'toEmail', type: 'text', custom: { scrub: 'email' } }
```

Two helpers keep the spelling right:

- `scrubTag('email')` returns `{ scrub: 'email' }`.
- `scrubOverride('keep', 'reason')` returns an override. The reason string is required, and every override appears in the report.

An override can change any rule except `secret`. A host cannot weaken `secret`.

A tag on a path that no longer exists is reported as stale.

## The flag field

```ts
scrubPlugin({
  flag: { collection, name, access, isEligible, onFlagChange },
})
```

The plugin adds a checkbox to the person collection, `keepReal` by default, labelled in admin as "Keep my real data on test copies". It also adds an admin list column, a list filter and a validate hook. The default is off, so a new, migrated or imported record is unflagged.

The host decides everything about who may use it:

- `access` is a field-access function. The plugin carries no role names.
- `isEligible(doc)` returns whether this record may be flagged at all. A flag on a record that is not eligible is refused by the validate hook, and the copy scrubs the record even if the flag is set.
- `onFlagChange` runs when the flag changes. The host uses it to write its own audit entry (who, when) or to clear the flag.

The host can also pass the environment and make the field read-only everywhere except production, since a test copy receives its flags from the copy.

At copy time the plugin does not take the flag on trust. It asks the host, through a function in the copy config, for the latest flag change on each flagged record. The record is copied real only when that change exists, `isEligible(doc)` still returns true and no later change unset the flag. Anything else is scrubbed, and the report says which rule failed. The count of flagged records has a configurable ceiling, and the run stops above it.

## Subject links and mixed records

The engine needs to know which person each record belongs to. A host config maps collections to their person fields:

```ts
subject: { orders: ['customer'], notes: ['author', 'owner'] }
```

The walker also treats every relationship to a person collection as a subject link and fails when one is not listed, so a record that links several people is not missed.

Rules:

- A record keeps its real values only when **every** person it links is flagged and eligible.
- A mixed record (some linked people flagged, some not) keeps ids, links, dates and numbers. Fields of person type are scrubbed, and free text is replaced.
- The flagged person's own row stays real.
- In records that keep real values, `fake`, `text` and `coarse` are skipped. `drop` is never skipped.

## The walker

`findUntypedFields(config)` walks the built Payload config, after all plugins have run. It covers groups, arrays, blocks, tabs, localized fields and fields that other plugins add. It returns:

- every field path with no type (no tag and no default),
- every tag or override on a path that no longer exists,
- every relationship to a person collection missing from `subject`.

It is meant to run in the host's own test suite, so a new field of unclear type fails CI the day it is added. A plugin upgrade that adds fields does the same.

At copy time the engine also lists the collections found in the restored database and ignores the config's list. Version collections follow their parent's rules. A collection with no rule is dropped from the copy.

## The copy pipeline

The copy is a Node CLI, `payload-scrub copy --config scrub.config.ts`, over `mongodb`, `mongodump` and `mongorestore`.

1. Take the newest source archive. Refuse it if it is older than the host's limit.
2. Restore it into a temp database on a throwaway MongoDB.
3. Scrub in place, collection by collection, by data type.
4. Run the checks and write the report.
5. Dump the scrubbed temp database and restore it on the target cluster as a stage database.
6. Run the checks again on the stage database. Counts must match.
7. Swap the stage collections into the target one by one, by rename with drop of the old one, keeping the previous collections under a `prev` name. The host can keep a maintenance switch on until indexes are built and a smoke check passes.
8. Run the host's post-copy commands (carry-over, re-seed, index build), then drop the `prev` collections.

Most hosted MongoDB services cannot rename a whole database, so the swap works per collection.

Inputs from the host config: where the archive comes from, the temp and stage names, the allowed target names and hosts, carry-over collections, and the post-copy commands. The CLI refuses to run when the target is not on the host's allow-list. The source is never an allowed target.

### Fakes

Fakes come from HMAC-SHA256 of the normalized value, keyed with a random key made at the start of each run and discarded when the run ends. The key is never stored. Inside one run the same input gives the same fake. Across runs it does not, so an old key and a test copy cannot be used to check guessed names or emails.

### Carry-over

Hosts can name collections or documents on the target that survive a copy, such as test-only accounts and switch settings. They are set aside before the swap and restored after it.

### Things that are never copied

Fields of type `secret` are dropped for everyone, flagged records included. Webhook endpoints, connection credentials, job queues and locks are the host's to list as dropped collections. File bytes are never copied.

## Checks and report

Every check must pass. A failure stops the run before the target is touched.

1. The archive is the one the host configured and is within its age limit.
2. The target name and host are on the allow-list, and differ from the source.
3. Type coverage is complete: `findUntypedFields` returns nothing, and no collection in the data lacks a rule.
4. Document counts per collection match the source, less collections marked as not copied.
5. Leak sweep: every string in the scrubbed copy is searched for the original email, name, phone and postal values of each scrubbed person (held in memory as hashes), and for any email-shaped value that does not end in `.invalid` outside flagged records. The sweep normalizes case and Unicode and covers file names and kept strings. Zero hits.
6. No value is found in any `secret` field.
7. Each flagged record copied real passes the flag check described above.
8. Relationship integrity: no new broken links compared with the source.
9. Free space on the runner and the target covers the stage copy and the `prev` collections.
10. The stage database passes the same checks as the temp one.

The report is written as `report.json` and `report.md` and printed in the run log. It holds counts and never a real value:

- documents per collection: read, written, dropped,
- fields scrubbed per data type and per collection,
- flagged records: total, copied real, forced to scrub and why, unflagged,
- fields scrubbed by a default instead of a tag, and overrides in use,
- leak sweep result, relationship check and never-copied scan,
- the swap plan: target name, previous-copy name, counts.

`mongodump` and `mongorestore` run quietly, and their error output is kept out of uploaded artifacts, since it can print document values.

## Failed runs and clean-up

- Before anything is created, the run writes a manifest listing each path, database name and container it will create, and adds each entry as it is made.
- A `finally` step removes only what the manifest lists: the temp database, scratch files, the stage database. It does not delete by name pattern.
- A failure before the swap leaves the target untouched.
- A failure during the swap renames the collections already swapped back from `prev`, then cleans up. If the rollback fails, the report states which collections are in which state and the run ends with a failing status.
- The `prev` collections are dropped as soon as the post-copy smoke check passes, so old data does not sit on the target.
- A killed run is cleaned up by the next one, which reads the previous manifest and removes only what it lists.
- Logs and reports hold counts only.

## Repo layout

One npm package, following the Payload plugin standard.

```
src/
  plugin.ts     scrubPlugin(), adds the flag field and hooks
  flag.ts       checkbox, access, validate and onFlagChange wiring
  types.ts      data types, defaults, tag helpers
  walk.ts       findUntypedFields
  fakers/       one faker per fake type
  engine/       in-place scrub, subject and mixed-record rules
  checks/       the checks and the report writer
  cli.ts        payload-scrub copy
test/           Vitest
scripts/leak-check.sh
docs/
LICENSE         MIT
README.md
RELEASING.md
.github/workflows/ci.yml, release.yml
```

## Test plan

All tests use a local throwaway database and made-up data, and remove what they create.

- Every data type, and the Payload-type defaults.
- The same input gives the same fake within a run, and a different fake in the next run.
- Flagged, unflagged and mixed records.
- A flagged record that fails `isEligible`, or whose latest flag change is missing, is scrubbed and named in the report.
- `secret` beats any override.
- An untyped `code` or `json` field and a stale tag are both reported by the walker.
- An untagged `text` field scrubs as `free-text` and is listed, and stops the copy when `strictText` is on.
- A collection with no rule is dropped. A collection found in the database but missing from the config is dropped.
- A field added after the rules were written is scrubbed with no edit.
- A canary document whose every string is a marker proves that none survives.
- Target allow-list refusals: the source, a wrong name, a wrong host.
- A failed run leaves nothing but manifest-recorded paths, and clean-up removes them. A failed swap rolls back.
- A relationship to a person collection missing from `subject` fails the walker.

## Versioning

The plugin stays 0.x until it has seen real use. Releases follow the standard Payload plugin process in `RELEASING.md`. A change to a rule's output, such as a new fake format, is a minor version bump while 0.x and is listed in the changelog.

## Out of scope

- Reading or writing the production database. The copy reads an archive the host already made.
- Scheduling. The host runs the CLI from its own cron or workflow.
- Copying file bytes.
- Mail, webhook and job behaviour on the test site. The plugin drops the collections the host lists. A send guard on the test site is the host's.
- Databases other than MongoDB.
- Any host's role model, collection names or tag assignments.

## Open questions

1. Postal code length: 3 characters is the proposed default. Should the plugin offer a country-only mode?
2. A `contact-text` type for free-form fields that may hold an email, a phone or a name, scrubbed by what the value looks like.
3. A `reference-number` type, so tracking and shipment numbers can be faked.
4. Member and keeper ids that name a person without a name: keep by default, since links must hold. Does the host need a way to fake them?
5. Whether the engine should take a per-collection list of version collections, or always derive them from the parent's name.
6. Whether the CLI should read the source archive from a path only, or also from a URL.
