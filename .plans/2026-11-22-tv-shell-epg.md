# XMLTV EPG in the Android TV shell

Branch: `tv-enhancements` (fork). Status: finalized after a three-lens critique
(device/Java, web integration, contract/parity/UX). Phase 0 freezes the
contract below in code before implementation starts.

## Goal

For M3U playlists, the Android TV shell gets the desktop app's XMLTV guide:

- the programme airing now under each channel name in the list;
- the per-channel schedule panel beside the player;
- the programme guide grid, usable with the remote, and its search;
- import progress in the progress panel, with readable errors;
- source status and refresh in **Playlist info → EPG sources** for the
  playlist's `url-tvg`; Settings → EPG for global URLs and Clear EPG data.

The guide comes from the playlist header (`url-tvg`, `x-tvg-url`, `tvg-url`) or
from global Settings → EPG URLs. The shell downloads, parses and stores it on
the device; nothing else is involved.

Out of scope for v1: manual EPG channel mapping, the Xtream/Stalker XMLTV
fallback, catch-up (`archiveDays`), local XMLTV files, xz guides, a nightly
schedule, and now/next in the native player's banner (Phase 5).

## Measured inputs

Real provider guide (fixtures stay synthetic; never commit its URL or data):

| | |
| --- | --- |
| Download | 31 MB gzip, `application/octet-stream`, no Content-Encoding |
| XML | 242 MB, UTF-8, all times `+0000` |
| Channels / programmes | 1955 / 387 042 over ~11 days (6 past, 5 future) |
| `<desc>` | 149 MB over 280k programmes; no `<category>`; half have `<icon>` |
| Rows in [now − 24 h, now + 4 d] | 230 164 (titles 8.7 MB; desc ≤ 400 chars ≈ 64 MB) |
| Playlist | 1095 channels, no tvg-id/tvg-name, so key = name; 1022 match the first `<display-name>` exactly; every guide channel has one name |

Device: Hisense Android TV 10 (API 29, SQLite 3.22), MT9900, 32-bit userland,
4 cores, 1.9 GB RAM (≈ 490 MB available), `largeHeap` 512 MB, 19 GB free,
WebView 157. Shell minSdk 25 (Android 7.1, SQLite 3.9). Android's SQLite caps a
statement at 999 bound parameters (sqlite-jdbc allows 250 000) and is built with
`DEFAULT_AUTOVACUUM=1` and `SECURE_DELETE`.

## Decisions

1. **Renderer seam (upstream contract A, trimmed 3b-1).** `EPG_RUNTIME_BACKEND`
   resolver token, `EpgRuntimeCapabilities`, `isElectronRuntime()` (3b-1 Task 3:
   `RuntimeCapabilitiesService` gains an `inject()`, so code that builds it with
   `new` moves to `isElectronRuntime()`), and `EpgRuntimeBridgeService`,
   `EpgSourceSettingsService`, `EpgPreferencesService` call the resolved backend.
   Electron is unchanged (default resolver = `window.electron`). 3b-1 Tasks 8–11
   (Xtream XMLTV fallback and mapping reads) are out of scope.
2. **Lazy selection, synchronous capabilities.** The shell's `app-config.js`
   (`ShellSite.java` and the Node reference) adds `"EPG_BACKEND":"embedded"` to
   `window.__IPTVNATOR_CONFIG__`. `main.ts` adds one entry to its existing
   pre-bootstrap `Promise.all`: when the flag is set,
   `import('@iptvnator/epg/data-access/embedded')` (secondary entry point) creates
   the backend once and stores it in a tiny holder. The `EPG_RUNTIME_BACKEND`
   resolver provided in `app.config.ts` returns `holder.backend ?? window.electron`.
   Nothing embedded is in the initial bundle (launch initial-bytes ratchet).
3. **Ownership = the renderer's owned set.** `EpgSourceSettingsService.reconcile`
   already computes `activeUrls` (global + every M3U playlist's `epgUrls`) from a
   full playlist read. After a successful read it calls the new optional backend
   method `retainEpgSources(activeUrls)` (TV only; Electron does not implement
   it). The TV backend drops sources outside the set at once. A URL requested
   through `fetchEpg`/`forceFetchEpg` is also owned until the next retain. Sources
   unrequested for 30 days and absent from the last retained set expire as a
   safety net. `reconcileEpgSources(urls, enabled?)` on the TV applies only the
   enabled flag, answers from memory without waiting for the import thread, and
   never blocks startup.
4. **`epgUrls` come from the web side.** The URL import path derives `epgUrls`/
   `detectedEpgUrls` from the parsed header with the shared
   `resolveM3uEpgUrlSelection` when a `/parse` result lacks them (Java and Node
   `/parse` stay unchanged). An embedded-runtime-only backfill does the same once
   for stored M3U playlists that have no `epgUrls` property, safe to repeat,
   never touching playlists that have it.
5. **Refresh while the page lives.** In the embedded runtime, on
   `visibilitychange` → visible and every 6 h while visible, the app calls
   `EpgService.fetchEpg(sourceSettings.getFetchableSourceUrls())` without force;
   the 12 h freshness rule keeps that cheap.
6. **Storage.** SQLite behind a tiny `SqlDb` interface in the backend module:
   `AndroidSqlDb` (app module, `SQLiteDatabase.openDatabase(path, null,
   CREATE_IF_NECESSARY | ENABLE_WRITE_AHEAD_LOGGING)`, no `SQLiteOpenHelper`) and
   `JdbcSqlDb` (`org.xerial:sqlite-jdbc`, test only). SQL limited to SQLite 3.9:
   no UPSERT, window functions, JSON1, FTS5, `RETURNING`, generated columns, row
   values. **Every statement binds at most 900 parameters**; `JdbcSqlDb` throws
   above 999 so tests fail as the device would.
7. **Concurrency.** WAL on both implementations. Every write runs on the
   EpgService executor (one thread); request threads only read, each read a
   single autocommit statement, never a transaction. `JdbcSqlDb`: one write
   connection behind a lock plus one read connection per calling thread. No
   network or parser call runs inside a transaction: the importer buffers a batch
   in memory and opens the transaction only to flush it.
8. **Atomic import by generation.** A persisted counter `next_gen` gives each
   import a new generation (also its progress `generation`, so it never
   decreases, across clears too). The importer records `importing_gen` on the
   source, writes rows under it, and publishes by setting `active_gen` in one
   short transaction. The old generation is deleted in chunks 30 s later (after
   the longest renderer read); unpublished generations are deleted by the first
   executor task at startup. A failed, cancelled or killed import leaves the
   previous guide active.
9. **Retention.** Keep programmes with `stop ≥ import − 24 h` and
   `start ≤ import + 14 d`; store the first value of each element; truncate
   `desc` to 400 code points while reading. If retention keeps 0 programmes, or
   under 5 % of the parsed ones (clock not synced yet), do not publish: error
   `epg_empty`, the old guide stays. A `lastSuccessAt` in the future (> 10 min)
   counts as stale.
10. **Matching = desktop.** Renderer key (tvg-id → tvg-name → name), trimmed.
    Ladder per key over the active generations in scope: exact XMLTV id, then
    lowercase id, then exact first display-name, then lowercase display-name
    (`toLowerCase(Locale.ROOT)`; a superset of desktop's ASCII `NOCASE`). Answers
    keyed by the requested key.
11. **Freshness = desktop.** `fetchEpg` without force skips sources with a success
    in the last 12 h; `checkEpgFreshness(urls, maxAgeHours = 12)`.
12. **Progress.** The client polls `status` at 1 s while a `fetchEpg` waits or any
    source is queued/loading, otherwise only once on `visibilitychange` →
    visible. The first read is a silent baseline. Events go only to URLs this page
    requested, only for generations not yet seen: `queued` (position), `loading`
    (stats), then `complete` when `lastSuccessAt` moved, `error`, or `cancelled`
    (also when a seen source disappears, e.g. after a clear). Error events carry a
    translated `error` text and never set `errorCode` (reserved for the two
    security codes). Each `rejected` URL gets a synthetic `error` event.
13. **Errors are readable.** `EmbeddedEpgErrorCode` → new i18n keys
    `EPG.IMPORT_ERROR.<CODE>` in every locale; `pnpm run i18n:validate` gates it.
14. **Search links.** The contract keeps `channel` = XMLTV id and adds
    `channelName`. `M3uEpgGuideSource.searchPrograms` links a hit to a row with
    the same ladder (exact id, folded id, exact `channelName`, folded
    `channelName` against the row's `epgKey`). This also fixes desktop, so the
    release note says so.
15. **TV-only settings rows.** "Prefer uploaded EPG over Xtream" shows only when
    `isElectronRuntime()` (the Xtream XMLTV fallback is desktop-only); the
    local-path examples in Settings → EPG show only with `supportsFilePicker`.

## Embedded EPG HTTP contract (frozen in phase 0)

`libs/shared/interfaces/src/lib/embedded-epg.contract.ts`, exported from the
barrel. Served under `/api/v1/epg/*` (TvShellServer strips `/api`). Keyed reads
are POST with JSON bodies; URLs never travel in query strings. Every answer:
`application/json`, `Cache-Control: no-store`.

```ts
export const EMBEDDED_EPG_ROUTES = {
    status: '/v1/epg/status',                     // GET
    settings: '/v1/epg/settings',                 // PUT
    retain: '/v1/epg/retain',                     // POST
    import: '/v1/epg/import',                     // POST → 202
    clear: '/v1/epg/clear',                       // POST
    current: '/v1/epg/current',                   // POST
    metadata: '/v1/epg/metadata',                 // POST
    channelPrograms: '/v1/epg/channel-programs',  // POST
    window: '/v1/epg/window',                     // POST
    coverage: '/v1/epg/coverage',                 // POST
    search: '/v1/epg/search',                     // POST
} as const;

export const EMBEDDED_EPG_LIMITS = {
    importUrls: 20, sources: 20, retainUrls: 100,
    currentKeys: 500, metadataKeys: 500, windowKeys: 100, coverageKeys: 2000,
    channelPrograms: 500, channelProgramsPast: 250, searchLimit: 50,
    bodyBytes: 256 * 1024, freshHours: 12, sqlParams: 900,
} as const;

export const EMBEDDED_EPG_ERROR_CODES = {
    HttpStatus: 'epg_http_status', Network: 'epg_network', Timeout: 'epg_timeout',
    TooLarge: 'epg_too_large', ParseFailed: 'epg_parse_failed', Empty: 'epg_empty',
    TooManySources: 'epg_too_many_sources', InvalidUrl: 'epg_invalid_url',
    Storage: 'epg_storage',
} as const;

export interface EmbeddedEpgSourceStatus {
    url: string;               // exactly as requested (trimmed)
    state: 'idle' | 'queued' | 'loading' | 'error';
    generation: number;        // of the latest accepted import; global, never decreases
    queuePosition?: number;    // 1-based, while queued
    stats?: { totalChannels: number; totalPrograms: number }; // while loading
    lastAttemptAt?: string; lastSuccessAt?: string;           // ISO UTC
    channels?: number; programmes?: number;                   // last success
    errorCode?: EmbeddedEpgErrorCode;
    errorHost?: string;        // host only
}
export interface EmbeddedEpgStatus {
    revision: number;          // moves after every publish, clear and retain drop
    enabled: boolean;
    sources: EmbeddedEpgSourceStatus[];
    totals: { programmes: number; databaseBytes: number };
}
// PUT settings {enabled?} → {enabled}
// POST retain {urls} → EmbeddedEpgStatus
// POST import {urls, force?} → 202 EmbeddedEpgStatus & {accepted, skipped, rejected}
// POST clear {url?} → {success: true}               ({} = all)
// POST current {channelIds, sourceUrls?, nowMs?} → Record<key, EpgProgram|null>
// POST metadata {channelIds, sourceUrls?} → Record<key, EpgChannelMetadata|null>
// POST channel-programs {channelId, sourceUrls?, nowMs?} → EpgProgram[]
// POST window {channelIds, fromMs, toMs, sourceUrls?} → Record<key, EpgProgram[]>
// POST coverage {channelIds, fromMs, toMs, sourceUrls?} → string[]
// POST search {term, limit?} → (EpgProgram & {channelName: string|null})[]
```

Semantics:

- **Common.** JSON object body, else 400 `invalid_json`/`invalid_body`; over 256
  KiB → 413 (TvShellServer allows 256 KiB on `/api/v1/epg/*`, 16 KiB elsewhere).
  Lists trimmed, deduplicated, blanks dropped; keys over a cap are ignored and
  absent from the answer. Error envelope `{message, status, code?}`; messages
  never contain URLs or values. Store not ready within 2 s or failed → 503
  `epg_storage`.
- **status.** Reads only `epg_sources` and in-memory state: `totals.programmes`
  sums stored per-source counts of active sources; `databaseBytes` =
  `page_count × page_size`.
- **settings.** `enabled` persisted; `false` cancels a running import, and
  `import` then skips everything. Queries keep answering.
- **retain.** Sources not in `urls` are dropped (metadata at once, rows later on
  the executor); a running import of one is cancelled; `revision + 1` if anything
  was dropped.
- **import.** Per URL: not http(s) or with userinfo → `rejected`; disabled →
  `skipped`; not forced and success within 12 h → `skipped`; queued or running →
  `accepted` (coalesced); else queued with a new generation → `accepted`. A 21st
  owned source → state `error`, `epg_too_many_sources`. Every listed URL counts
  as requested now (ownership).
- **clear.** Metadata-only, one short transaction (drop the source rows, or all),
  then the row deletion is queued on the executor; answers at once; cancels a
  running import of a cleared source; `revision + 1`.
- **current.** Per key, the programme with `start ≤ now ≤ stop`, `now = nowMs ??
  System.currentTimeMillis()`; earliest start on overlap; `null` when unmatched or
  nothing airing.
- **metadata.** `{id, displayName, iconUrl}` of the matched channel, else `null`.
- **channel-programs.** Slots grouped by (start, title), ended when max(stop) <
  now. `upcoming` = not ended, ascending; `past` = ended, most recent first.
  `pastLimit = 500 − min(|upcoming|, 250)`; `pastKept = min(|past|, pastLimit)`;
  `upcomingKept = 500 − pastKept`; answer = kept past + kept upcoming, ascending by
  start. Unmatched → `[]`.
- **window / coverage.** Overlap `start < toMs && stop > fromMs`; invalid window →
  `{}` / `[]`. Window: unmatched key → `[]`, over-cap key → absent; rows ascending,
  deduplicated by start|title. Coverage: requested keys with ≥ 1 programme; a
  storage error → 5xx (the client rejects; never `[]` on error).
- **search.** `title`, `desc` or `category` LIKE `%term%` with `%`, `_`, `\`
  escaped (`ESCAPE '\'`), ASCII case-insensitive (desktop parity; the Node
  reference folds A–Z only), active generations, `ORDER BY start LIMIT n`
  (1..50, default 50). Empty term → `[]`.
- **Scope.** `sourceUrls` restricts matching and programmes to those sources;
  absent → all active sources. Tie between sources: first in `sourceUrls`, else the
  most recent success.
- **EpgProgram encoding.** `start`/`stop` ISO UTC with milliseconds, `channel` =
  XMLTV id, `title` (missing → `"Unknown"`), `desc|null`, `category|null`,
  `iconUrl|null`, `rating|null`, `episodeNum|null`.

Contract vectors: phase 1b produces `tv-shell/tests/fixtures/epg-contract/`
(a synthetic `guide.xml`, request/response JSON pairs with a fixed `nowMs`);
Java tests and the Node reference both replay them.

## Java design (`tv-shell/android/backend`, package `org.tvshell.iptvnator.backend.epg`)

Files under 300 lines (400 hard). Java 11 source, Android API 25 runtime:
no `java.time`, `java.nio.file`, `String.join`, `java.util.Base64`,
`List/Map/Set.of`, `readAllBytes`, `transferTo`, `isBlank`/`strip`/`repeat`/
`lines`. A TestMain suite scans the compiled backend classes for these member
references (denylist) and fails on any.

- **`SqlDb`** — `exec`, `query → Rows`, `prepare → Stmt` (bind, execute,
  clearBindings, close), `transaction(Runnable)` (exclusive, executor thread
  only). `JdbcSqlDb` (tests): WAL, write connection + lock, ThreadLocal read
  connections, `busy_timeout`, throws above 999 placeholders. `AndroidSqlDb`
  (app): `openDatabase(... ENABLE_WRITE_AHEAD_LOGGING)`, logs
  `isWriteAheadLoggingEnabled()`.
- **`EpgSchema`** — on a new file, `PRAGMA auto_vacuum = NONE` first, then DDL;
  `PRAGMA user_version` versioning; `PRAGMA secure_delete = OFF` before every
  delete phase. Tables:
  - `epg_sources(url TEXT PRIMARY KEY, seq INTEGER, active_gen INTEGER,
    importing_gen INTEGER, generation INTEGER, last_requested_at INTEGER,
    last_attempt_at INTEGER, last_success_at INTEGER, channels INTEGER,
    programmes INTEGER, error_code TEXT, error_host TEXT)`
  - `epg_settings(key TEXT PRIMARY KEY, value TEXT)`: `enabled`, `revision`,
    `next_gen`, `retained` (JSON list of the last retained URLs)
  - `epg_channels(gen INTEGER, id TEXT, id_lower TEXT, display_name TEXT,
    name_lower TEXT, icon_url TEXT)`; indexes `(gen,id)`, `(gen,id_lower)`,
    `(gen,display_name)`, `(gen,name_lower)`
  - `epg_programmes(gen INTEGER, channel_id TEXT, start_ms INTEGER, stop_ms
    INTEGER, title TEXT, description TEXT, category TEXT, icon_url TEXT, rating
    TEXT, episode_num TEXT)`; covering index `(gen, channel_id, start_ms,
    stop_ms)` created with the schema.
  A schema test opens `JdbcSqlDb` with `auto_vacuum=FULL` and `secure_delete=ON`
  set first (Android defaults) and asserts `auto_vacuum` ends up 0.
- **`XmltvTime`** — `YYYYMMDDhhmmss[ ±hhmm]` → epoch ms by arithmetic; no offset
  = UTC; anything else → invalid (row dropped).
- **`XmltvHandler`** — SAX `DefaultHandler`. Factory: `setNamespaceAware(false)`,
  read `qName` only; set only `http://xml.org/sax/features/external-general-entities`
  and `.../external-parameter-entities` to false; any other feature only inside
  try/catch; never `FEATURE_SECURE_PROCESSING`; an `EntityResolver` that returns
  an empty `InputSource` (never null); `InputSource.setEncoding("UTF-8")` (desktop
  ignores the declared encoding too). Reads: channel `id`, first `display-name`,
  first `icon@src`; programme `start`, `stop`, `channel`, first `title`, `desc`,
  `category`, `icon@src`, `rating/value`, `episode-num`. Bounded accumulation in
  `characters()`: desc 400 code points, other texts 1 KiB, attributes 2 KiB; later
  duplicates ignored without buffering. Drops programmes of undeclared channels,
  outside retention, or with invalid times. A JDK test asserts the factory sets no
  feature outside the `http://xml.org/sax/features/` prefix except in try/catch.
- **`EpgImporter`** — `HttpFetcher.stream` → counting wrapper whose
  `available()` returns 1 until EOF (multi-member gzip on Android) → gzip sniff
  (magic `1f 8b`, up to two layers, regardless of headers) → decompressed cap
  1024 MB → SAX → in-memory batch (2000 rows or 250 ms) → flush transaction →
  publish → delayed delete. Stats every batch. `Cancellable` handle: `cancel()`
  disconnects the connection and closes the stream from another thread; a
  watchdog cancels on 5 min without progress or 30 min wall clock →
  `epg_timeout`.
- **`EpgService`** — Application-scoped. Constructor creates only a
  single-thread executor (thread priority `MIN_PRIORITY`, daemon) and an unopened
  handle. The first executor task opens the DB, migrates, deletes unpublished
  generations and expired sources. Routes wait ≤ 2 s for it, then 503. FIFO
  import queue with coalescing; status, revision, settings; catches `Throwable`
  on its thread. `reset()` (for Settings → erase, run off the UI thread): cancel,
  drain, close, `Context.deleteDatabase`-equivalent callback, reopen; routes 503
  meanwhile.
- **`EpgQueries`** — current, metadata, channel-programs, window, coverage,
  search. `EpgChannelIndex` resolves a batch of keys with one statement per ladder
  step per ≤ 900-parameter chunk; current/window run one statement per generation
  per chunk (`gen=? AND channel_id IN (…) AND start_ms<=? AND stop_ms>=?`) and pick
  in Java. Unmatched keys never read programmes. A test asserts `EXPLAIN QUERY
  PLAN` shows `USING COVERING INDEX` for current and window, and a 2000-key
  coverage across 3 sources passes under the 999 limit.
- **`EpgRoutes`** — validation and answers; `WebBackend.handle` delegates
  `/v1/epg/*` (404 when no `EpgService` is wired).
- **`HttpFetcher`** — extract the redirect/connect loop into
  `open(url, headers, timeoutMs) → HttpURLConnection`. `get()` keeps its body
  handling and both `MAX_BODY_BYTES` checks unchanged. New `stream(url, headers,
  timeoutMs, cap, BodyConsumer)` wraps the body in `EncodedBody(in, declared, cap)`,
  skips the declared-length check, decodes Content-Encoding, and runs
  `requireComplete()` after the consumer returns. Real-socket tests stream a plain
  body and a gzip body larger than `MAX_BODY_BYTES`; the existing cap tests stay.
- **Tests** (TestMain suites): the items above, plus EpgService (coalescing,
  freshness incl. future `lastSuccessAt`, retain/ownership, generation monotonic
  across clear, startup cleanup of `importing_gen`, a reader loop during an import
  that never sees a partial generation or waits longer than a batch), routes
  (validation, 413, envelopes, 503), and a child JVM under `-Xmx96m` importing a
  generated ~150 MB guide including one 50 MB `<desc>`.

App module: `AndroidSqlDb`; `ShellApp` creates the `EpgService` (DB path from
`getDatabasePath("epg.db")`, opened on the executor) and passes it to every
`TvShellServer`/`WebBackend`; `TvShellServer` 256 KiB body cap for
`/api/v1/epg/*`; `ShellSite` adds the `EPG_BACKEND` flag (update `ShellSiteTest`);
Settings → erase calls `EpgService.reset()` on a background thread; logs only
through `DiagnosticRedactor`, hosts only.

## Web design

- `libs/shared/interfaces`: `epg-runtime-backend.ts` (contract A list +
  `setEpgEnabled` + `retainEpgSources`), `embedded-epg.contract.ts`;
  `ElectronBridgeApi` gains optional `retainEpgSources?(urls: string[])`.
- `libs/services`: `epg-runtime-backend.token.ts`, `epg-runtime-capabilities.ts`,
  `isElectronRuntime()`; `RuntimeCapabilitiesService.supportsEpg*` delegate (the
  file shrinks or stays; never add to the max-lines baseline);
  `EpgSourceSettingsService` (synchronize/reconcile through the backend; after a
  successful playlist read, `retainEpgSources?.(activeUrls)` without awaiting);
  `EpgPreferencesService` (`setEpgEnabled` through the backend). Every spec that
  builds these with `Injector.create` gets the token provider.
- `libs/epg/data-access`: `EpgRuntimeBridgeService` through the backend (shrinks).
  Secondary entry point `@iptvnator/epg/data-access/embedded` (tsconfig alias,
  project tags unchanged):
  - `embedded-epg-client.ts` — same-origin `fetch('/api' + route)` (never
    `getRuntimeBackendUrl()`, which a source-server connection may point away),
    JSON, `AbortController` timeouts matching the renderer's (3 s for current,
    metadata and channel-programs chunks; 5 s window/coverage; 10 s status,
    retain, settings, search; 30 s import/clear round-trips), chunks to the caps
    sent in parallel, non-2xx → throw.
  - `embedded-epg-status-poller.ts` — decision 12.
  - `embedded-epg-backend.ts` — `fetchEpg` (POST import, then settle by polling:
    bounded by 35 min, or 5 failed polls in a row → error; result `success` =
    not every accepted URL failed and accepted ∪ skipped non-empty, `skipped` from
    the answer, `message` translated, no URLs), `forceFetchEpg`, `clearEpgData`
    (clear, then forced import of the last retained/owned URLs), 
    `clearEpgDataForSource`, `reconcileEpgSources` (enabled only, from memory),
    `setEpgEnabled`, `retainEpgSources`, `checkEpgFreshness`, `getChannelPrograms`
    (`rejectOnError` → rethrow, else `[]`), `getCurrentProgramsBatch`,
    `getEpgChannelMetadata`, `getEpgProgramsForChannels`, `getEpgProgramCoverage`
    (rejects on error), `searchEpgPrograms`, `onEpgProgress` (fan-out). Reads
    short-circuit to `[]`/`{}` without a request while status has no active
    source. No `openEpgFileDialog`, no mapping methods.
  - `setMessageFormatter(fn)` — set by an app initializer with
    `TranslateService.instant` for `EPG.IMPORT_ERROR.*`.
  - Files under 300 lines.
- `libs/playlist/m3u/feature-player`: search-hit linking (decision 14).
- `apps/web`: `runtime-config.ts`/`global.d.ts` know `EPG_BACKEND`; `main.ts`
  lazy creation; `app.config.ts` resolver; embedded-only initializers: message
  formatter, `epgUrls` backfill (decision 4), refresh on visible / 6 h (decision
  5); URL import derives `epgUrls` when `/parse` lacks them; Settings rows
  (decision 15); i18n keys in every locale.

## Reference server, mock and Chromium

- `tv-shell/devserver/epg-reference.mjs` — in-memory implementation of the
  contract (same semantics; `saxes`; gzip sniff; ASCII-only search folding),
  mounted under `/api/v1/epg/*`, replaying the phase-1b contract vectors in
  `tv-shell/tests/epg-reference.test.mjs`. `app-config.js` gains the flag.
- `mock-provider.mjs` — `/guide.xml.gz` (programmes around request time) and a
  separate `/sample-epg.m3u` whose header points at the mock origin's guide: one
  group whose tvg-ids equal XMLTV ids, one group without tvg-id/tvg-name whose
  names equal guide display names in different case. `sample.m3u` stays unchanged
  (tv-remote and tv-longlist unaffected). The reference allowlist includes the mock.
- `tv.js` — inside `app-epg-guide` the guide's own keyboard controller owns the
  arrows (pass through; Up at the top edge leaves to the toolbar); Back sends
  Escape to the guide while it is mounted; the progress panel is not a D-pad
  candidate unless focused deliberately (its buttons stay reachable by Left/Down
  from the panel area only when it has actionable items).
- `tv-shell/tests/tv-epg.mjs` (and in the APK workflow and tv-shell AGENTS
  validation list): add `/sample-epg.m3u`; rows show the airing programme for both
  groups; the schedule panel lists programmes; the guide opens, moves with the
  D-pad, changes day, Back closes it and focus returns; search finds a programme
  and the hit links to its row; Playlist info → EPG sources refresh shows the
  snackbar; a global Settings URL shows the status chip; Clear EPG data and the
  guide comes back; D-pad in the list during an import does not get stuck in the
  progress panel; favourites/collections open with EPG on.

## Device budgets (TV, real guide; phase 4)

Import ≤ 5 min. Reads while an import runs: `current` + `metadata` for 1095 keys
≤ 2.5 s; `channel-programs` ≤ 0.5 s; `window` 100 keys ≤ 1.5 s; `search` ≤ 3 s.
Smooth playback in the native player during an import. App start (time to the
first list) unchanged within noise. Old-generation delete measured separately.
Misses are reported with numbers and a proposed fix before any product rule
(window, desc length, search fields) changes.

## Phases

| Phase | Work | Owner |
| --- | --- | --- |
| 0 | Plan, critique, contract file in code, commit | lead |
| 1a | Web seam, embedded client/poller/backend, entry point, resolver, initializers, Settings rows, search linking, i18n, unit tests | agent (worktree) |
| 1b | Java backend: SqlDb, schema, XMLTV, importer, streaming fetch, queries, routes, service, tests, contract vectors | agent (worktree) |
| 2 | App module wiring, reference server + mock, tv.js guide/back/panel, Chromium tv-epg, docs, release note | agent after 1a + 1b merge |
| 3 | Review of the integrated branch (3 lenses), fixes | reviewers + lead |
| 4 | APK, device validation and tuning | lead with the user |
| 5 | Optional: now/next in the native player banner | later |

One conventional commit per phase. Release note `.changes/tv-shell-epg.md`
(feature, tv-shell), and a line for the desktop search-link fix.

## Validation gates

- `pnpm nx test` / `pnpm nx lint` for every touched project; touched typechecks
  (or `pnpm run typecheck:ci`).
- `pnpm nx build web --configuration=production` and
  `pnpm run perf:initial-bytes:check` (launch initial bytes within slack).
- `pnpm run i18n:validate`; `pnpm run release:notes:validate`; line limits.
- `./gradlew :backend:check`, `:app:compileReleaseJavaWithJavac`.
- `node --test tv-shell/tests/*.test.mjs`; `tv-remote`, `tv-longlist`, `tv-epg`
  (Chromium, local `executablePath` copies).
- Fixture privacy: all EPG fixtures synthetic (reserved hosts, synthetic names).

## Docs to update (phase 2)

`tv-shell/README.md` (EPG section; drop "no EPG/XMLTV" and the `/parse-xml`
lines), `tv-shell/README.fr.md`, `tv-shell/AGENTS.md` validation list,
`docs/architecture/pwa-self-hosted.md` (EPG seam and the embedded backend),
`docs/architecture/m3u-playlist-module.md` (EPG ownership/seam),
`docs/architecture/validation-map.md` (tv-epg).

## Risks

- Import time on the TV CPU; query latency while importing. Measured early in
  phase 4 with the budgets above.
- Startup: once `reconcileEpgSources` exists, `loadSettings` awaits a full
  playlist read on the TV (it no-ops today). Measure time to first list; if it
  regresses, share the in-flight playlist read with the inventory load.
- Surfaces that switch on with the capabilities: StreamResolverService
  (collections, favourites, recent), dashboard live EPG, unified collection pages.
  The client short-circuits without active sources; measure with Xtream items.
- Android-only behaviour the JVM cannot show (SAX features, 999 parameters,
  auto_vacuum/secure_delete, multi-member gzip): covered by the rules above,
  tests that emulate them, and a device smoke test first in phase 4.
- The renderer's Xtream XMLTV fallback and mapping stay Electron-only.
