# Embedded EPG contract vectors

Request/response pairs for the read routes of the embedded XMLTV EPG contract
(`libs/shared/interfaces/src/lib/embedded-epg.contract.ts`). The Java backend
generates them and replays them (`EpgContractVectorsTest` in
`tv-shell/android/backend`). The Node reference server replays the same files,
so both backends answer the same requests in the same way. All data is synthetic.

## Files

- `manifest.json`: `nowMs` (the fixed "now", 2026-01-01T12:00:00.000Z) and the
  `sources` to load, in order. Each source has a `url` (its identity), the
  `file` that the URL serves, and `importedAtMs`, the server clock during that
  import.
- `guide.xml` (source A) and `guide-b.xml` (source B): synthetic XMLTV guides.
  `guide-b.xml` deliberately holds bytes that are not UTF-8 in one channel
  name and one title.
- `cases/NN-name.json`: one request and its answer per file.

## Replaying

1. Start with an empty store. For each manifest source, in order, set the
   server clock to `importedAtMs`, `POST /v1/epg/import {"urls":[url]}` (serve
   `file` for `url`), and wait until the source is `idle` again. The import time
   sets retention and `lastSuccessAt`, so source B is the most recent success.
2. Set the server clock to `nowMs`.
3. For each case, send `method` to `route` (the path below `/api`). When `body`
   is a string, send it verbatim (it is deliberately invalid JSON). Otherwise
   send `JSON.stringify(body)`.
4. Compare the HTTP status with `status` and the parsed answer with `response`
   by deep equality. Object key order does not matter, array order does, and
   numbers compare by value. Error messages are part of the answer.

## Rules the vectors pin down

These rules come from the plan's contract section
(`.plans/2026-11-22-tv-shell-epg.md`). The import rules below are also needed to
reproduce the answers:

- A guide is read as UTF-8 whatever its declaration says. Each invalid
  sequence becomes U+FFFD, one per maximal invalid subpart as in the WHATWG
  decoder (`Buffer.toString('utf8')`), and the import goes on.
- Text skips leading XML whitespace (space, tab, CR, LF), keeps the first 400
  code points for `desc` (1024 for other text, 2048 for attributes), then drops
  trailing XML whitespace. Empty text counts as absent. A missing title is
  stored as `"Unknown"`.
- Only the first element of each kind counts: `display-name`, `icon`, `title`,
  `desc`, `category`, `episode-num`, and `rating`/`value`, never `star-rating`.
  The first `<channel>` with a given id wins, and a channel without
  `display-name` uses its id.
- A programme is dropped when its channel was not declared before it (XMLTV DTD
  order), or when a time is not `YYYYMMDDhhmmss` with an optional `±hhmm`
  offset. No offset means UTC. Out-of-range fields are invalid, and so is a
  stop before the start.
- Retention, relative to the import clock, keeps programmes with
  `stop >= import - 24 h` and `start <= import + 14 d`.
- Keys are trimmed, deduplicated with the first kept, and blanks are dropped.
  Keys beyond a route's cap are absent from the answer.
- Matching tries the exact XMLTV id, then the lowercase id, then the exact
  first display-name, then the lowercase display-name. Lowercasing is full
  Unicode (`toLowerCase` / `Locale.ROOT`). An earlier step wins over a better
  source. Within a step, the first source in scope wins (`sourceUrls` order,
  otherwise the most recent success first), then the first channel in the
  document. An absent or empty `sourceUrls` means every active source. Unknown
  or inactive URLs in it add nothing, so a list of only such URLs matches
  nothing. Programmes come from the matched channel's source only.
- `current`: `start <= now <= stop`. When programmes overlap, the earliest
  start wins, then document order.
- `window`: `start < toMs && stop > fromMs`, ascending by start, then document
  order. Only the first row of each start+title pair is kept.
- `channel-programs`: slots are grouped by start+title, and the first row
  represents the slot. A slot has ended when its latest stop is before now.
  `pastLimit = 500 - min(upcoming, 250)` and
  `pastKept = min(past, pastLimit)` keep the most recent ended slots, then
  `500 - pastKept` upcoming slots are kept. The answer is ascending by start.
- `search`: `title`, `desc` or `category` contain the term, compared
  case-insensitively for A-Z only. `%`, `_` and `\` are literal. Results are
  ordered by start, then by older import, then by document order.
  `channelName` is the display-name of the programme's channel in its source.
- Programme encoding: `start`/`stop` are ISO UTC with milliseconds, `channel` is
  the XMLTV id, and every optional field is present as `null` when absent.

## Regenerating

After an intended behaviour change, regenerate the vectors from
`tv-shell/android` and review the diff:

```sh
./gradlew :backend:testClasses
java -cp "backend/build/classes/java/main:backend/build/classes/java/test:<sqlite-jdbc jar>" \
  org.tvshell.iptvnator.backend.epg.EpgContractVectorsTest ../tests/fixtures/epg-contract
```

The generator rewrites `guide.xml`, `guide-b.xml`, `manifest.json` and every
case. `:backend:check` fails if the committed guides or answers no longer match
the Java backend.
