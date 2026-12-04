# Decisions

Dated decisions for this repo, newest last.

- 2026-12-03: created from the ops starter kit, area `co-plugins`.
- 2026-12-03: name `payload-plugin-scrub`, package `@extantape/payload-plugin-scrub` (owner). Head of Tools reviews and merges; Captive Origins builds the first version on a co/ branch.
- 2026-12-03: public from the start, MIT, so co/ pull requests work (owner: "Public now, after audit (Recommended)").
- 2026-12-03: flagged test accounts keep everything by default, email included (owner, via Simon's dialog, bottle 00428: "Keep real email").
- 2026-12-03: free text in kept-real records is copied as written (owner, via Simon's dialog, bottle 00428: "Copy as written").
- 2026-12-03: a faked birth date keeps the real month and year and makes up only the day (owner, via Simon's dialog, bottle 00428: "Month and year").
- 2026-12-03: the swap refuses to start unless maintenance mode is on (owner, via Simon's dialog, bottle 00428: "Required (Recommended)").
- 2026-12-03: flag helper named `latestFlagChanges({ db, collection, ids })`. It returns a Map of id to `{ at, by, flagged }`, reads only the restored temp database and runs before scrubbing (design review, Head of Tools).
- 2026-12-03: design review fixes folded in: a record that links no person is scrubbed; clean-up never drops `prev` during an unfinished swap, with a swap journal; stored keys with no field definition, globals and Payload's own collections have stated rules; `number`, `date`, `select` and `radio` no longer default to keep outside a collection tagged as holding no personal data.
- 2026-12-03: month and year stay on faked birth dates, after Head of Tools noted they could single out a child in a small town (owner, Garfunkel dialog: "Keep month and year").
- 2026-12-03: mail on the test site is warn only (owner, Garfunkel dialog: "Warn only"). The design warns that a kept real email can receive real mail, tells the host how to stop outgoing mail, and the report counts the real emails kept. The run never refuses over mail, and there is no send-guard attestation, since the plugin cannot verify one.
- 2026-12-03: stage collections go into the target database under a prefix, since cross-database renames fail on hosted clusters. A `prev` left by an earlier failed run stops the next swap and is reported, never replaced.
- 2026-12-03: carry-over merges into stage before the swap. The allow-list needs a sentinel document on the target, and the temp database must be loopback or ephemeral.
- 2026-12-03: upload file names are blanked or faked unless the collection is tagged public. A unique-indexed `free-text` field is faked from the keyed hash. `checkbox` keeps outside person collections. In a person collection it needs a tag and fails the walker untagged, because a minor, consent or guardian flag would show which accounts are children (Head of Tools).
- 2026-12-03: open questions 1 to 6 answered (Head of Tools, second review): 3-character postal code, skip `contact-text`, skip `reference-number`, internal ids kept with an `external-id` type, version collections derived from the parent, archive by path only.
- 2026-12-04: first code slice (types, tags, flag field, fakers) added with no Payload or database dependency, so it can be tested alone. Where the design was open: the `upload` rule is named `placeholder` and `json-structure` rule `structure`; an override can only choose `fake`, `coarse`, `placeholder` or `structure` where the data type already has that rule; an empty string stays empty in every faker; the `external-id` type is left out until a host needs it.
- 2026-12-04: the flag field's validate hook checks the record as stored, read by id through a host `readRecord` function or `req.payload.findByID`, and refuses when it cannot be read. `access` is a required function. The run key is exactly 32 bytes and not all zeros. Phones are `+1 NXX 555 01xx`, and a postal code is never returned whole.
- 2026-12-04: turning the flag on needs both the stored record and the merged result to be eligible, and the reader's record must carry the requested id. The access function grants only on an exact true. Phones add a 5-digit extension, since the reserved 555-01xx range is only 100 numbers per area code. A postal code keeps at most 3 characters.
