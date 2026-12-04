# Design

`@extantape/payload-plugin-scrub` copies a production Payload database into a test database with personal data replaced by fake values. Records keep their shape, ids and links. Records the host marks as **keep real** stay as they are. MIT licensed.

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
| `birth-date` | coarse: the real month and year stay, the day is made up (owner, 2026-12-03) | Reachable only by a tag. The made-up day comes from the keyed hash, so it is stable inside one run and always a valid day for that month. |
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
| `checkbox`, `relationship`, `join` | keep |
| `number`, `date`, `select`, `radio` | keep inside a collection tagged as holding no personal data; anywhere else the walker fails until the field is tagged (see below) |
| `group`, `array`, `blocks`, `tabs`, `row`, `collapsible`, `ui` | containers: the rule goes to the fields inside |
| `text` | `free-text` |
| `code` | no default |
| `json` | no default: dropped unless tagged |

A plain `text` field may hold a name, an email, a code or a label. With no tag the plugin scrubs it as `free-text` and lists it in the report as a field that fell to a default. A host that wants the copy to stop instead sets `strictText: true`.

An untagged `code` field and an unlabelled `json` field have no type. They stop the copy, and `findUntypedFields` reports them.

A `number`, `date`, `select` or `radio` field can hold a birth year, a salary, a gender or a latitude and longitude pair, so it never defaults to keep on its own. These rules decide where it can:

- **Person collections:** every auth collection is a person collection automatically. A host list of further person collections can only add to them, never remove one. In a person collection these four types, and `checkbox`, need a tag.
- **Other collections:** the walker fails on a `number`, `date`, `select` or `radio` it can't place, unless the collection carries `scrubCollection('no-personal-data')`. That tag lets the four types default to keep inside it. The tag is a host's statement about the whole collection, and it appears in the report with its reason.
- **Number pairs:** a latitude and longitude pair is detected before the number default applies and is treated as `geo-point`.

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

`isEligible` is required and pure. If the host leaves it out, nothing is eligible. It runs in the CLI over the raw document, so it cannot use `req` or a database.

The host can also pass the environment and make the field read-only everywhere except production, since a test copy receives its flags from the copy.

### The flag check at copy time

At copy time the plugin does not take the flag on trust. The copy config holds one host function:

```ts
latestFlagChanges({ db, collection, ids }) // Map<id, { at, by, flagged }>
```

- It is batched: one call per collection, with the ids of every record whose flag is set.
- It receives only the handle of the **restored temp database** and reads nothing else. It never reads production or the target.
- It runs before step 3 of the pipeline scrubs the audit collection, because the audit entries are real values until then.
- It returns the latest change per id. The host returns only changes that were authorized when they were made, since the plugin cannot replay old access rules.

A record is copied real only when the document's current flag is true, the latest change exists and says `flagged: true`, and `isEligible(doc)` still returns true. A flag changed by a migration or a direct write has no audit entry, so the record is scrubbed. Anything else is scrubbed too, and the report says which rule failed. The count of flagged records has a required ceiling, set to a small example value in the docs, and the run stops above it.

### What a flagged record keeps

Flagged accounts keep everything by default, email included (owner, 2026-12-03: "Keep real email"). Free text in a kept-real record is copied as written (owner, 2026-12-03: "Copy as written"). That includes a flagged person's messages and notes, with any third-party names inside them. The host owns that choice for the records it flags.

### Real email and the test site

A kept real email means the test site can send real mail to a real person. This is the host's to stop, and the docs and the CLI output say so in plain words:

- The report lists how many flagged records kept a real email.
- The docs tell the host to stop outgoing mail on the test site before the first copy: set the mail adapter to a log-only or catch-all transport in the test environment, or remove the mail credentials there.
- Carry-over, post-copy commands and scheduled jobs on the test site are covered by the same warning.

Proposal, awaiting the owner: the plugin also asks the host to attest a send guard in the copy config (a short string saying how mail is stopped), and the report quotes it. The run refuses to keep any real email when the attestation is missing. This is Simon's proposal (bottle 00428) and waits for the owner.

## Subject links and mixed records

The engine needs to know which person each record belongs to. A host config maps collections to their person fields:

```ts
subject: { orders: ['customer'], notes: ['author', 'owner'] }
```

The walker also treats every relationship to a person collection as a subject link and fails when one is not listed, so a record that links several people is not missed.

Rules:

- A record keeps its real values only when it links **at least one** person and every person it links is flagged and eligible. A record that links nobody never counts as flagged and is scrubbed. This includes an order or note that names a person only in a plain text field or a rich text node.
- A mixed record (some linked people flagged, some not) keeps ids, links, dates and numbers. Fields of person type are scrubbed, and free text is replaced.
- The flagged person's own row stays real.
- In records that keep real values, `fake`, `text` and `coarse` are skipped. `drop` is never skipped.
- A kept-real record keeps its email and its free text as written (see the flag section).

## The walker

`findUntypedFields(config)` walks the built Payload config, after all plugins have run. It covers groups, arrays, blocks, tabs, localized fields and fields that other plugins add. It returns:

- every field path with no type (no tag and no default),
- every tag or override on a path that no longer exists,
- every relationship to a person collection missing from `subject`.

It is meant to run in the host's own test suite, so a new field of unclear type fails CI the day it is added. A plugin upgrade that adds fields does the same.

At copy time the engine also lists the collections found in the restored database and ignores the config's list. A collection with no rule is dropped from the copy.

### Stored keys, globals and Payload's own collections

The walker reads the config, but documents also hold keys from removed fields, old block types and legacy imports. These rules close that gap:

- **Unknown keys:** a stored key with no field definition is dropped, and the report counts the drops per collection.
- **Globals:** each global is walked and scrubbed like a collection, and a global with no rule is dropped.
- **Version collections:** they hold full snapshots under `version.*`. The parent's walk applies to that prefix, and a version collection whose parent is missing is dropped.
- **Payload's own collections:** each has one stated rule. `payload-preferences` and `payload-locked-documents` are dropped. `payload-migrations` is kept, since it holds names and batch numbers only. `payload-jobs` is dropped, and the host can list further job collections as dropped. Auth collections follow the `secret` rule for their system fields.

## The copy pipeline

The copy is a Node CLI, `payload-scrub copy --config scrub.config.ts`, over `mongodb`, `mongodump` and `mongorestore`.

1. Take the newest source archive. Refuse it if it is older than the host's limit.
2. Restore it into a temp database on a throwaway MongoDB.
3. Read the flag changes with `latestFlagChanges`, then scrub in place, collection by collection, by data type. The flag read always comes first, because the scrub changes the audit collection.
4. Run the checks and write the report.
5. Dump the scrubbed temp database and restore it on the target cluster as a stage database.
6. Run the checks again on the stage database. Counts must match.
7. Check that maintenance mode is on. The swap refuses to start unless it is (owner, 2026-12-03: "Required (Recommended)"). Then swap each collection: rename the live one to its `prev` name, then rename the stage one to the live name. A collection is briefly missing between the two renames, which is why maintenance mode is required. The state of each collection is written to the swap journal as it changes. The host keeps maintenance mode on until indexes are built and the smoke check passes.
8. Run the host's post-copy commands (carry-over, re-seed, index build). Drop the `prev` collections only after every command has succeeded. If one fails, keep `prev` and report it.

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
- A swap journal sits beside the manifest. It holds one state per collection: untouched, old moved to `prev`, new in place, or done.
- A failure during the swap reads the journal and renames the collections already swapped back from `prev`, then cleans up. If the rollback fails, the report states which collections are in which state and the run ends with a failing status.
- Clean-up may drop temp and stage. It never drops a `prev` collection while the journal shows a swap that is not done. In that state it rolls back from `prev` or stops and reports, and it leaves `prev` alone.
- `prev` collections are dropped only after every post-copy command has succeeded. If one fails, they stay and the report says so.
- A killed run is cleaned up by the next one, which reads the previous manifest and journal. It removes only temp and stage, and rolls back or stops on `prev` as above.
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
- A run killed mid-swap leaves `prev` in place, and the next run rolls back from it or stops. Clean-up never drops `prev` while the journal shows an unfinished swap.
- The swap refuses to start with maintenance mode off.
- A record that links no person is scrubbed, including one that names a person only in a text or rich text field.
- A stored key with no field definition is dropped and counted. Globals and Payload's own collections follow their stated rules, and `version.*` follows the parent's walk.
- A `number`, `date`, `select` or `radio` field in an untagged non-person collection fails the walker. The same field in a collection tagged as holding no personal data keeps.
- `latestFlagChanges` receives only the temp database handle and runs before the scrub. A flag with no audit entry is scrubbed.
- A flagged record keeps its real email and its free text as written. A birth date keeps its real month and year, and only the day changes.
- A relationship to a person collection missing from `subject` fails the walker.

## Versioning

The plugin stays 0.x until it has seen real use. Releases follow the standard Payload plugin process in `RELEASING.md`. A change to a rule's output, such as a new fake format, is a minor version bump while 0.x and is listed in the changelog.

## Out of scope

- Reading or writing the production database. The copy reads an archive the host already made.
- Scheduling. The host runs the CLI from its own cron or workflow.
- Copying file bytes.
- Mail, webhook and job behavior on the test site. The plugin drops the collections the host lists. A send guard on the test site is the host's, and the docs warn that a kept real email can receive real mail.
- Databases other than MongoDB.
- Any host's role model, collection names or tag assignments.

## Open questions

Ruled by the owner on 2026-12-03 and folded in above: real email for flagged accounts, free text in kept-real records, birth dates as month and year with a made-up day, and maintenance mode required for the swap. Still open and waiting for the owner: the send-guard attestation proposal in the flag section.

1. Postal code length: 3 characters is the proposed default. Should the plugin offer a country-only mode?
2. A `contact-text` type for free-form fields that may hold an email, a phone or a name, scrubbed by what the value looks like.
3. A `reference-number` type, so tracking and shipment numbers can be faked.
4. Member and keeper ids that name a person without a name: keep by default, since links must hold. Does the host need a way to fake them?
5. Whether the engine should take a per-collection list of version collections, or always derive them from the parent's name.
6. Whether the CLI should read the source archive from a path only, or also from a URL.
