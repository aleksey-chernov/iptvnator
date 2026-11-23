/**
 * Node reference of the embedded XMLTV EPG backend (libs/shared/interfaces/src/lib/
 * embedded-epg.contract.ts), the in-memory twin of the Java backend's EpgRoutes/EpgService:
 * same routes under /api/v1/epg/*, same validation, caps, error envelopes and answers. The
 * contract vectors in tv-shell/tests/fixtures/epg-contract replay against both
 * (tv-shell/tests/epg-reference.test.mjs).
 *
 *   const epg = createEpgReference({ fetchGuide, now });
 *   const { status, body } = await epg.handle('POST', '/v1/epg/current', '{"channelIds":[]}');
 */
import { createQueries, LIMITS } from './epg-reference-queries.mjs';
import { EpgReferenceState } from './epg-reference-state.mjs';

export const EPG_PREFIX = '/v1/epg/';
/** Largest |epoch ms| JavaScript dates accept; a nowMs beyond it means "the server's clock". */
const MAX_TIME_MS = 8.64e15;
const METHODS = {
    status: 'GET', settings: 'PUT', retain: 'POST', import: 'POST', clear: 'POST', current: 'POST',
    metadata: 'POST', 'channel-programs': 'POST', window: 'POST', coverage: 'POST', search: 'POST',
};

class Invalid extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

const error = (status, message, code) => ({ status, body: { message, status, code } });
const ok = (body) => ({ status: 200, body });

function object(text) {
    let parsed;
    try {
        parsed = JSON.parse(text ?? '');
    } catch {
        throw new Invalid('invalid_json', 'Request body is not valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Invalid('invalid_body', 'Request body must be a JSON object');
    }
    return parsed;
}

const field = (body, name) => (Object.hasOwn(body, name) ? body[name] : undefined) ?? null;

/** Trimmed, deduplicated (first kept), blanks dropped; null when absent and not required. */
function strings(body, name, required) {
    const value = field(body, name);
    const invalid = () => new Invalid('invalid_body', `${name} must be an array of strings`);
    if (value === null) {
        if (required) throw invalid();
        return null;
    }
    if (!Array.isArray(value)) throw invalid();
    const out = new Set();
    for (const item of value) {
        if (typeof item !== 'string') throw invalid();
        const trimmed = item.trim();
        if (trimmed) out.add(trimmed);
    }
    return [...out];
}

function string(body, name, required) {
    const value = field(body, name);
    if (value === null && !required) return null;
    if (typeof value !== 'string') throw new Invalid('invalid_body', `${name} must be a string`);
    return value.trim();
}

function bool(body, name) {
    const value = field(body, name);
    if (value === null) return null;
    if (typeof value !== 'boolean') throw new Invalid('invalid_body', `${name} must be a boolean`);
    return value;
}

/** A finite number floored to integer ms, ±Infinity beyond JavaScript dates, null when absent. */
function number(body, name, required) {
    const value = field(body, name);
    if (value === null && !required) return null;
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Invalid('invalid_body', `${name} must be a number`);
    if (Math.abs(value) > MAX_TIME_MS) return value > 0 ? Infinity : -Infinity;
    return Math.floor(value);
}

const head = (items, cap) => items.slice(0, cap);

export function createEpgReference({ fetchGuide, now = () => Date.now(), log } = {}) {
    const state = new EpgReferenceState({ fetchGuide, now, log });
    const keys = (body, cap) => head(strings(body, 'channelIds', true), cap);
    const sources = (body) => {
        const urls = strings(body, 'sourceUrls', false);
        return urls === null ? null : head(urls, LIMITS.sources);
    };
    const clock = (body) => {
        const value = number(body, 'nowMs', false);
        return value === null || !Number.isFinite(value) ? now() : value;
    };
    const queries = (urls) => createQueries(state.scope(urls));

    function route(name, body) {
        switch (name) {
            case 'status':
                return ok(state.status());
            case 'settings': {
                const enabled = bool(body, 'enabled');
                if (enabled !== null) state.setEnabled(enabled);
                return ok({ enabled: state.enabled });
            }
            case 'retain':
                state.retain(head(strings(body, 'urls', true), LIMITS.retainUrls));
                return ok(state.status());
            case 'import': {
                const urls = strings(body, 'urls', true);
                const force = bool(body, 'force');
                const lists = state.importUrls(head(urls, LIMITS.importUrls), urls.slice(LIMITS.importUrls), force === true);
                return { status: 202, body: { ...state.status(), ...lists } };
            }
            case 'clear': {
                const url = string(body, 'url', false);
                if (url === '') throw new Invalid('invalid_body', 'url must not be blank');
                state.clear(url);
                return ok({ success: true });
            }
            case 'current': {
                const ids = keys(body, LIMITS.currentKeys);
                return ok(queries(sources(body)).current(ids, clock(body)));
            }
            case 'metadata':
                return ok(queries(sources(body)).metadata(keys(body, LIMITS.metadataKeys)));
            case 'channel-programs': {
                const key = string(body, 'channelId', true);
                const at = clock(body);
                if (!key) return ok([]);
                return ok(queries(sources(body)).channelPrograms(key, at));
            }
            case 'window':
            case 'coverage': {
                const coverage = name === 'coverage';
                const ids = keys(body, coverage ? LIMITS.coverageKeys : LIMITS.windowKeys);
                const from = number(body, 'fromMs', true);
                const to = number(body, 'toMs', true);
                const urls = sources(body);
                if (!(from < to && Number.isFinite(from) && Number.isFinite(to))) return ok(coverage ? [] : {});
                const reads = queries(urls);
                return ok(coverage ? reads.coverage(ids, from, to) : reads.window(ids, from, to));
            }
            default: {
                const term = string(body, 'term', true);
                const limit = number(body, 'limit', false);
                const n = limit === null ? LIMITS.searchLimit : Math.max(1, Math.min(LIMITS.searchLimit, limit));
                if (!term) return ok([]);
                return ok(queries(null).search(term, n));
            }
        }
    }

    /** One request below /api: `path` like /v1/epg/current, `text` the raw body. */
    function handle(method, path, text) {
        const name = path.startsWith(EPG_PREFIX) ? path.slice(EPG_PREFIX.length) : '';
        const expected = Object.hasOwn(METHODS, name) ? METHODS[name] : null;
        if (!expected) return error(404, 'Not found', 'not_found');
        if (expected !== method) return error(405, 'Method not allowed', 'method_not_allowed');
        if (text && Buffer.byteLength(text, 'utf8') > LIMITS.bodyBytes) return error(413, 'Request body is too large', 'body_too_large');
        try {
            return route(name, method === 'GET' ? {} : object(text));
        } catch (failure) {
            if (failure instanceof Invalid) return error(400, failure.message, failure.code);
            console.error('[epg-reference]', name, 'failed:', failure?.name ?? 'Error');
            return error(500, 'EPG storage failed', 'epg_storage');
        }
    }

    return { handle, idle: () => state.idle(), state };
}

/** Reads a request body up to `cap` bytes; null when it is larger (the rest is drained). */
export function readCappedBody(req, cap = LIMITS.bodyBytes) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size <= cap) chunks.push(chunk);
        });
        req.on('end', () => resolve(size > cap ? null : Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

/** Serves `epg` for a Node request whose path below /api starts with /v1/epg/. */
export async function serveEpg(epg, req, res, path) {
    const text = req.method === 'GET' ? '' : await readCappedBody(req);
    const answer = text === null ? error(413, 'Request body is too large', 'body_too_large') : epg.handle(req.method, path, text);
    res.writeHead(answer.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(answer.body));
}
