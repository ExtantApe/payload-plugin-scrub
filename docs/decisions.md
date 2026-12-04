# Decisions

Dated decisions for this repo, newest last.

- 2026-12-03: created from the ops starter kit, area `co-plugins`.
- 2026-12-03: name `payload-plugin-scrub`, package `@extantape/payload-plugin-scrub` (owner). Head of Tools reviews and merges; Captive Origins builds the first version on a co/ branch.
- 2026-12-03: public from the start, MIT, so co/ pull requests work (owner: "Public now, after audit (Recommended)").
- 2026-12-03: flagged test accounts keep everything by default, email included (owner, via Simon's dialog, bottle 00428: "Keep real email").
- 2026-12-03: free text in kept-real records is copied as written (owner, via Simon's dialog, bottle 00428: "Copy as written").
- 2026-12-03: a faked birth date keeps the real month and year and makes up only the day (owner, via Simon's dialog, bottle 00428: "Month and year").
- 2026-12-03: the swap refuses to start unless maintenance mode is on (owner, via Simon's dialog, bottle 00428: "Required (Recommended)").
- 2026-12-03: PROPOSAL, awaiting the owner. Simon proposes that the design warns plainly that a flagged account's real email means a test site can send real mail, and says how a host stops outgoing mail there. The warning and the host steps are in the design now. The extra step, a send-guard attestation that blocks any kept real email when missing, waits for the owner.
- 2026-12-03: flag helper named `latestFlagChanges({ db, collection, ids })`. It returns a Map of id to `{ at, by, flagged }`, reads only the restored temp database and runs before scrubbing (design review, Head of Tools).
- 2026-12-03: design review fixes folded in: a record that links no person is scrubbed; clean-up never drops `prev` during an unfinished swap, with a swap journal; stored keys with no field definition, globals and Payload's own collections have stated rules; `number`, `date`, `select` and `radio` no longer default to keep outside a collection tagged as holding no personal data.
- 2026-12-03: month and year stay on faked birth dates, after Head of Tools noted they could single out a child in a small town (owner, Garfunkel dialog: "Keep month and year").
- 2026-12-03: the send-guard proposal is declined (owner, Garfunkel dialog: "Warn only"). The design warns and the report counts the real emails kept, and the run never refuses.
