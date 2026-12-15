# Design

`@extantape/payload-plugin-scrub` copies a production Payload database into a test database with personal data replaced by fake values. Records keep their shape, ids and links. Records the host marks as **keep real** stay as they are. MIT licensed.

This file began as the design before the code. Most of it is now built (see the README's Status for what exists and what has been run). Where a detail is still open it is listed in the last section.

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
| `phone` | fake: `+1 NXX 555 01xx x12345` pattern, with the area code (one of 48 US geographic codes from a fixed list; the number is always 555-0100 to 555-0199) and the 5-digit extension taken from the keyed hash | |
| `street-address` | fake lines and city | Region and country stay. The city is a real US city by default, or a made-up one with `cityNames: 'made-up'`. |
| `street-line` | fake: street number and name only | For an address stored in separate fields. The city, state, postal code and country fields are tagged `label` and stay as stored. The same value gives the same line as `street-address`. |
| `postal-code` | coarse: first 3 characters | The length is a plugin setting from 1 to 3, and a shorter code keeps less. |
| `geo-point` | coarse: 1 decimal place | Payload `point` fields and latitude and longitude number pairs. About 11 km. |
| `birth-date` | coarse: the real month and year stay, the day is made up (owner, 2026-12-03) | Reachable only by a tag. The made-up day comes from the keyed hash, so it is stable inside one run and always a valid day for that month. |
| `free-text` | text | Notes, messages, comments, bios. A field with a unique index (a username or slug) cannot take one fixed line, so it is faked from the keyed hash, as `email` is. The run builds the indexes on the temp database, so a duplicate key fails before step 5. |
| `url-personal` | fake: `https://example.invalid/<hash>` | Social links and personal sites. |
| `upload` | keep the record; the file points at a placeholder | File bytes are never copied. The upload system fields (`filename`, `url`, `sizes.*.filename`) can hold personal names, so file names are blanked or faked on every upload collection, and kept only on a collection the host tags public. Alt text and caption follow the `free-text` rule. |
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
| `checkbox`, `relationship`, `join` | keep; in a person collection a `checkbox` needs a tag (see below). The plugin's own flag field is exempt. |
| `number`, `date`, `select`, `radio` | keep inside a collection tagged as holding no personal data; anywhere else the walker fails until the field is tagged (see below) |
| `group`, `array`, `blocks`, `tabs`, `row`, `collapsible`, `ui` | containers: the rule goes to the fields inside |
| `text` | `free-text` |
| `code` | no default |
| `json` | no default: dropped unless tagged |

A plain `text` field may hold a name, an email, a code or a label. With no tag the plugin scrubs it as `free-text` and lists it in the report as a field that fell to a default. A host that wants the copy to stop instead sets `strictText: true`.

An untagged `code` field and an unlabelled `json` field have no type. They stop the copy, and `findUntypedFields` reports them.

A `number`, `date`, `select` or `radio` field can hold a birth year, a salary, a gender or a latitude and longitude pair, so it never defaults to keep on its own. These rules decide where it can:

- **Person collections:** every auth collection is a person collection automatically. A host list of further person collections can only add to them, never remove one. In a person collection these four types and `checkbox` need a tag, and an untagged one fails the walker. A minor, consent or guardian flag would show which accounts belong to children. Outside person collections `checkbox` keeps.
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


## Subject links and mixed records

The engine needs to know which person each record belongs to. A host config maps collections to their person fields:

```ts
subject: { orders: ['customer'], notes: ['author', 'owner'] }
```

The walker also treats every relationship to a person collection as a subject link and fails when one is not listed, so a record that links several people is not missed.

A link that says who handled a record, not who it is about (`reviewedBy`, `approvedBy`, `assignedTo`), is a **staff link**. List it under `staff` instead:

```ts
subject: { tickets: ['requester'] }
staff: { tickets: ['reviewedBy', 'assignedTo'] }
```

A staff link is covered, so the walker stops complaining about it, but it never decides how a record is treated. A flagged reviewer does not keep other people's records real, and an unflagged reviewer does not turn a flagged person's record into a mixed one. A link listed in neither map still fails the walker, and a path listed in both is invalid, so nothing becomes staff by accident. Leaving `staff` out gives the old behaviour.

Rules:

- A record keeps its real values only when it links **at least one** person and every person it links is flagged and eligible. A record that links nobody never counts as flagged and is scrubbed. This includes an order or note that names a person only in a plain text field or a rich text node.
- A record whose only person links are staff links links nobody, so it is scrubbed. The same holds when a collection lists only staff paths.
- A mixed record (some linked people flagged, some not) keeps ids, links, dates and numbers. Fields of person type are scrubbed, and free text is replaced.
- The flagged person's own row stays real.
- In records that keep real values, `fake`, `text` and `coarse` are skipped. `drop` is never skipped.
- A kept-real record keeps its email and its free text as written (see the flag section).

## The walker

`findUntypedFields(config)` walks the built Payload config, after all plugins have run. It covers groups, arrays, blocks, tabs, localized fields and fields that other plugins add. It returns:

- every field path with no type (no tag and no default),
- every tag or override on a path that no longer exists,
- every relationship to a person collection missing from `subject` and `staff`.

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
5. Dump the scrubbed temp database and restore it into the target database under a stage prefix, for example `_scrub_stage_<collection>`. Every rename then stays inside one database, because hosted clusters commonly refuse a rename across databases.
6. Merge the carry-over documents into the stage collections (see Carry-over), then run the checks again on the stage collections. Counts must match, less the carry-over rows.
7. Check that maintenance mode is on. The swap refuses to start unless it is (owner, 2026-12-03: "Required (Recommended)"). Then swap each collection: rename the live one to its `prev` name, then rename the stage one to the live name. A collection is briefly missing between the two renames, which is why maintenance mode is required. Before the first rename, the run looks for any `prev` collection left by an earlier run, using the journal and the prefix. If one exists, the swap refuses to start and the report names it. The host rolls back or drops it by hand, since it may hold the only old copy. The run never picks a new `prev` name. The state of each collection is written to the swap journal as it changes. The host keeps maintenance mode on until indexes are built and the smoke check passes.
8. Run the host's post-copy commands (carry-over, re-seed, index build). Drop the `prev` collections only after every command has succeeded. If one fails, keep `prev` and report it.

Most hosted MongoDB services cannot rename a whole database, so the swap works per collection inside the target database.

Inputs from the host config: where the archive comes from, the temp name, the stage prefix, the allowed target names and hosts, carry-over collections, and the post-copy commands. The CLI refuses to run when the target is not on the host's allow-list. The source is never an allowed target.

A name and host string can be spoofed, since a different hostname can reach the same cluster. So the allow-list also needs a **sentinel document**, which the host places in each allowed target. The CLI checks that the sentinel exists on the target and is absent from the source archive. With no sentinel, it refuses.

The temp database holds every real value. The CLI refuses a temp host that is not loopback or an ephemeral container, and refuses any temp host equal to the source or the target. A killed run's temp data stays until the next run removes it by manifest, and a runner that is thrown away after each run avoids the wait.

### Fakes

Fakes come from HMAC-SHA256 of the normalized value, keyed with a random key made at the start of each run and discarded when the run ends. The key is never stored. Inside one run the same input gives the same fake. Across runs it does not, so an old key and a test copy cannot be used to check guessed names or emails.

### Carry-over

Hosts can name collections or documents on the target that survive a copy, such as test-only accounts and switch settings. They are set aside before the swap and merged into the stage collections, so the live site never lacks them. On a clash on `_id` or on a unique field, the carry-over document wins and the scrubbed row is dropped and counted. A carry-over document that links to a row that no longer exists is reported, and the run stops.

### Things that are never copied

Fields of type `secret` are dropped for everyone, flagged records included. Webhook endpoints, connection credentials, job queues and locks are the host's to list as dropped collections. File bytes are never copied.

## Checks and report

Every check must pass. A failure stops the run before the target is touched.

1. The archive is the one the host configured and is within its age limit.
2. The target name and host are on the allow-list, differ from the source, and the sentinel document is on the target and absent from the source. The temp host is loopback or ephemeral.
3. Type coverage is complete: `findUntypedFields` returns nothing, and no collection in the data lacks a rule.
4. Document counts per collection match the source, less collections marked as not copied.
5. Leak sweep: every string in the scrubbed copy is searched for the original email, name, phone and postal values of each scrubbed person (held in memory as hashes), and for any email-shaped value that does not end in `.invalid` outside flagged records. The sweep normalizes case and Unicode and covers file names and kept strings. Zero hits.
6. No value is found in any `secret` field.
7. Each flagged record copied real passes the flag check described above.
8. Relationship integrity: no new broken links compared with the source.
9. Free space on the runner and the target covers the stage copy and the `prev` collections.
10. The stage collections pass the same checks as the temp ones.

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
- A `finally` step removes only what the manifest lists: the temp database, scratch files, the stage collections. It does not delete by name pattern.
- A failure before the swap leaves the target untouched.
- A swap journal sits beside the manifest. It holds one state per collection: untouched, old moved to `prev`, new in place, or done.
- A failure during the swap reads the journal and renames the collections already swapped back from `prev`, then cleans up. If the rollback fails, the report states which collections are in which state and the run ends with a failing status.
- Clean-up may drop temp and stage. It never drops a `prev` collection while the journal shows a swap that is not done. In that state it rolls back from `prev` or stops and reports, and it leaves `prev` alone.
- `prev` collections are dropped only after every post-copy command has succeeded. If one fails, they stay and the report says so.
- A killed run is cleaned up by the next one, which reads the previous manifest and journal. It removes only temp and stage, and rolls back or stops on `prev` as above. A stage collection with no manifest entry left is dropped only if the stage ledger names it. A stop signal during the swap is held until the swap has rolled back, and the tools run in a process group that ends with the run.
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
- A relationship to a person collection missing from `subject` and `staff` fails the walker. A staff link never keeps a record real and never makes one mixed.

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

Ruled on 2026-12-03 and folded in above: real email for flagged accounts, free text in kept-real records, birth dates as month and year with a made-up day ("Keep month and year"), maintenance mode required for the swap, and warn only for mail. The six questions below were answered at the second design review. Nothing is open with the owner.

1. Postal code: keep 3 characters. No country-only mode until a host asks.
2. `contact-text`: skipped. Matching by what a value looks like fails open, and `free-text` replacement already covers these fields. A type for fields that must keep a validated shape can come later.
3. Reference numbers such as tracking or shipment numbers: no type. Hosts tag them `label`, or a keyed faker is added when a host needs one.
4. Ids that name a person: internal database ids stay, since links must hold. An `external-id` type, faked by keyed hash with the format kept, covers ids that mean something outside the database. A field that looks like one and has no tag fails the walker.
5. Version collections: always derived from the parent's name, and one whose parent is missing is dropped.
6. Archive source: a path only. Fetching a URL adds credentials and request risks the tool does not need.
