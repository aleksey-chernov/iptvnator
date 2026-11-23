/**
 * XMLTV EPG in the TV shell, in Chromium against the dev server and its mock provider
 * (tv-shell/devserver/run-dev.sh): the reference EPG backend imports the mock's guide from the
 * playlist's url-tvg. Rows show the programme on air for both channel groups (XMLTV id, and
 * display-name in another case), the schedule panel lists programmes, the guide works with the
 * remote (D-pad, day change, search, Back), Playlist info and Settings manage the sources, a
 * running import does not trap the D-pad, and favourites and collections open with EPG on.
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
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, hasTouch: true });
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
const guideRow = () => page.evaluate(() => Number(document.activeElement?.closest('app-epg-guide-row')?.getAttribute('aria-rowindex') ?? 0));
const guideDate = () => page.evaluate(() => document.querySelector('.guide-toolbar__date')?.textContent.trim().replace(/\s+/g, ' '));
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

console.log('2. rows show the programme on air, for both channel groups');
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
await snap('rows');

console.log('3. the schedule panel lists the channel programmes');
let f = await reach(/button\.channel-content/);
for (let i = 0; i < 8 && f && !/1\. Synthetic Guide News/.test(f); i++) f = await key('ArrowUp');
check(/Synthetic Guide News/.test(f || ''), 'D-pad on the first channel row: ' + f);
await key('Enter', 1, 2500);
const schedule = await page.evaluate(() => ({
    heading: document.querySelector('.epg .epg-timeline__heading')?.textContent.replace(/\s+/g, ' ').trim(),
    blocks: [...document.querySelectorAll('.epg .epg-timeline__block')].map((b) => b.getAttribute('aria-label')),
}));
check(schedule.blocks.length >= 10 && schedule.blocks.every((t) => /^Synthetic Newsroom/.test(t || '')),
    `the schedule lists ${schedule.blocks.length} programmes of the channel`);
check((schedule.heading || '').includes(onAir['synthetic.guide.news'].title), 'its heading names the programme on air: ' + schedule.heading);

console.log('4. the guide opens, moves with the D-pad, changes day, and Back closes it');
f = await reach(/Open the programme guide/, ['ArrowRight', 'ArrowDown', 'ArrowRight', 'ArrowUp'], 30);
check(!!f, 'the guide button is reachable with the D-pad: ' + f);
await key('Enter', 1, 1200);
check(await page.locator('app-epg-guide').count() === 1, 'OK opens the guide');
check(await guideRow() === 1 && /Synthetic Guide News/.test(await focused() || ''), 'focus starts on the playing row: ' + await focused());
await key('ArrowDown', 2, 350);
check(await guideRow() === 3, 'Down moves between rows (row ' + await guideRow() + ')');
f = await key('ArrowRight', 1, 350);
check(/epg-guide-row__block/.test(f || '') && await guideRow() === 3, 'Right moves onto a programme of the row: ' + f);
await snap('guide');
const programme = await page.evaluate(() => document.activeElement.getAttribute('aria-label'));
await page.evaluate(() => window.__tvShell.menu());
await page.waitForTimeout(800);
const programmeDetails = await page.evaluate(() => document.querySelector('mat-dialog-container')?.innerText ?? '');
check(!!programme && programmeDetails.includes(programme), 'Menu on a programme opens its details: ' + programme);
await page.evaluate(() => window.__tvShell.back());
await page.waitForTimeout(600);
check(await page.locator('mat-dialog-container').count() === 0 && await guideRow() === 3, 'Back closes them and stays in the guide');
await key('ArrowUp', 2, 350);
check(await guideRow() === 1, 'Up moves back to the first row');
f = await key('ArrowUp', 1, 350);
check(await page.evaluate(() => !!document.activeElement?.closest('.guide-toolbar')), 'Up from the first row leaves to the toolbar: ' + f);
f = await reach(/Next day/, ['ArrowRight', 'ArrowLeft'], 10);
const today = await guideDate();
await key('Enter', 1, 800);
const tomorrow = await guideDate();
check(!!f && today !== tomorrow && !/Today/.test(tomorrow || ''), `Next day changes the day: ${today} → ${tomorrow}`);
f = await key('ArrowDown', 1, 350);
check(await guideRow() >= 1, 'Down from the toolbar returns to the grid: ' + f);
await key('ArrowUp', 1, 350);

console.log('5. search finds a programme and the hit links to its row');
async function searchHit(term) {
    const inToolbar = () => page.evaluate(() => !!document.activeElement?.closest('.guide-toolbar'));
    for (let i = 0; i < 4 && !(await inToolbar()); i++) await key('ArrowUp', 1, 350);
    const input = await reach(/Search programmes/, ['ArrowRight'], 30);
    if (!input) return { input, hits: [] };
    await page.keyboard.press('Control+A');
    await page.keyboard.type(term, { delay: 60 });
    await page.waitForTimeout(1500);
    return { input, hits: await page.evaluate(() => [...document.querySelectorAll('.epg-guide__search-result')].map((b) => b.innerText.replace(/\s+/g, ' '))) };
}
let search = await searchHit('Comet');
check(!!search.input && search.hits.length === 1 && /Synthetic Comet Hour.*SYNTHETIC NAMES KIDS/.test(search.hits[0]),
    'a hit for a channel matched by display-name carries the row\'s name: ' + JSON.stringify(search.hits));
f = await key('ArrowDown', 1, 400);
check(/epg-guide__search-result/.test(f || ''), 'Down reaches the hit: ' + f);
await key('Enter', 1, 1200);
const details = await page.evaluate(() => document.querySelector('mat-dialog-container')?.innerText.replace(/\s+/g, ' ') ?? '');
check(/Synthetic Comet Hour/.test(details) && /SYNTHETIC NAMES KIDS/.test(details), 'OK opens its details on the linked channel');
check(await page.evaluate(() => !!document.querySelector('app-epg-guide-row[aria-rowindex="4"] [data-epg-guide-grid][tabindex="0"]')),
    'the guide moved to the hit\'s row');
await page.evaluate(() => window.__tvShell.back());
await page.waitForTimeout(600);
check(await page.locator('mat-dialog-container').count() === 0 && await page.locator('app-epg-guide').count() === 1,
    'Back closes the details and keeps the guide');
search = await searchHit('Lighthouse');
check(search.hits.length === 1 && /Synthetic Lighthouse Special.*Synthetic Guide News/.test(search.hits[0]),
    'a hit for a channel matched by XMLTV id: ' + JSON.stringify(search.hits));
check(await page.evaluate(() => window.__tvShell.back()), 'Back is consumed');
await page.waitForTimeout(800);
f = await focused();
check(await page.locator('app-epg-guide').count() === 0, 'Back closes the guide');
check(/Open the programme guide/.test(f || ''), 'focus returns to the guide button that opened it: ' + f);

console.log('6. Playlist info → EPG sources: Refresh shows the snackbar');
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

console.log('7. a global Settings URL shows the status chip; the D-pad is not trapped by the import panel');
await page.goto(playlistUrl, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await openSettingsEpg();
const epgSection = page.locator('app-settings-epg-section');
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

console.log('8. Clear EPG data: the guide comes back');
const before = await source(GUIDE);
await epgSection.getByRole('button', { name: /Clear EPG data/ }).click();
await page.locator('mat-dialog-container').getByRole('button', { name: /Clear EPG data/ }).click();
const back = await until(async () => {
    const s = await source(GUIDE);
    return s?.lastSuccessAt && s.generation > before.generation ? s : null;
}, 20000);
check(!!back, 'the playlist guide is imported again after the clear: ' + JSON.stringify(back));
await openChannelList();
const rowsBack = await until(async () => {
    const rows = await rowTexts();
    return rows.length >= 5 && rows[0].includes('Synthetic Newsroom') && rows[3].includes('Synthetic Cartoon');
}, 10000);
check(!!rowsBack, 'rows show programmes again: ' + JSON.stringify((await rowTexts()).slice(0, 4)));

console.log('9. favourites and collections open with EPG on');
for (const name of ['SYNTHETIC NAMES KIDS', 'Synthetic Guide News']) {
    await page.locator('.channel-list-item').filter({ hasText: name }).locator('.favorite-button').click();
    await page.waitForTimeout(300);
}
await page.goto(playlistUrl.replace(/\/all$/, '/favorites'), { waitUntil: 'networkidle' });
const favourites = await until(async () => {
    const rows = await rowTexts();
    return rows.length === 2 && rows.every((r) => /Synthetic (Cartoon|Newsroom)/.test(r)) ? rows : null;
}, 8000);
check(!!favourites, 'playlist favourites show their programmes: ' + JSON.stringify(await rowTexts()));
await page.goto(URL_ + '/workspace/global-favorites', { waitUntil: 'networkidle' });
const collection = await until(async () => {
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    return /SYNTHETIC NAMES KIDS Synthetic Cartoon/.test(text) && /Synthetic Guide News Synthetic Newsroom/.test(text) ? text : null;
}, 8000);
check(!!collection, 'the favourites collection shows them with their programmes');
await page.goto(URL_ + '/workspace/global-recent', { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
check(/Recently viewed/.test(await page.locator('main').innerText()), 'the recent collection opens');
check(pageErrors.length === 0, 'no page errors: ' + JSON.stringify(pageErrors.slice(0, 3)));

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exitCode = failures ? 1 : 0;
await browser.close();
