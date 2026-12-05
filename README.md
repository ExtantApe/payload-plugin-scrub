# payload-plugin-scrub

Scrub for Payload: copy production into test with personal data replaced by consistent fake values, flagged test accounts kept as they are, and a copy that stops on any field the map doesn't cover.

**Status:** early. The data types, tag helpers, flag field, fake-value generators, the config walker and the in-place scrub engine exist. They pass unit tests on made-up values, and the engine passes tests against a throwaway MongoDB 7 in Docker. The copy command, the swap, carry-over, the check suite and the plugin wrapper are not written. Nothing has run against a restored production archive or inside a running Payload site.

## What it does

So far, as a library:

- **Data types and defaults.** 17 data types, each with one rule (keep, fake, text, coarse, drop, placeholder or structure), and a default for each Payload field type. `resolveField` places one field, and returns `untyped` for anything it can't place, such as an untagged `code` or `json` field.
- **Tags.** `scrubTag`, `scrubOverride` and `scrubCollection` write the `custom` property. An override needs a reason and can't change a `secret`.
- **Flag field.** `flagField()` returns a checkbox definition, off by default. The host must supply `access`, and a way to read the stored record (`readRecord` or the collection slug). Turning the flag on checks the record as stored and as it will be after the save. With no `isEligible`, no record can be flagged.
- **Fakers.** Keyed by a random per-run key, so one input gives one fake inside a run and a different one in the next. Email, person name, organization, phone, street address (the city is a real US city by default, or a made-up one if you set `cityNames` to `made-up`; a real name can match a real place by chance), personal URL, postal code, coordinates and birth date.

- **Walker.** `findUntypedFields(config, options)` reads the built Payload config and returns the field paths with no type, the declared tags whose path is gone, the person links missing from `subject` and `staff`, and `subject` or `staff` entries that point at no person link. Run it in your own test suite. `isCovered(result)` is true when there is nothing to fix.
- **Engine.** `scrubDatabase({ db, config, key, ... })` scrubs a restored MongoDB database in place, collection by collection, by data type. It works on the collections it finds in the database. A collection with no rule is dropped, and so is a version collection whose parent is missing. Globals, version snapshots (`version.*`) and Payload's own collections follow the rules in the design. A stored key with no field definition is dropped and counted. A value whose shape does not fit its rule is dropped and counted. Secrets are dropped for everyone. It refuses to start when the walker finds anything, and it returns a report of counts with no stored values.
- **Flagged records.** With a `flag` option the engine reads the latest flag change for every flagged record before it scrubs anything, and keeps a record real only when the flag is exactly `true`, the latest change says flagged and `isEligible` agrees. A record that links people keeps real values only when it links at least one and every one is kept. A version snapshot is always scrubbed. The run stops when more records are flagged than `maxFlagged`.
- **Staff links.** A person link that says who handled a record (`reviewedBy`, `assignedTo`) goes under `staff`, for example `staff: { tickets: ['reviewedBy'] }`, and the link that says who the record is about stays under `subject`. A staff link never keeps a record real and never makes one mixed. A record with only staff links is scrubbed. A link listed in neither map stops the run, and so does a path in both. Without `staff`, every listed link is a subject, as before.

Limits you should know about:

- The engine changes the database you hand it. If it fails half way, throw that database away.
- A kept real email can receive real mail from a test site. Stop outgoing mail there before the first copy.
- Rich text and `json-structure` values keep their shape. A string stays only when it is a known structure word under its own key, such as `paragraph` under `type` or `h2` under `tag`. Every other string becomes the fixed text. Every number becomes 0, except in rich text, where structure numbers such as `version` and `indent` stay, but only on the Lexical node type that owns the key and inside the range Lexical writes. Number and date types of the database inside Json become 0 and the epoch date. An age, a phone number or a coordinate does not survive. Ids inside Json stay. Inside rich text, the fields of a block node count as content: no number there survives, whatever the key is called. Elsewhere in rich text the engine trusts the type a node claims, so a small number in range, such as a `value` of 5 or 2017, can stay on a node that only claims to be a list item. A number as long as a phone number cannot.
- Links, uploads, relationships and blocks in rich text lose `relationTo`, `blockType` and block `id`, which are scrubbed like other strings, so those nodes stop working in the copy. Nothing leaks. A later change will keep them.
- The engine reads the ids of a collection once, then scrubs in batches. If the document count of that collection differs at the end, it stops with an error. The check covers only the collection being scrubbed, so an insert into a finished collection or a new collection made mid-run is not caught. Copy a database nobody is writing to, and throw away any copy where a run failed. A collection holding an `_id` that is not a number or an ObjectId also stops the run, and every collection is checked before anything is written, since the id is the key and is repeated in every link.
- The engine scrubs and drops collections in whatever database it is given. It does not check that the database is a throwaway copy on a loopback address. That check belongs to the command line slice, so call the engine only on a copy.
- A fake street address keeps the real region and country. Only the street lines and the city are replaced. To keep the real city, state, postal code and country of an address stored in separate fields, tag the street field `street-line` and the others `label`. A postal code that must stay whole is tagged `label` too, since `postal-code` keeps 3 characters. Minors get the same rules as adults.
- A collection with a custom `id` field that is not a number is refused by the walker (`custom-text-id`). Payload stores that id in `_id` and repeats it in every link, so the engine cannot scrub it in place. Use the default id or a number id. A number `id` is left alone.
- The engine does not restore, dump, copy or swap anything. That is the next slice.

The design for the rest is in `docs/design.md`.

## Install or build

Not published yet. To build from a clone: `npm ci`, `npm run typecheck`, `npm test`, `npm run build`. Node 22 or newer. The database tests start a throwaway MongoDB 7 in Docker and remove it when they end. Without Docker they are skipped with a message.

## Commands

## License

MIT. Copyright (c) 2026 EXTANT APE. See `LICENSE`.
