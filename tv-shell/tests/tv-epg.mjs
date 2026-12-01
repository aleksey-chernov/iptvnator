/**
 * XMLTV EPG in the TV shell, in Chromium against the dev server and its mock provider
 * (tv-shell/devserver/run-dev.sh), in TV mode: the Android bridge and the built-in player are
 * emulated, so OK on a channel posts playNative as MainActivity receives it. The reference EPG
 * backend imports the mock's guide from the playlist's url-tvg. Rows show the programme on air
 * for both channel groups (XMLTV id, and display-name in another case); the schedule pane beside
 * the list follows the focused row, the remote moves through it and plays from it; there is no
 * picture area while the built-in player has the stream, and no guide table or details button.
 * Playlist info and Settings manage the sources, a running import does not trap the D-pad, and
 * the favourites and recent collections show the pane too.
 *
 *   node tv-shell/tests/tv-epg.mjs [--url http://127.0.0.1:43330] [--mock http://127.0.0.1:43331]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');
const args = process.argv.slice(2);
const opt = (name, def) => {
    const i = args.indexOf(name);
    return i === -1 ? def : args[i + 1];
};
const URL_ = opt('--url', 'http://127.0.0.1:43330');
const MOCK = opt('--mock', 'http://127.0.0.1:43331');
const SHOTS = opt('--shots', join(dirname(fileURLToPath(import.meta.url)), 'shots'));
mkdirSync(SHOTS, { recursive: true });
const GUIDE = `${MOCK}/guide.xml.gz`;
const SLOW_GUIDE = `${MOCK}/guide-slow.xml.gz`;

const browser = await chromium.launch();
// The browser's clock reads 21:xx wherever the test runs: the rest of today is a handful of
// programmes (the end of the list is in reach) and tomorrow is wholly in the mock guide.
const offset = ((21 - new Date().getUTCHours() + 36) % 24) - 12;
const timezoneId = offset === 0 ? 'Etc/UTC' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
// The width the shell's WebView reports on a 1080p TV.
const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, hasTouch: true, timezoneId });
await context.addInitScript(() => {
    window.__posted = [];
    window.TvShell = { postMessage: (message) => { try { window.__posted.push(JSON.parse(message)); } catch (e) { /* not JSON */ } } };
    window.iptvnatorAndroidPlaybackEnabled = true;
});
const page = await context.newPage();
const pageErrors = [];
page.on('pageerror', (err) => pageErrors.push(err.message));
let failures = 0;
const check = (c, m) => { if (!c) failures++; console.log((c ? '  ✓ ' : '  ✗ ') + m); };
const snap = (name) => page.screenshot({ path: join(SHOTS, `epg-${name}.png`) });
const focused = () => page.evaluate(() => window.__tvShell.state().active);
async function key(k, n = 1, delay = 250) {
    for (let i = 0; i < n; i++) {
        await page.keyboard.press(k);
        await page.waitForTimeout(delay);
    }
    return focused();
}
/** Explores the focus graph with the D-pad until the focused element matches `re`. */
async function reach(re, keys = ['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'], max = 40) {
    const tried = new Map();
    for (let i = 0; i < max; i++) {
        const f = await focused();
        if (f && re.test(f)) return f;
        const done = tried.get(f) || new Set();
        const next = keys.find((k) => !done.has(k)) || keys[i % keys.length];
        done.add(next);
        tried.set(f, done);
        await key(next);
    }
    return null;
}
const api = (route, body) => page.evaluate(async ([route, body]) => {
    const res = await fetch('/api' + route, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
    return res.json();
}, [route, body]);
const source = async (url) => (await api('/v1/epg/status')).sources.find((s) => s.url === url);
async function until(test, timeoutMs = 10000, step = 250) {
    for (let waited = 0; waited < timeoutMs; waited += step) {
        const value = await test();
        if (value) return value;
        await page.waitForTimeout(step);
    }
    return test();
}
const rowTexts = () => page.evaluate(() => [...document.querySelectorAll('.channel-list-item')].map((r) => r.innerText.replace(/\s+/g, ' ')));
const plays = () => page.evaluate(() => window.__posted.filter((m) => m[0] === 'playNative').map((m) => m[2]));
/** What the pane shows: its channel, the ON NOW card, the list, and where the focus is in it. */
const pane = () => page.evaluate(() => {
    const root = document.querySelector('app-epg-tv-pane');
    const text = (el) => el?.textContent.replace(/\s+/g, ' ').trim() ?? null;
    const active = document.activeElement;
    return root && {
        channel: text(root.querySelector('.tv-pane__channel')),
        day: text(root.querySelector('.tv-pane__day-label b')),
        now: text(root.querySelector('.tv-pane__now')),
        list: [...root.querySelectorAll('.tv-pane__item:not(.tv-pane__now) .tv-pane__title')].map(text),
        times: [...root.querySelectorAll('.tv-pane__item:not(.tv-pane__now) .tv-pane__time')].map(text),
        focus: root.contains(active) ? (active.classList.contains('tv-pane__now') ? 'now'
            : active.classList.contains('tv-pane__item') ? text(active.querySelector('.tv-pane__title'))
                : active.classList.contains('tv-pane__day-nav') ? 'day:' + active.getAttribute('aria-label') : active.tagName) : null,
        description: active.classList?.contains('tv-pane__item') && !active.classList.contains('tv-pane__now')
            ? getComputedStyle(active.querySelector('.tv-pane__desc') ?? active).display !== 'none' && text(active.querySelector('.tv-pane__desc')) : null,
        inView: (() => {
            if (!root.contains(active)) return null;
            const r = active.getBoundingClientRect();
            const s = root.querySelector('.tv-pane__schedule')?.getBoundingClientRect() ?? root.getBoundingClientRect();
            return r.top >= s.top - 1 && r.bottom <= s.bottom + 1;
        })(),
    };
});
/** The picture area and its built-in player strip, as laid out (display: none has no box). */
const picture = () => page.evaluate(() => {
    const shown = (el) => !!el && el.getClientRects().length > 0;
    return {
        area: shown(document.querySelector('.video-player')),
        strip: shown(document.querySelector('.web-player-android-actions')),
        placeholder: !!document.querySelector('app-portal-empty-state'),
    };
});
/** The focused row's channel name, from a row button or a row action. */
const rowOf = () => page.evaluate(() => document.activeElement?.closest('.channel-list-item')?.querySelector('.channel-name')?.textContent.trim() ?? null);
// What MainActivity does around the built-in player: the page goes to the background, the
// player's result comes back (`failed` when it could not play), Up/Down zap.
async function nativeRoundTrip({ failed = false, zap } = {}) {
    await page.evaluate(([failed, zap]) => {
        window.__tvShell.setForeground(false);
        window.__tvShell.setForeground(true);
        const id = window.__posted.filter((m) => m[0] === 'playNative').pop()?.[1];
        window.dispatchEvent(new CustomEvent('iptvnator:android-playback-result', { detail: { id, result:
            { positionMs: 0, durationMs: 0, playedMs: failed ? 0 : 5000, savedAt: 0, started: !failed, ended: false, failed } } }));
        if (zap) window.dispatchEvent(new CustomEvent('iptvnator:android-channel-change', { detail: { direction: zap } }));
    }, [failed, zap]);
    await page.waitForTimeout(1500);
}
/** In-app navigation (no reload: the status poller keeps its baseline, the import its panel). */
async function openSettingsEpg() {
    await page.getByRole('link', { name: 'Open settings', exact: true }).click();
    await page.waitForTimeout(800);
    await page.locator('a[href$="/settings/epg"]').first().click();
    await page.locator('app-settings-epg-section').waitFor();
    await page.waitForTimeout(500);
}
async function openChannelList() {
    await page.getByRole('link', { name: 'All channels', exact: true }).click();
    await page.locator('.channel-list-item').first().waitFor();
    await page.waitForTimeout(500);
}

console.log('1. add the EPG playlist: its url-tvg guide is imported');
await page.goto(URL_ + '/workspace/sources', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.getByRole('button', { name: /Add M3U/i }).click();
await page.waitForTimeout(600);
const addDialog = page.locator('mat-dialog-container');
await addDialog.locator('input').nth(0).fill(`${MOCK}/sample-epg.m3u`);
await addDialog.getByRole('button', { name: /Add playlist/i }).click();
const imported = await until(async () => (await source(GUIDE))?.lastSuccessAt, 15000);
check(!!imported, 'the playlist header guide was imported: ' + JSON.stringify(await source(GUIDE)));
const playlistUrl = page.url();

console.log('2. rows show the programme on air, for both channel groups, without a details button');
const keys = ['synthetic.guide.news', 'synthetic.guide.sport', 'synthetic.guide.movies', 'SYNTHETIC NAMES KIDS', 'synthetic names docs'];
const onAir = await api('/v1/epg/current', { channelIds: keys });
check(keys.every((k) => onAir[k]?.title), 'the reference matches every key (id, and display-name in another case)');
const rowsShown = await until(async () => {
    const rows = await rowTexts();
    return keys.every((k, i) => rows[i]?.includes(onAir[k]?.title)) ? rows : null;
});
check(!!rowsShown, 'each row shows its programme on air: ' + JSON.stringify((rowsShown || await rowTexts()).slice(0, 5)));
check((await rowTexts())[5]?.includes('Synthetic Without Guide') && !/Synthetic Newsroom|Cartoon/.test((await rowTexts())[5]),
    'the channel without a guide shows none');
check(await page.locator('.channel-list-item .program-info-button, .channel-list-item .favorite-button').count() === 0 &&
    await page.locator('.channel-list-item[data-tv-ring] button.channel-content[data-tv-long-press]').count() >= 5,
    'rows are one stop each: no (i), no ♥ button (OK held toggles the favourite)');

console.log('3. TV mode: no guide table, timeline or list panel, and no entry to them');
const guideEntries = await page.evaluate(() => ({
    panel: document.querySelectorAll('app-epg-timeline, app-epg-list-view, app-epg-guide').length,
    buttons: [...document.querySelectorAll('button')].filter((b) => /programme guide/i.test(b.getAttribute('aria-label') || '')).length,
}));
check(guideEntries.panel === 0 && guideEntries.buttons === 0, 'no guide, timeline or list view, no guide button: ' + JSON.stringify(guideEntries));
await page.keyboard.press('g');
await page.waitForTimeout(600);
check(await page.locator('app-epg-guide').count() === 0, 'the G shortcut opens no guide');

console.log('4. before any OK: the pane shows the focused row\'s channel, no picture area and no placeholder');
const initialRow = (await rowOf())?.replace(/^\d+\.\s*/, '') ?? 'Synthetic Guide News';
let p = await until(async () => { const v = await pane(); return v?.channel === initialRow ? v : null; });
check(!!p, `the pane shows ${initialRow}, the row the focus starts on (else the first): ${p?.channel}`);
if (initialRow === 'Synthetic Without Guide') {
    check(/No program information available/.test(await page.locator('app-epg-tv-pane').innerText()) && !p.now,
        'a channel without a guide says so, with no schedule');
}
let pic = await picture();
check(!pic.area && !pic.strip && !pic.placeholder, 'no picture area, no built-in player strip, no "select a channel": ' + JSON.stringify(pic));
await snap('pane-initial');

console.log('5. the pane follows the focused row, once the focus stays on it');
let f = await reach(/button\.channel-content/);
for (let i = 0; i < 8 && f && !/1\. Synthetic Guide News/.test(f); i++) f = await key('ArrowUp');
check(/Synthetic Guide News/.test(f || ''), 'D-pad on the first channel row: ' + f);
p = await until(async () => { const v = await pane(); return v?.channel === 'Synthetic Guide News' && /Synthetic Newsroom/.test(v.now || '') ? v : null; }, 3000, 100);
check(/On now/i.test(p?.now || '') && /min left/.test(p?.now || '') && /Synthetic episode \d+ of Synthetic Newsroom/.test(p?.now || ''),
    'its ON NOW card has the time left and the full description: ' + (p?.now ?? JSON.stringify(await pane())));
check(!!p && p.list.every((t) => /^Synthetic Newsroom/.test(t)), `then the rest of the day: ${p?.list.length} programmes`);
await page.keyboard.press('ArrowDown');
await page.waitForTimeout(60);
const early = (await pane())?.channel;
p = await until(async () => { const v = await pane(); return v?.channel === 'Synthetic Guide Sport' && /Synthetic Match/.test(v.now || '') ? v : null; }, 3000, 100);
check(early === 'Synthetic Guide News' && !!p, `debounced: still ${early} right after Down, then ${p?.channel}`);
check(p?.list.every((t) => /^Synthetic Match/.test(t)), 'with that channel\'s schedule');
await key('ArrowDown', 2, 120);
await key('ArrowUp', 2, 120);
p = await until(async () => { const v = await pane(); return v?.channel === 'Synthetic Guide Sport' && !v.now?.includes('Loading') ? v : null; }, 3000, 100);
check(!!p, 'rows passed quickly end on the row the focus stops on: ' + p?.channel);
check(await plays().then((l) => l.length) === 0, 'focus alone plays nothing');

console.log('6. the ring is on the whole row; Right → the pane, on the programme on now');
const ringed = await page.evaluate(() => {
    const row = document.activeElement?.closest('.channel-list-item');
    return !!row && row.classList.contains('tv-focus') && document.activeElement.classList.contains('tv-focus-host');
});
check(ringed && await rowOf() === '2. Synthetic Guide Sport', 'the focused row carries the ring, not its button: ' + await rowOf());
await key('ArrowRight');
p = await pane();
check(p?.focus === 'now' && p.channel === 'Synthetic Guide Sport', 'Right enters the pane on the programme on now: ' + JSON.stringify(p?.focus));
await snap('pane-on-now');

console.log('7. Up/Down move one programme at a time; Up from the first reaches the day switch');
const list = p.list;
check(list.length >= 3, `today's list has ${list.length} programmes after the one on now (${timezoneId})`);
await key('ArrowDown');
p = await pane();
check(p?.focus === list[0] && p.inView, 'Down: the next programme: ' + p?.focus);
check(/^Synthetic episode \d+ of Synthetic Match\.$/.test(p?.description || ''), 'the focused programme shows its description: ' + p?.description);
const steps = Math.min(list.length - 1, 8);
await key('ArrowDown', steps, 200);
p = await pane();
check(p?.focus === list[steps] && p.inView, `${steps} more Downs, one programme each, scrolled into view: ` + p?.focus);
if (steps === list.length - 1) {
    await key('ArrowDown');
    check((await pane())?.focus === list[steps], 'Down from the day\'s last programme stays on it');
}
await snap('pane-scrolled');
await key('ArrowUp', steps + 1, 200);
p = await pane();
check(p?.focus === 'now', 'Up back to the programme on now: ' + p?.focus);
f = await key('ArrowUp');
p = await pane();
check(p?.focus === 'day:Next day', 'Up from it reaches the day switch, on Next day (no past days): ' + p?.focus);
check(await page.locator('.tv-pane__day-nav[aria-label="Previous day"]').isDisabled(), 'Previous day is off on today');
f = await focused();
await key('Enter', 1, 500);
p = await pane();
check(!!f && p?.day && p.day !== 'Today' && p.list.length >= 40 && p.times[0] === '00:00' && p.list.every((t) => /^Synthetic Match/.test(t)),
    `Next day lists the whole of ${p?.day}: ${p?.list.length} programmes from ${p?.times[0]}`);
check(/Synthetic Match/.test(p?.now || ''), 'the ON NOW card stays on now');
await reach(/Previous day/, ['ArrowLeft', 'ArrowRight'], 6);
await key('Enter', 1, 500);
p = await pane();
check(p?.day === 'Today' && p.focus === 'day:Next day', 'Previous day returns to today, the focus moving on to Next day: ' + p?.focus);
await key('Enter', 3, 400);
p = await pane();
check(p?.focus === 'day:Previous day' && await page.locator('.tv-pane__day-nav[aria-label="Next day"]').isDisabled(),
    `three days ahead is the last (${p?.day}): Next day is off, the focus on Previous day`);
await key('Enter', 3, 400);
check((await pane())?.day === 'Today', 'and back to today');

console.log('8. Left from anywhere in the pane returns to the row it came from');
await key('ArrowLeft');
check(/channel-content/.test((await focused()) || '') && await rowOf() === '2. Synthetic Guide Sport',
    'Left from the day switch: ' + await rowOf() + ' ' + await focused());
await key('ArrowRight');
await key('ArrowDown', 2, 200);
await key('ArrowLeft');
check(/channel-content/.test((await focused()) || '') && await rowOf() === '2. Synthetic Guide Sport',
    'Left from a programme further down: ' + await rowOf());
check(!(await page.evaluate(() => !!document.activeElement?.closest('aside.app-rail'))), 'never the side rail');

console.log('9. Back from the pane returns to the channel row');
f = await key('ArrowRight');
check((await pane())?.focus === 'now', 'from the row: Right enters the pane again');
await key('ArrowDown', 2);
check((await pane())?.focus === list[1], 'two programmes down: ' + (await pane())?.focus);
check(await page.evaluate(() => window.__tvShell.back()), 'Back is consumed');
await page.waitForTimeout(300);
f = await focused();
check(/button\.channel-content/.test(f || '') && await rowOf() === '2. Synthetic Guide Sport', 'Back lands on the row: ' + f);
check(new URL(page.url()).pathname === new URL(playlistUrl).pathname, 'and stays on the page');

console.log('10. OK on a programme plays that channel in the built-in player');
await key('ArrowRight');
await key('ArrowDown', 1);
await key('Enter', 1, 1500);
let posted = await plays();
check(posted.length === 1 && posted[0].title === 'Synthetic Guide Sport' && /synthetic\.guide\.sport/.test(posted[0].url),
    'playNative for the pane\'s channel: ' + JSON.stringify(posted.map((m) => m.title)));
pic = await picture();
check(!pic.area && !pic.strip, 'no picture area while the built-in player opens: ' + JSON.stringify(pic));
await nativeRoundTrip();
pic = await picture();
check(!pic.area && !pic.strip && !pic.placeholder, 'none back from it either: ' + JSON.stringify(pic));
check((await pane())?.focus && (await pane()).channel === 'Synthetic Guide Sport', 'the focus is back in the pane: ' + (await pane())?.focus);
await snap('pane-after-round-trip');
await key('ArrowLeft');
check(await rowOf() === '2. Synthetic Guide Sport', 'the row it came from: ' + await rowOf());
await key('Enter', 1, 1500);
posted = await plays();
check(posted.length === 2 && posted[1].title === 'Synthetic Guide Sport', 'OK on the playing row reopens it');

console.log('11. zapping in the built-in player: Back lands on the channel now playing, the pane follows');
await nativeRoundTrip({ zap: 'down' });
posted = await plays();
check(posted.at(-1)?.title === 'Synthetic Guide Movies', 'Down in the built-in player opens the next channel: ' + posted.at(-1)?.title);
await nativeRoundTrip();
check(await rowOf() === '3. Synthetic Guide Movies', 'Back lands on its row: ' + await rowOf());
p = await until(async () => { const v = await pane(); return v?.channel === 'Synthetic Guide Movies' && /Synthetic Feature/.test(v.now || '') ? v : null; }, 3000, 100);
check(!!p, 'the pane shows it: ' + p?.channel);
check(!(await picture()).area, 'still no picture area');

console.log('12. a failed built-in playback shows the picture area to fall back to the web player');
await key('Enter', 1, 1500);
await nativeRoundTrip({ failed: true });
pic = await picture();
check(pic.area && pic.strip, 'after a failure the picture area and its strip are back: ' + JSON.stringify(pic));
await page.locator('.web-player-android-actions button', { hasText: 'Return to web player' }).click();
await page.waitForTimeout(800);
pic = await picture();
check(pic.area && await page.locator('app-web-player-view video, app-web-player-view .video-js').count() > 0,
    'Return to web player plays in the page: ' + JSON.stringify(pic));
check(!!(await pane())?.channel, 'with the pane under it');
await snap('pane-web-player');
const before = (await plays()).length;
await page.locator('.web-player-android-actions button', { hasText: 'Try built-in player' }).click();
await page.waitForTimeout(1500);
pic = await picture();
check((await plays()).length === before + 1 && !pic.area, 'Try built-in player hands it back and collapses the area: ' + JSON.stringify(pic));
await nativeRoundTrip();

console.log('13. Playlist info → EPG sources: Refresh shows the snackbar');
await page.goto(URL_ + '/workspace/sources', { waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.getByRole('button', { name: /^Edit/ }).first().click();
const refresh = page.locator('[data-test-id="playlist-epg-sources"] [data-epg-source-url] button[aria-label="Refresh EPG"]');
await refresh.first().waitFor();
check(await refresh.count() === 1 && await page.locator(`[data-epg-source-url="${GUIDE}"]`).count() === 1, 'the url-tvg source is listed');
// The dialog may still move its initial focus after it renders: focus the button until it keeps it.
const refreshFocused = await until(async () => {
    await refresh.first().focus();
    await page.waitForTimeout(150);
    return page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Refresh EPG');
}, 3000);
check(refreshFocused, 'the Refresh button holds the focus');
await key('Enter', 1, 300);
const snack = await until(() => page.evaluate(() => document.querySelector('mat-snack-bar-container')?.innerText ?? ''), 5000);
check(/EPG was fetched successfully/.test(snack), 'Refresh EPG reports success: ' + snack);
await page.evaluate(() => window.__tvShell.back());
await page.waitForTimeout(500);
check(await page.locator('mat-dialog-container').count() === 0, 'Back closes Playlist info');

console.log('14. Settings → EPG: no guide layout choice; a global URL shows the status chip; the import panel does not trap the D-pad');
await page.goto(playlistUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await openSettingsEpg();
const epgSection = page.locator('app-settings-epg-section');
check(await epgSection.locator('[data-setting-id="epg-view-mode"]').count() === 0 &&
    await epgSection.locator('[data-setting-id="epg-offset"]').count() === 1, 'the Guide view row is gone, the offset stays');
await epgSection.getByRole('button', { name: /Add EPG source/ }).click();
const sourceInput = epgSection.locator('input[type="text"], input:not([type])').last();
await sourceInput.fill('/sdcard/synthetic-guide.xml');
await sourceInput.blur();
const localError = await until(() => epgSection.locator('mat-error').first().innerText().catch(() => ''), 2000);
check(localError.trim() === 'Enter an http(s) link' && /^EPG source \(http\(s\) link/.test(await sourceInput.getAttribute('aria-label') || ''),
    'without a file picker a local path is refused with link-only wording: ' + localError);
await sourceInput.fill(SLOW_GUIDE);
await page.getByRole('button', { name: /^Save/ }).first().click();
const chip = () => epgSection.locator('app-epg-source-status').first().innerText().catch(() => '');
const busyChip = await until(async () => /QUEUED|LOADING/i.test(await chip()) && (await chip()), 4000, 150);
check(!!busyChip, 'the new source shows a queued/loading chip: ' + busyChip);
await openChannelList();
const panelShown = await until(() => page.evaluate(() => !!document.querySelector('.epg-progress-panel')), 3000);
check(panelShown && (await source(SLOW_GUIDE))?.state === 'loading', 'the import panel shows while the guide downloads');
f = await reach(/button\.channel-content/);
const walk = [];
for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) {
    await key(k, 1, 200);
    walk.push(await page.evaluate(() => (document.activeElement?.closest('.epg-progress-panel') ? 'panel' : '') +
        (document.activeElement?.querySelector?.('.channel-name')?.textContent.trim() ?? document.activeElement?.tagName)));
}
check(walk.every((w) => !w.startsWith('panel')) && /synthetic/i.test(walk.at(-1)),
    'Down/Up in the list stay on the channel rows during the import: ' + walk.join(' → '));
await snap('import-panel');
const slowDone = await until(async () => (await source(SLOW_GUIDE))?.lastSuccessAt, 20000);
check(!!slowDone, 'the slow guide finishes');
await openSettingsEpg();
const freshChip = await until(async () => /UP TO DATE/i.test(await chip()) && (await chip()), 4000);
check(!!freshChip, 'the chip then reads up to date: ' + (freshChip || await chip()));

console.log('15. Clear EPG data: the guide comes back');
const beforeClear = await source(GUIDE);
await epgSection.getByRole('button', { name: /Clear EPG data/ }).click();
await page.locator('mat-dialog-container').getByRole('button', { name: /Clear EPG data/ }).click();
const back = await until(async () => {
    const s = await source(GUIDE);
    return s?.lastSuccessAt && s.generation > beforeClear.generation ? s : null;
}, 20000);
check(!!back, 'the playlist guide is imported again after the clear: ' + JSON.stringify(back));
await openChannelList();
const rowsBack = await until(async () => {
    const rows = await rowTexts();
    return rows.length >= 5 && rows[0].includes('Synthetic Newsroom') && rows[3].includes('Synthetic Cartoon');
}, 10000);
check(!!rowsBack, 'rows show programmes again: ' + JSON.stringify((await rowTexts()).slice(0, 4)));

console.log('16. OK held on a row toggles its favourite; favourites and recent show the pane too');
/** Holds OK on the row named `name`: a long press, as on the remote. */
async function holdOk(name) {
    await page.locator('.channel-list-item').filter({ hasText: name }).locator('button.channel-content').focus();
    await page.waitForTimeout(250);
    await page.keyboard.down('Enter');
    await page.waitForTimeout(900);
    await page.keyboard.up('Enter');
    await page.waitForTimeout(400);
}
const marked = (name) => page.locator('.channel-list-item').filter({ hasText: name }).locator('.favorite-mark').count();
const playsBeforeHold = (await plays()).length;
for (const name of ['SYNTHETIC NAMES KIDS', 'Synthetic Guide News']) {
    if (!(await marked(name))) await holdOk(name);
}
check(await marked('SYNTHETIC NAMES KIDS') === 1 && await marked('Synthetic Guide News') === 1 && (await plays()).length === playsBeforeHold,
    'OK held marks the row a favourite (♥) and plays nothing');
await holdOk('Synthetic Guide Movies');
check(await marked('Synthetic Guide Movies') === 1, 'another row too');
await holdOk('Synthetic Guide Movies');
check(await marked('Synthetic Guide Movies') === 0, 'held again: no longer a favourite');
await page.goto(playlistUrl.replace(/\/all$/, '/favorites'), { waitUntil: 'networkidle' });
const favourites = await until(async () => {
    const rows = await rowTexts();
    return rows.length === 2 && rows.every((r) => /Synthetic (Cartoon|Newsroom)/.test(r)) ? rows : null;
}, 8000);
check(!!favourites, 'playlist favourites show their programmes: ' + JSON.stringify(await rowTexts()));
p = await until(async () => { const v = await pane(); return v?.now && !/Loading/.test(v.now) ? v : null; }, 5000);
check(!!p, 'the playlist favourites view has the pane: ' + p?.channel);
await page.goto(URL_ + '/workspace/global-favorites', { waitUntil: 'networkidle' });
const collection = await until(async () => {
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    return /SYNTHETIC NAMES KIDS Synthetic Cartoon/.test(text) && /Synthetic Guide News Synthetic Newsroom/.test(text) ? text : null;
}, 8000);
check(!!collection, 'the favourites collection shows them with their programmes');
p = await until(async () => { const v = await pane(); return v?.now && /Synthetic (Cartoon|Newsroom)/.test(v.now) ? v : null; }, 8000);
check(!!p && !(await picture()).placeholder, 'with the pane on the first, no "select a channel": ' + p?.channel);
check(await page.locator('.channel-list-item .program-info-button').count() === 0, 'its rows have no (i) either');
f = await reach(/button\.channel-content/);
const first = await rowOf();
f = await key('ArrowDown');
const second = await rowOf();
p = await until(async () => { const v = await pane(); return v?.channel === second && v.now && !/Loading/.test(v.now) ? v : null; }, 4000, 100);
check(!!second && second !== first && !!p, `the pane follows the focused favourite: ${first} → ${p?.channel}`);
await key('ArrowRight', 2);
check((await pane())?.focus === 'now', 'Right, Right enters its pane on the programme on now');
await snap('favourites-pane');
const beforeFavourite = (await plays()).length;
await key('Enter', 1, 2500);
posted = await plays();
check(posted.length === beforeFavourite + 1 && posted.at(-1).title === second, 'OK there plays that favourite: ' + posted.at(-1)?.title);
await nativeRoundTrip();
check(!(await picture()).area, 'no picture area back from it');
await page.goto(URL_ + '/workspace/global-recent', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
check(/Recently viewed/.test(await page.locator('main').innerText()), 'the recent collection opens');
p = await until(async () => { const v = await pane(); return v?.channel && v.now && !/Loading/.test(v.now) ? v : null; }, 8000);
check(!!p, 'with the pane: ' + p?.channel);

console.log('17. groups view: a whole group ring, a still column, and Left from the end of a list');
await page.goto(playlistUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1200);
await page.getByRole('link', { name: 'Groups', exact: true }).click();
await page.locator('.group-nav-item').first().waitFor();
await page.waitForTimeout(800);
await page.evaluate(() => document.querySelector('.group-nav-item.selected')?.focus());
await page.waitForTimeout(300);
const selectedGroup = await page.evaluate(() => document.querySelector('.group-nav-item.selected')?.textContent.replace(/\s+/g, ' ').trim());
f = await focused();
check(/group-nav-item/.test(f || '') && await page.evaluate(() => document.activeElement.classList.contains('tv-focus-inset')),
    'a group the column would clip has its ring drawn inside: ' + f);
f = await key('ArrowRight');
check(/channel-content/.test(f || ''), 'Right enters the group\'s channels: ' + f);
const columnLeft = () => page.evaluate(() => document.querySelector('.groups-channels-viewport .channel-content')?.getBoundingClientRect().left);
const leftBefore = await columnLeft();
await key('ArrowRight');
check((await pane())?.focus === 'now', 'Right enters the pane');
f = await key('ArrowLeft');
const leftAfter = await columnLeft();
check(/channel-content/.test(f || '') && leftBefore === leftAfter, `Left: back on the row, the column not shifted: ${leftBefore} → ${leftAfter}`);
let lastRow;
for (let i = 0; i < 8; i++) {
    f = await key('ArrowDown', 1, 150);
    if (f === lastRow) break;
    lastRow = f;
}
const bottomRow = await rowOf();
check(bottomRow === '3. Synthetic Guide Movies', 'Down stops on the group\'s last channel, not in the pane beside it: ' + (bottomRow ?? f));
f = await key('ArrowLeft');
check(/group-nav-item/.test(f || '') && f.includes(selectedGroup.split(' ')[0]) && !/portal-rail/.test(f),
    `Left from the group's last channel (${bottomRow}), lower than any group, returns to ${selectedGroup}: ${f}`);
await snap('groups-left');

console.log('18. a main thread busy every frame (a slow TV importing its guide) still shows the channels');
await page.addInitScript(() => {
    const spin = () => {
        const start = performance.now();
        while (performance.now() - start < 20);
        if (!window.__stopSpin) requestAnimationFrame(spin);
    };
    requestAnimationFrame(spin);
});
await page.goto(playlistUrl, { waitUntil: 'domcontentloaded' });
const busyRows = await until(() => page.evaluate(() => !!document.querySelector('app-sidebar') && document.querySelectorAll('.channel-list-item').length >= 5), 8000, 250);
check(busyRows, 'the channel list replaces its skeleton within 8 s although the page never idles');
await page.evaluate(() => { window.__stopSpin = true; });
check(pageErrors.length === 0, 'no page errors: ' + JSON.stringify(pageErrors.slice(0, 3)));

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exitCode = failures ? 1 : 0;
await browser.close();
