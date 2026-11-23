/**
 * Sources, settings and the FIFO import queue of the Node reference EPG backend: EpgState,
 * EpgService and EpgImportRun of the Java backend in memory. Every import gets a new global
 * generation (never decreasing, also across clears); a guide becomes visible only once its
 * import published it, so a failed or cancelled import leaves the previous one in place.
 */
import { LIMITS, newGeneration } from './epg-reference-queries.mjs';
import { decodeGuide, GuideError, parseXmltv } from './epg-xmltv.mjs';

const HOUR_MS = 60 * 60 * 1000;
const FRESH_MS = LIMITS.freshHours * HOUR_MS;
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;
const RETAIN_PAST_MS = 24 * HOUR_MS;
const RETAIN_FUTURE_MS = 14 * 24 * HOUR_MS;
const MAX_URL_LENGTH = 8192;
const WALL_MS = 30 * 60 * 1000;
const READ_TIMEOUT_MS = 60_000;
export const CANCELLED = 'cancelled';

export function validUrl(url) {
    if (url.length > MAX_URL_LENGTH) return false;
    const parsed = URL.parse(url);
    return !!parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
        && parsed.username === '' && parsed.password === '' && parsed.hostname !== '';
}

export function hostOf(url) {
    return URL.parse(url)?.hostname.toLowerCase() || null;
}

/** HttpFetcher failures → contract error codes (EpgImporter.providerCode). */
function fetchCode(error) {
    if (error instanceof GuideError) return error.code;
    if (error && error.status !== undefined) return 'epg_http_status';
    const code = error?.code ?? '';
    if (code === 'ETIMEDOUT') return 'epg_timeout';
    if (code === 'ERR_RESPONSE_TOO_LARGE') return 'epg_too_large';
    if (code === 'ERR_INVALID_URL' || code === 'ERR_INVALID_PROTOCOL') return 'epg_invalid_url';
    return 'epg_network';
}

export class EpgReferenceState {
    /** `fetchGuide(url, {signal, timeoutMs})` → Buffer; `now()` → the server clock in ms. */
    constructor({ fetchGuide, now, log }) {
        this.fetchGuide = fetchGuide;
        this.now = now;
        this.log = log ?? (() => {});
        this.enabled = true;
        this.revision = 0;
        this.nextGen = 1;
        this.nextSeq = 1;
        this.retained = [];
        this.sources = new Map();
        this.queue = [];
        this.generations = new Map();
        this.running = null;
        this.pumping = null;
    }

    importUrls(urls, overCap, force) {
        const now = this.now();
        const accepted = [];
        const skipped = [];
        const rejected = [...overCap];
        for (const url of urls) {
            if (!validUrl(url)) {
                rejected.push(url);
                continue;
            }
            const source = this.sources.get(url);
            if (source) source.lastRequestedAt = now;
            if (!this.enabled) skipped.push(url);
            else if (source && (source.state === 'queued' || source.state === 'loading')) accepted.push(url);
            else if (!force && source && this.fresh(source, now)) skipped.push(url);
            else {
                accepted.push(url);
                this.enqueue(source ?? this.newSource(url, now));
            }
        }
        this.pump();
        return { accepted, skipped, rejected };
    }

    newSource(url, now) {
        const source = {
            url, seq: this.nextSeq++, activeGen: 0, generation: 0, lastRequestedAt: now, lastAttemptAt: 0,
            lastSuccessAt: 0, channels: 0, programmes: 0, errorCode: null, errorHost: null, state: 'idle', stats: null,
        };
        this.sources.set(url, source);
        return source;
    }

    /** Counts toward the source cap: every source but a placeholder refused for the cap. */
    static counted(source) {
        return source.activeGen > 0 || source.errorCode !== 'epg_too_many_sources';
    }

    enqueue(source) {
        source.generation = this.nextGen++;
        source.stats = null;
        const counted = [...this.sources.values()].filter((o) => o !== source && EpgReferenceState.counted(o)).length;
        if (source.activeGen === 0 && counted >= LIMITS.sources) {
            Object.assign(source, { state: 'error', errorCode: 'epg_too_many_sources', errorHost: hostOf(source.url) });
            return;
        }
        Object.assign(source, { state: 'queued', errorCode: null, errorHost: null });
        this.queue.push(source.url);
    }

    fresh(source, now) {
        const at = source.lastSuccessAt;
        return source.activeGen > 0 && at > 0 && at <= now + FUTURE_TOLERANCE_MS && now - at < FRESH_MS;
    }

    retain(urls) {
        this.retained = [...urls];
        const keep = new Set(urls);
        let dropped = false;
        for (const source of [...this.sources.values()]) {
            if (!keep.has(source.url)) {
                this.drop(source);
                dropped = true;
            }
        }
        if (dropped) this.revision++;
    }

    clear(url) {
        for (const source of [...this.sources.values()]) if (url === null || source.url === url) this.drop(source);
        this.revision++;
    }

    drop(source) {
        this.sources.delete(source.url);
        this.queue = this.queue.filter((url) => url !== source.url);
        if (this.running?.source === source) this.running.cancel(CANCELLED);
        if (source.activeGen > 0) this.generations.delete(source.activeGen);
    }

    setEnabled(value) {
        this.enabled = value;
        if (value) return;
        this.running?.cancel(CANCELLED);
        for (const url of this.queue) {
            const source = this.sources.get(url);
            if (source) source.state = 'idle';
        }
        this.queue = [];
    }

    /** Active generations in scope order: `sourceUrls` order, else the most recent success first. */
    scope(sourceUrls) {
        if (sourceUrls && sourceUrls.length) {
            const gens = [];
            for (const url of sourceUrls) {
                const generation = this.generations.get(this.sources.get(url)?.activeGen);
                if (generation && !gens.includes(generation)) gens.push(generation);
            }
            return gens;
        }
        return [...this.sources.values()].filter((s) => s.activeGen > 0)
            .sort((a, b) => b.lastSuccessAt - a.lastSuccessAt || b.seq - a.seq)
            .map((s) => this.generations.get(s.activeGen)).filter(Boolean);
    }

    status() {
        let programmes = 0;
        let databaseBytes = 4096;
        for (const generation of this.generations.values()) databaseBytes += generation.bytes;
        const sources = [...this.sources.values()].map((source) => {
            if (source.activeGen > 0) programmes += source.programmes;
            const out = { url: source.url, state: source.state, generation: source.generation };
            if (source.state === 'queued') {
                const position = this.queue.indexOf(source.url);
                if (position >= 0) out.queuePosition = position + 1;
            }
            if (source.state === 'loading' && source.stats) out.stats = { ...source.stats };
            if (source.lastAttemptAt) out.lastAttemptAt = new Date(source.lastAttemptAt).toISOString();
            if (source.lastSuccessAt) {
                out.lastSuccessAt = new Date(source.lastSuccessAt).toISOString();
                out.channels = source.channels;
                out.programmes = source.programmes;
            }
            if (source.errorCode) out.errorCode = source.errorCode;
            if (source.errorHost) out.errorHost = source.errorHost;
            return out;
        });
        return { revision: this.revision, enabled: this.enabled, sources, totals: { programmes, databaseBytes } };
    }

    /** Resolves once the queue is empty and nothing imports. */
    async idle() {
        while (this.pumping) await this.pumping;
    }

    pump() {
        if (this.pumping || !this.queue.length || !this.enabled) return;
        this.pumping = (async () => {
            // Like the Java executor, the queue starts after the answer that queued it.
            await null;
            try {
                for (let source = this.startNext(); source; source = this.startNext()) await this.run(source);
            } finally {
                this.pumping = null;
            }
        })();
    }

    startNext() {
        while (this.queue.length && this.enabled) {
            const source = this.sources.get(this.queue.shift());
            if (!source || source.state !== 'queued') continue;
            Object.assign(source, { state: 'loading', lastAttemptAt: this.now(), stats: { totalChannels: 0, totalPrograms: 0 } });
            return source;
        }
        return null;
    }

    async run(source) {
        const controller = new AbortController();
        const run = { source, reason: null, cancel: (reason) => {
            run.reason ??= reason;
            controller.abort();
        } };
        this.running = run;
        const wall = setTimeout(() => run.cancel('epg_timeout'), WALL_MS);
        wall.unref?.();
        const clock = this.now();
        const started = Date.now();
        const generation = newGeneration(source.generation);
        let outcome = null;
        let failure = null;
        try {
            const bytes = await this.fetchGuide(source.url, { signal: controller.signal, timeoutMs: READ_TIMEOUT_MS });
            if (run.reason) throw new Error('cancelled');
            const stats = parseXmltv(decodeGuide(bytes), { keepStopFrom: clock - RETAIN_PAST_MS, keepStartUntil: clock + RETAIN_FUTURE_MS }, generation);
            source.stats = { totalChannels: stats.channelsParsed, totalPrograms: stats.programmesParsed };
            if (run.reason) throw new Error('cancelled');
            if (stats.programmesKept === 0 || stats.programmesKept * 20 < stats.programmesValid) throw new GuideError('epg_empty', 'empty');
            outcome = { channels: generation.channels.size, programmes: generation.programmes.length };
        } catch (error) {
            failure = run.reason ? (run.reason === 'epg_timeout' ? 'epg_timeout' : CANCELLED) : fetchCode(error);
        } finally {
            clearTimeout(wall);
            this.running = null;
        }
        source.stats = null;
        const host = hostOf(source.url);
        if (outcome) this.published(source, generation, outcome);
        else this.failed(source, failure);
        this.log(outcome
            ? `EPG import from ${host}: ${outcome.channels} channels, ${outcome.programmes} programmes in ${Date.now() - started} ms`
            : `EPG import from ${host} ended: ${failure}`);
    }

    published(source, generation, outcome) {
        if (this.sources.get(source.url) !== source) return;
        if (source.activeGen > 0) this.generations.delete(source.activeGen);
        this.generations.set(generation.gen, generation);
        Object.assign(source, {
            activeGen: generation.gen, lastSuccessAt: this.now(), channels: outcome.channels, programmes: outcome.programmes,
            state: 'idle', errorCode: null, errorHost: null,
        });
        this.revision++;
    }

    failed(source, code) {
        if (this.sources.get(source.url) !== source) return;
        const cancelled = code === CANCELLED;
        Object.assign(source, {
            state: cancelled ? 'idle' : 'error',
            errorCode: cancelled ? null : code,
            errorHost: cancelled ? null : hostOf(source.url),
        });
    }
}
