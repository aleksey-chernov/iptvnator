/**
 * The Node reference EPG backend (tv-shell/devserver/epg-reference.mjs) against the contract
 * vectors the Java backend generates (fixtures/epg-contract, replay rules in its README), plus
 * the import, status, retain, clear and settings flows the vectors do not cover.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createEpgReference, serveEpg } from '../devserver/epg-reference.mjs';
import { mockGuideXml } from '../devserver/mock-epg.mjs';

const FIXTURES = new URL('./fixtures/epg-contract/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', FIXTURES), 'utf8'));
const HOUR = 60 * 60 * 1000;
const NOW = manifest.nowMs;

/** A reference whose clock and guides the test controls; `files` maps URL → Buffer or Error. */
function reference(files = {}) {
    const clock = { now: NOW };
    const requested = [];
    const epg = createEpgReference({
        now: () => clock.now,
        fetchGuide: async (url) => {
            requested.push(url);
            const file = typeof files[url] === 'function' ? await files[url]() : files[url];
            if (file instanceof Error) throw file;
            if (!file) throw Object.assign(new Error('HTTP 404'), { status: 404 });
            return file;
        },
    });
    const call = (method, route, body) =>
        epg.handle(method, route, typeof body === 'string' ? body : body === undefined ? '' : JSON.stringify(body));
    const status = () => call('GET', '/v1/epg/status').body;
    const source = (url) => status().sources.find((s) => s.url === url);
    const importAt = async (urls, at, force) => {
        clock.now = at;
        const answer = call('POST', '/v1/epg/import', { urls, ...(force ? { force } : {}) });
        await epg.idle();
        return answer;
    };
    return { epg, clock, call, status, source, importAt, requested };
}

const guide = (name) => readFileSync(new URL(name, FIXTURES));
const SYNTHETIC_GUIDE = Buffer.from(mockGuideXml(NOW, 'http://synthetic.example'));
const A = 'http://synthetic.example/epg/a.xml';
const B = 'http://synthetic.example/epg/b.xml.gz';

test('every contract vector replays with the same status and answer', async () => {
    const files = Object.fromEntries(manifest.sources.map((s) => [s.url, guide(s.file)]));
    const { call, source, importAt } = reference(files);
    for (const { url, importedAtMs } of manifest.sources) {
        const answer = await importAt([url], importedAtMs);
        assert.equal(answer.status, 202);
        assert.deepEqual(answer.body.accepted, [url]);
        assert.equal(source(url).state, 'idle', `${url} imported`);
        assert.equal(source(url).lastSuccessAt, new Date(importedAtMs).toISOString());
    }
    const cases = readdirSync(new URL('cases/', FIXTURES)).filter((f) => f.endsWith('.json')).sort();
    assert.ok(cases.length >= 30, 'all vectors found');
    for (const file of cases) {
        const vector = JSON.parse(readFileSync(new URL(`cases/${file}`, FIXTURES), 'utf8'));
        const answer = call(vector.method, vector.route, vector.body);
        assert.equal(answer.status, vector.status, `${file}: status`);
        assert.deepEqual(JSON.parse(JSON.stringify(answer.body)), vector.response, `${file}: answer`);
    }
});

test('import sorts URLs into accepted, skipped and rejected, with freshness and force', async () => {
    const { call, source, importAt, requested } = reference({ [A]: SYNTHETIC_GUIDE, [B]: gzipSync(gzipSync(SYNTHETIC_GUIDE)) });
    const urls = [A, ` ${A} `, B, 'ftp://synthetic.example/epg.xml', 'http://user:secret@synthetic.example/epg.xml', 'not a url', ''];
    const first = await importAt(urls, NOW);
    assert.equal(first.status, 202);
    assert.deepEqual(first.body.accepted, [A, B]);
    assert.deepEqual(first.body.skipped, []);
    assert.deepEqual(first.body.rejected, urls.slice(3, 6));
    assert.deepEqual(first.body.sources.map((s) => [s.state, s.queuePosition]), [['queued', 1], ['queued', 2]]);
    for (const url of [A, B]) {
        assert.equal(source(url).state, 'idle');
        assert.ok(source(url).channels === 5 && source(url).programmes > 400, 'stored the guide, two gzip layers for B');
    }
    const fresh = await importAt([A], NOW + 11 * HOUR);
    assert.deepEqual([fresh.body.accepted, fresh.body.skipped], [[], [A]]);
    const forced = await importAt([A], NOW + 11 * HOUR, true);
    assert.deepEqual(forced.body.accepted, [A]);
    const stale = await importAt([B], NOW + 13 * HOUR);
    assert.deepEqual(stale.body.accepted, [B]);
    assert.deepEqual(requested, [A, B, A, B]);
    const overCap = Array.from({ length: 22 }, (_, i) => `http://synthetic.example/epg/${i}.xml`);
    const capped = call('POST', '/v1/epg/import', { urls: overCap });
    assert.deepEqual(capped.body.rejected, overCap.slice(20));
});

test('generations never decrease and revisions move on publish, clear and retain drops', async () => {
    const { call, status, source, importAt } = reference({ [A]: SYNTHETIC_GUIDE, [B]: SYNTHETIC_GUIDE });
    await importAt([A, B], NOW);
    const before = status();
    assert.equal(before.revision, 2);
    assert.deepEqual(before.sources.map((s) => s.generation), [1, 2]);
    assert.equal(before.totals.programmes, source(A).programmes + source(B).programmes);
    assert.ok(before.totals.databaseBytes > 0);
    assert.deepEqual(call('POST', '/v1/epg/clear', { url: A }), { status: 200, body: { success: true } });
    assert.equal(status().revision, 3);
    assert.equal(source(A), undefined);
    await importAt([A], NOW);
    assert.equal(source(A).generation, 3, 'a new generation after the clear');
    const kept = call('POST', '/v1/epg/retain', { urls: [A] });
    assert.deepEqual(kept.body.sources.map((s) => s.url), [A]);
    assert.equal(kept.body.revision, 5);
    assert.equal(call('POST', '/v1/epg/retain', { urls: [A, B] }).body.revision, 5, 'nothing dropped');
    const read = call('POST', '/v1/epg/current', { channelIds: ['synthetic.guide.news'], nowMs: NOW });
    assert.equal(read.body['synthetic.guide.news'].channel, 'synthetic.guide.news');
    call('POST', '/v1/epg/clear', {});
    assert.deepEqual(status().sources, []);
    assert.deepEqual(call('POST', '/v1/epg/current', { channelIds: ['synthetic.guide.news'] }).body, { 'synthetic.guide.news': null });
    assert.equal(call('POST', '/v1/epg/clear', { url: '  ' }).body.message, 'url must not be blank');
});

test('a clear, a retain drop or disabling cancels the running import and keeps the old guide', async () => {
    let release;
    const gate = () => new Promise((resolve) => (release = () => resolve(SYNTHETIC_GUIDE)));
    const { call, status, source, epg, importAt } = reference({ [A]: gate, [B]: SYNTHETIC_GUIDE });
    await importAt([B], NOW);
    call('POST', '/v1/epg/import', { urls: [A] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(source(A).state, 'loading');
    assert.deepEqual(source(A).stats, { totalChannels: 0, totalPrograms: 0 });
    call('POST', '/v1/epg/retain', { urls: [B] });
    release();
    await epg.idle();
    assert.equal(source(A), undefined);
    assert.equal(status().totals.programmes, source(B).programmes);

    call('POST', '/v1/epg/import', { urls: [A] });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(call('PUT', '/v1/epg/settings', { enabled: false }).body, { enabled: false });
    release();
    await epg.idle();
    assert.equal(source(A).state, 'idle');
    assert.equal(source(A).lastSuccessAt, undefined, 'the cancelled import published nothing');
    const disabled = call('POST', '/v1/epg/import', { urls: [A], force: true });
    assert.deepEqual([disabled.body.accepted, disabled.body.skipped], [[], [A]]);
    assert.equal(status().enabled, false);
    assert.ok(call('POST', '/v1/epg/current', { channelIds: ['synthetic.guide.news'] }).body['synthetic.guide.news'], 'queries keep answering');
    assert.deepEqual(call('PUT', '/v1/epg/settings', {}).body, { enabled: false });
    assert.deepEqual(call('PUT', '/v1/epg/settings', { enabled: true }).body, { enabled: true });
});

test('failed imports report a code and the host only, and keep the previous guide', async () => {
    const files = {
        [A]: SYNTHETIC_GUIDE,
        'http://synthetic.example/missing.xml': undefined,
        'http://synthetic.example/offline.xml': Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
        'http://synthetic.example/broken.xml': Buffer.from('<tv><channel id="x">'),
        'http://synthetic.example/broken.gz': Buffer.from([0x1f, 0x8b, 0, 1, 2, 3]),
        'http://synthetic.example/old.xml': Buffer.from(mockGuideXml(NOW - 40 * 24 * HOUR, 'http://synthetic.example')),
    };
    const { source, importAt, clock } = reference(files);
    await importAt(Object.keys(files), NOW);
    const codes = Object.keys(files).map((url) => [source(url).state, source(url).errorCode ?? null]);
    assert.deepEqual(codes, [['idle', null], ['error', 'epg_http_status'], ['error', 'epg_network'],
        ['error', 'epg_parse_failed'], ['error', 'epg_parse_failed'], ['error', 'epg_empty']]);
    assert.equal(source('http://synthetic.example/missing.xml').errorHost, 'synthetic.example');
    files[A] = Buffer.from('not xml');
    const previous = source(A);
    await importAt([A], NOW + 13 * HOUR, true);
    assert.equal(source(A).errorCode, 'epg_parse_failed');
    assert.equal(source(A).lastSuccessAt, previous.lastSuccessAt);
    assert.equal(source(A).programmes, previous.programmes, 'the old guide stays');
    clock.now = NOW;
});

test('a 21st source is refused with epg_too_many_sources', async () => {
    const urls = Array.from({ length: 21 }, (_, i) => `http://synthetic.example/epg/${i}.xml`);
    const { source, importAt, call } = reference(Object.fromEntries(urls.map((url) => [url, SYNTHETIC_GUIDE])));
    await importAt(urls.slice(0, 20), NOW);
    const answer = await importAt([urls[20]], NOW);
    assert.deepEqual(answer.body.accepted, [urls[20]]);
    assert.deepEqual([source(urls[20]).state, source(urls[20]).errorCode], ['error', 'epg_too_many_sources']);
    assert.ok(source(urls[20]).generation > source(urls[19]).generation);
    call('POST', '/v1/epg/clear', { url: urls[0] });
    await importAt([urls[20]], NOW);
    assert.equal(source(urls[20]).state, 'idle', 'accepted once a slot is free');
});

test('routes answer with the contract envelopes over HTTP', async () => {
    const { epg } = reference();
    const server = createServer((req, res) => serveEpg(epg, req, res, new URL(req.url, 'http://127.0.0.1').pathname.replace(/^\/api/, '')));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}/api`;
    try {
        const status = await fetch(`${base}/v1/epg/status`);
        assert.equal(status.headers.get('cache-control'), 'no-store');
        assert.match(status.headers.get('content-type'), /^application\/json/);
        assert.deepEqual(await status.json(), { revision: 0, enabled: true, sources: [], totals: { programmes: 0, databaseBytes: 4096 } });
        const expect = async (path, init, code, statusCode) => {
            const response = await fetch(base + path, init);
            assert.equal(response.status, statusCode, path);
            assert.equal((await response.json()).code, code);
        };
        await expect('/v1/epg/unknown', {}, 'not_found', 404);
        await expect('/v1/epg/status', { method: 'POST', body: '{}' }, 'method_not_allowed', 405);
        await expect('/v1/epg/search', { method: 'POST', body: JSON.stringify({ term: 'x'.repeat(300 * 1024) }) }, 'body_too_large', 413);
        await expect('/v1/epg/settings', { method: 'PUT', body: '{"enabled":"yes"}' }, 'invalid_body', 400);
        await expect('/v1/epg/import', { method: 'POST', body: '' }, 'invalid_json', 400);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});
