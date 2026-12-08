# Test audit

Kept by this repo's owning session, per `~/Code/CLAUDE.md`, "Test self-audits". Newest first.

## 2026-12-07, after the city option reached the copy

- Promises covered by tests: `scrub.cityNames` in the copy config reaches the stored copy; left out or `real` gives a city from the real list; `made-up` gives a made-up city that is never on the real list, in live records and version snapshots; an unknown value stops the engine with nothing changed and stops the copy before it connects.
- Gaps added: 5 tests, in `test/engine-doc.test.ts`, `test/engine.db.test.ts` and `test/copy.db.test.ts`. The option was documented before with only faker tests, so nothing caught that the engine did not read it.
- Gaps skipped: a real site's address fields.

## 2026-12-05, after the small fixes

- Promises covered by tests: an inherited `subject` or `staff` entry covers no link and runs no checks, an overlap is still caught in own entries, a plain map behaves as before; a null or non-object journal or manifest entry stops the read with the position in the message.
- Gaps added: 5 walker tests and 4 state file tests.
- Gaps skipped: a post-copy command surviving a real SIGKILL (a README note only; the code adds no watchdog for it).

## 2026-12-05, after staff links

- Promises covered by tests: a link under `staff` is covered by the walker and a link listed nowhere still fails; staff entries that name no collection, no person link, or a path also under `subject` are invalid; leaving `staff` out or empty gives the same result as before; a flagged reviewer keeps neither another person's record nor a record with only staff links; an unflagged reviewer does not make a flagged person's record mixed; the unmarked default still counts a reviewer as a subject; a missing or doubled listing stops the run before anything is written.
- Gaps added: the 7 tests above, in `test/walk.test.ts` and `test/engine.db.test.ts`. 194 tests in all.
- Gaps skipped: a polymorphic or many-valued staff link (the engine never reads staff paths, so the subject tests for those shapes cover the reader); a real site's reviewer fields.

## 2026-12-05, round 3: after the second review

- Promises covered by tests: a stop signal never drops the stage collections once the swap has started, and the swap finishes its collection and rolls back before the exit (real SIGTERM and SIGINT at the first rename, between the two renames of one collection and after the last rename); the dump and restore tools do not outlive a killed run, and the next run clears only the stage collections the ledger names (real SIGKILL during the stage restore, with and without the manifest, and a look-alike collection that is left and refused); a manifest path is judged by its real path (a link, and a `link/..` path, leave outside files alone); percent-coded option names and values in the temp string are refused; a journal with names off the stage and prev prefixes, or for another database, is refused by the rollback and the drop of previous copies with nothing touched (unit tests on a database that fails if used, and a full run on a hand-edited journal).
- Gaps added: all of the above, in `test/hardening.test.ts` and `test/hardening.db.test.ts`. 296 tests in all. Each new test failed against the code before the fixes.
- Gaps skipped: the watchdog on Linux (macOS only here); a kill during a post-copy command or the dump; a parent killed while a signal is deferred, which the existing SIGKILL swap tests already cover through the journal.

## 2026-12-05, round 2: after the second round of copy changes

- Promises covered by tests: only mapped collections reach the target (an archive with `system.js` leaves nothing behind, finished or refused, and the unit for removing system collections); check 9 fails on every value that is not a finite number of bytes, in unit tests and in a full run each; a kill at any swap step leaves a journal that reads as unfinished and the next run puts every live collection back (real SIGKILL at seven points, plus a simulated stop between the first rename and the journal write); a carry-over document that replaces a linked row stops the run with the target untouched, and one that replaces an unlinked row does not; the temp connection string refuses srv, proxy, replica set, load balancer and undiscovered multi-host strings, and a server that reports a non-loopback member is refused; clean-up leaves alone a manifest entry that names a live collection, another database, the target database or a folder outside the scratch folder; SIGINT and SIGTERM during the scrub remove the temp database, the scratch folder and the manifest, write a report that names the signal and exit 130 or 143; the scrubbed archive and the tool config files are mode 0600, even when the dump file existed before with a looser mode.
- Gaps added: all of the above, in `test/hardening.test.ts` and `test/hardening.db.test.ts`. 276 tests in all. Two of the new tests were run with the fix taken out, and failed: the kill right after the first rename, and the `system.js` test.
- Gaps skipped: a `hello` answer from a real server with members elsewhere (the check is tested on made-up answers, and a real loopback answer is accepted); a kill during the rollback or the stage restore, which the same rollback-by-inspection covers; a signal during a post-copy command; the effect of `fsync` itself, which needs a power cut.

## 2026-12-05: after the copy command, checks and swap

- Promises covered by tests: every refusal in the design (archive age and URL, target database and host off the allow-list, source as target, no sentinel, sentinel in the source, temp host not loopback or equal to the target or source, maintenance mode off, previous copies left, a temp database the run did not make); a failed check leaves the target untouched; each of the checks fails on the thing it is for (leak sweep, secrets, counts, links, flags, space); the report and the logs hold no stored value (a canary run, a failing post-copy command that names an email, a damaged archive); a failed swap rolls back; a killed swap leaves previous copies and the next run rolls back or stops; clean-up removes only what the manifest lists and leaves look-alike names; the previous copies drop only after every post-copy command; carry-over wins on `_id` and unique keys, and a break in links stops the run; the command line exit codes and the dynamic import of the config.
- Gaps added: all of the above, in `test/guard.test.ts`, `test/copy.db.test.ts` and `test/checks.db.test.ts`. 228 tests in all.
- Gaps skipped: a gzip archive and a hosted cluster (needs a real service); a replica-set target and views in the archive (the engine drops views, and the pipeline has no code specific to them); rollback of a collection the target never had, beyond the swap that was killed on one (it follows the same branch); every unit of the report text (the canary run covers it); the speed and memory of the leak sweep on large collections (it holds hashes only, but it has not been measured).
## 2026-12-05, after the street-line type

- Promises covered by tests: `street-line` fakes only the street number and name, gives the same line as a `street-address` tag for the same value, and leaves an empty value empty; a document with a `street-line` field fakes name, line and phone and keeps city, state, postal code and country tagged `label`.
- Gaps added: the two tests above, in `test/fakers.test.ts` and `test/engine-doc.test.ts`. 187 tests in all.
- Gaps skipped: postal-code handling for minors (same rules as adults by the owner's ruling, nothing to test beyond the adult case); a real site's address fields.

## 2026-12-04, round 7: after the fourth review

- Promises covered by tests: a rich text number survives only on the node type that owns its key and inside Lexical's range (a list item `value` of a phone number, a made-up node type, an untyped node, an out-of-range `format` and a key on the wrong node type all become 0, and the real structure numbers of root, paragraph, text, list, list item and table cells stay); an `_id` that is binary, an object or a date stops the run like a text one; a bad `_id` in a later collection means no earlier collection is written.
- Gaps added: the three tests above, in `test/engine-doc.test.ts` and `test/engine.db.test.ts`. 180 tests in all.
- Gaps skipped: every Lexical node type from plugins other than Payload's default set (they fall to 0, which is the closed answer); an insert into a finished collection mid-run (documented in the README).

## 2026-12-04, round 6: after the third security review

- Promises covered by tests: no number survives inside a rich text block's `fields`, whatever the key, while Lexical's own node structure numbers (`version`, list `start`, listitem `value`) stay; a stored text `_id` stops the run before that collection is changed.
- Gaps added: both tests above, in `test/engine-doc.test.ts` and `test/engine.db.test.ts`; the mixed-id test now uses numbers and ObjectIds, since text ids are refused.
- Gaps skipped: an insert into a finished collection mid-run (documented in the README as not caught); rich text links and blocks keeping `relationTo` and `blockType` (a known limit, noted in the README and the PR).

## 2026-12-04, round 5: after the engine's third review

- Promises covered by tests: a custom id that is not a number is refused by the walker; a number id is not judged; in free-text and `json-structure` Json every number is 0, and only rich text keeps structure numbers; Decimal128, Long, Int32 and Date inside Json become 0 and the epoch while ids stay; the run stops when a document is added during it.
- Gaps added: the tests above, in `test/walk.test.ts`, `test/engine-doc.test.ts` and `test/engine.db.test.ts`.
- Gaps skipped: a document removed mid-run alone (the count check covers it by the same code path); a heavy concurrent writer (the copy is meant to be quiet, and the README says so).

## 2026-12-04, round 4: after the walker and engine

- Promises covered by tests: an untyped, unknown-tag, container-tag, strict-text and number-like field is reported at its path, through groups, arrays, blocks, tabs, rows and localized fields; a stale declared path, a person link missing from `subject` and a bad `subject` entry stop the run before anything changes; each data type's rule and an override; a secret is dropped everywhere, flagged records and version snapshots included; an unknown stored key, an unknown block type and a value of the wrong shape are dropped and counted; a flagged record is kept real only when the flag is exactly true, the latest change says flagged and it is eligible, and each failure scrubs it with its reason; the flag read runs once, first, with only the database handle; a record keeps real values only when it links at least one person and all are kept, and a record that links nobody or names someone only in text is scrubbed; mixed records are scrubbed with links intact; a version snapshot of a kept record is scrubbed; globals, Payload's own collections, views, host-dropped collections, collections with no rule and orphan version collections follow their stated rules; no marker survives a sweep of the database; the report holds no value or id; the ceiling stops the run before the read; a host function that throws leaves the database as it was.
- Gaps added: the tests above, in `test/walk.test.ts`, `test/engine-doc.test.ts` and `test/engine.db.test.ts`.
- Gaps skipped: a restored real archive and Payload's own sanitized config (the next slices run the whole copy); unique-index clashes between fakes (the write fails and the run stops, which is the intended refusal, but no test forces it yet); large collections and speed; the flag field inside a running Payload site; the leak sweep and relationship check, which belong to the checks slice.

## 2026-12-04, round 3: after the follow-up fixes

- Promises covered by tests: fake phones always end in 555-0100 to 555-0199 under one of 48 US geographic area codes from a fixed list, with at most one collision over 10,000 inputs; the flag check sees the stored record with nested groups merged, so a partial group update is judged on the whole group; arrays are replaced; prototype keys are ignored and no prototype is changed; a postal code is cut by whole characters.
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
