import type {
    ElectronBridgeEpgProgress,
    EmbeddedEpgSourceStatus,
} from '@iptvnator/shared/interfaces';
import { EmbeddedEpgBackend } from './embedded-epg-backend';
import { EmbeddedEpgClient } from './embedded-epg-client';
import {
    createFakeFetch,
    RecordedRequest,
    source,
    statusOf,
} from './test-stubs/embedded-epg-fakes';

const A = 'https://epg.example.com/synthetic-a.xml';
const B = 'https://epg.example.com/synthetic-b.xml';
const LOCAL = '/home/synthetic/guide.xml';
const NOW = Date.parse('2026-11-23T12:00:00.000Z');

/** A tiny stateful stand-in for the TV server's EPG routes. */
class FakeServer {
    sources = new Map<string, EmbeddedEpgSourceStatus>();
    generation = 10;
    enabled = true;
    statusFails = false;
    importFails = false;
    readonly fake = createFakeFetch((request) => this.answer(request));

    paths(): string[] {
        return this.fake.requests.map((r) => `${r.method} ${r.path}`);
    }

    set(url: string, patch: Partial<EmbeddedEpgSourceStatus>): void {
        this.sources.set(url, {
            ...(this.sources.get(url) ?? source(url)),
            ...patch,
        });
    }

    private status() {
        return statusOf([...this.sources.values()], 1, this.enabled);
    }

    private answer(request: RecordedRequest) {
        const body = (request.body ?? {}) as Record<string, unknown>;
        const route = request.path.replace('/api/v1/epg/', '');
        if (route === 'status') {
            return this.statusFails
                ? { status: 503, body: { code: 'epg_storage' } }
                : { body: this.status() };
        }
        if (route === 'import')
            return this.importFails
                ? { status: 503, body: { code: 'epg_storage' } }
                : this.import(body);
        if (route === 'clear') {
            if (typeof body['url'] === 'string')
                this.sources.delete(body['url']);
            else this.sources.clear();
            return { body: { success: true } };
        }
        if (route === 'retain') return { body: this.status() };
        if (route === 'settings') {
            this.enabled = body['enabled'] as boolean;
            return { body: { enabled: this.enabled } };
        }
        if (route === 'current') {
            const ids = body['channelIds'] as string[];
            return { body: Object.fromEntries(ids.map((id) => [id, null])) };
        }
        if (route === 'coverage') return { status: 500, body: {} };
        return { body: [] };
    }

    private import(body: Record<string, unknown>) {
        const accepted: string[] = [];
        const skipped: string[] = [];
        const rejected: string[] = [];
        for (const url of body['urls'] as string[]) {
            const existing = this.sources.get(url);
            if (!url.startsWith('https://')) rejected.push(url);
            else if (!body['force'] && existing?.lastSuccessAt)
                skipped.push(url);
            else {
                accepted.push(url);
                this.set(url, {
                    state: 'queued',
                    generation: ++this.generation,
                });
            }
        }
        return {
            status: 202,
            body: { ...this.status(), accepted, skipped, rejected },
        };
    }
}

describe('EmbeddedEpgBackend', () => {
    let server: FakeServer;
    let backend: EmbeddedEpgBackend;
    let events: ElectronBridgeEpgProgress[];

    function create(options: { maxPollFailures?: number } = {}) {
        backend = new EmbeddedEpgBackend({
            client: new EmbeddedEpgClient(server.fake.fetch),
            document: null,
            now: () => NOW,
            ...options,
        });
        backend.setMessageFormatter((key) => `[${key}]`);
        events = [];
        backend.onEpgProgress((event) => events.push(event));
        return backend;
    }

    beforeEach(() => {
        jest.useFakeTimers();
        server = new FakeServer();
    });

    afterEach(() => jest.useRealTimers());

    it('resolves fetchEpg after the accepted import completed, with progress on the way', async () => {
        create();
        const result = backend.fetchEpg([` ${A} `, A]);
        await jest.advanceTimersByTimeAsync(0);
        server.set(A, {
            state: 'loading',
            stats: { totalChannels: 2, totalPrograms: 9 },
        });
        await jest.advanceTimersByTimeAsync(1_000);
        server.set(A, {
            state: 'idle',
            lastSuccessAt: new Date(NOW).toISOString(),
        });
        await jest.advanceTimersByTimeAsync(1_000);

        await expect(result).resolves.toEqual({ success: true, skipped: [] });
        expect(events.map((event) => event.status)).toEqual([
            'queued',
            'loading',
            'complete',
        ]);
        expect(server.fake.requests[1].body).toEqual({ urls: [A] });
    });

    it('answers at once when every source is fresh, passing skipped through', async () => {
        server.set(A, {
            lastSuccessAt: new Date(NOW - 3_600_000).toISOString(),
        });
        create();

        await expect(backend.fetchEpg([A])).resolves.toEqual({
            success: true,
            skipped: [A],
        });
        expect(events).toEqual([]);
    });

    it('fails with translated text when every accepted import failed', async () => {
        create();
        const result = backend.forceFetchEpg(A);
        await jest.advanceTimersByTimeAsync(0);
        server.set(A, { state: 'error', errorCode: 'epg_parse_failed' });
        await jest.advanceTimersByTimeAsync(1_000);

        await expect(result).resolves.toEqual({
            success: false,
            skipped: [],
            message: '[EPG.IMPORT_ERROR.PARSE_FAILED]',
        });
        expect(server.fake.requests[1].body).toEqual({
            urls: [A],
            force: true,
        });
        expect(events.at(-1)).toEqual({
            url: A,
            generation: 11,
            status: 'error',
            error: '[EPG.IMPORT_ERROR.PARSE_FAILED]',
        });
    });

    it('succeeds when one accepted import works and reports a rejected path in the panel', async () => {
        create();
        const result = backend.fetchEpg([A, B, LOCAL]);
        await jest.advanceTimersByTimeAsync(0);
        server.set(A, {
            state: 'idle',
            lastSuccessAt: new Date(NOW).toISOString(),
        });
        server.set(B, { state: 'error', errorCode: 'epg_timeout' });
        await jest.advanceTimersByTimeAsync(1_000);

        await expect(result).resolves.toMatchObject({ success: true });
        expect(events).toContainEqual({
            url: LOCAL,
            status: 'error',
            error: '[EPG.IMPORT_ERROR.INVALID_URL]',
        });
    });

    it('fails a request with only rejected URLs, and one with no URL at all', async () => {
        create();

        await expect(backend.fetchEpg([LOCAL])).resolves.toEqual({
            success: false,
            skipped: [],
            message: '[EPG.IMPORT_ERROR.INVALID_URL]',
        });
        await expect(backend.fetchEpg([' '])).resolves.toEqual({
            success: false,
            message: '[EPG.IMPORT_ERROR.INVALID_URL]',
        });
    });

    it('reports every requested URL in the panel when the import request itself fails', async () => {
        server.importFails = true;
        create();

        await expect(backend.fetchEpg([A, B])).resolves.toEqual({
            success: false,
            message: '[EPG.IMPORT_ERROR.STORAGE]',
        });
        expect(events).toEqual([
            { url: A, status: 'error', error: '[EPG.IMPORT_ERROR.STORAGE]' },
            { url: B, status: 'error', error: '[EPG.IMPORT_ERROR.STORAGE]' },
        ]);
    });

    it('gives up after five failed status polls in a row', async () => {
        create();
        const result = backend.fetchEpg([A]);
        await jest.advanceTimersByTimeAsync(0);
        server.statusFails = true;
        await jest.advanceTimersByTimeAsync(5_000);

        await expect(result).resolves.toEqual({
            success: false,
            skipped: [],
            message: '[EPG.IMPORT_ERROR.UNAVAILABLE]',
        });
    });

    it('clears everything, then imports the owned sources again with force', async () => {
        create();
        await backend.retainEpgSources([A, ` ${B} `]);
        server.set(A, { lastSuccessAt: new Date(NOW).toISOString() });

        await expect(backend.clearEpgData()).resolves.toEqual({
            success: true,
        });
        await jest.advanceTimersByTimeAsync(0);

        const bodies = server.fake.requests.map((request) => request.body);
        expect(bodies).toContainEqual({ urls: [A, B] });
        expect(bodies.at(-1)).toEqual({ urls: [A, B], force: true });
        expect(server.paths()).toContain('POST /api/v1/epg/clear');
    });

    it('clears one source and reports its row cancelled', async () => {
        create();
        const pending = backend.fetchEpg([A]);
        await jest.advanceTimersByTimeAsync(0);

        await expect(backend.clearEpgDataForSource(` ${A} `)).resolves.toEqual({
            success: true,
        });
        await jest.advanceTimersByTimeAsync(1_000);

        expect(events.at(-1)).toEqual({
            url: A,
            generation: 11,
            status: 'cancelled',
        });
        await expect(pending).resolves.toMatchObject({ success: false });
    });

    it('applies only a changed enabled flag on reconcile and never waits for it', async () => {
        create();
        await jest.advanceTimersByTimeAsync(0);
        const settings = () =>
            server.fake.requests.filter((r) => r.path.endsWith('/settings'));

        await expect(backend.reconcileEpgSources([A], true)).resolves.toEqual({
            success: true,
        });
        expect(settings()).toHaveLength(0);

        await backend.reconcileEpgSources([A], false);
        await backend.reconcileEpgSources([A]);
        expect(settings().map((r) => r.body)).toEqual([{ enabled: false }]);
    });

    it('sends the enabled flag and skips a repeat', async () => {
        create();
        await jest.advanceTimersByTimeAsync(0);

        await backend.setEpgEnabled(false);
        await backend.setEpgEnabled(false);

        expect(server.enabled).toBe(false);
        expect(
            server.paths().filter((p) => p.endsWith('/settings'))
        ).toHaveLength(1);
    });

    it('never sends an owned set over the cap', async () => {
        create();
        const urls = Array.from(
            { length: 101 },
            (_, index) => `https://epg.example.com/guide-${index}.xml`
        );

        await backend.retainEpgSources(urls);

        expect(server.paths()).not.toContain('POST /api/v1/epg/retain');
    });

    it('answers reads without a request while no source has a guide', async () => {
        server.set(A, { state: 'queued' });
        create();
        await jest.advanceTimersByTimeAsync(0);
        const before = server.fake.requests.length;

        await expect(
            backend.getChannelPrograms('synthetic-1')
        ).resolves.toEqual([]);
        await expect(
            backend.getCurrentProgramsBatch([' synthetic-1 ', 'synthetic-1'])
        ).resolves.toEqual({ 'synthetic-1': null });
        await expect(
            backend.getEpgChannelMetadata(['synthetic-1'])
        ).resolves.toEqual({
            'synthetic-1': null,
        });
        await expect(
            backend.getEpgProgramsForChannels({
                channelIds: ['synthetic-1'],
                fromMs: 1,
                toMs: 2,
            })
        ).resolves.toEqual({ 'synthetic-1': [] });
        await expect(
            backend.getEpgProgramCoverage({
                channelIds: ['synthetic-1'],
                fromMs: 1,
                toMs: 2,
            })
        ).resolves.toEqual([]);
        await expect(backend.searchEpgPrograms('news')).resolves.toEqual([]);

        expect(server.fake.requests).toHaveLength(before);
    });

    it('reads through the server once a guide is published, with desktop error rules', async () => {
        server.set(A, { lastSuccessAt: new Date(NOW).toISOString() });
        create();
        await jest.advanceTimersByTimeAsync(0);

        await expect(
            backend.getCurrentProgramsBatch(['synthetic-1'], {
                nowMs: 5,
                sourceUrls: [A],
            })
        ).resolves.toEqual({ 'synthetic-1': null });
        await expect(
            backend.getEpgProgramCoverage({
                channelIds: ['synthetic-1'],
                fromMs: 1,
                toMs: 2,
            })
        ).rejects.toBeDefined();
        await expect(
            backend.getEpgProgramsForChannels({
                channelIds: ['synthetic-1'],
                fromMs: 2,
                toMs: 1,
            })
        ).resolves.toEqual({});
        await backend.searchEpgPrograms(' news ', 500);

        const last = server.fake.requests.at(-1);
        expect(last?.body).toEqual({ term: 'news', limit: 50 });
        expect(
            server.fake.requests.find((r) => r.path.endsWith('/current'))?.body
        ).toEqual({
            channelIds: ['synthetic-1'],
            sourceUrls: [A],
            nowMs: 5,
        });
    });

    it('answers a failed schedule with [] unless rejectOnError is set', async () => {
        server.set(A, { lastSuccessAt: new Date(NOW).toISOString() });
        create();
        await jest.advanceTimersByTimeAsync(0);
        server.statusFails = true;
        jest.spyOn(
            EmbeddedEpgClient.prototype,
            'channelPrograms'
        ).mockRejectedValue(new Error('synthetic'));

        await expect(
            backend.getChannelPrograms('synthetic-1')
        ).resolves.toEqual([]);
        await expect(
            backend.getChannelPrograms('synthetic-1', { rejectOnError: true })
        ).rejects.toThrow('synthetic');
        jest.restoreAllMocks();
    });

    it('checks freshness against the last success, treating a future stamp as stale', async () => {
        server.set(A, {
            lastSuccessAt: new Date(NOW - 2 * 3_600_000).toISOString(),
        });
        server.set(B, {
            lastSuccessAt: new Date(NOW + 3_600_000).toISOString(),
        });
        create();

        await expect(backend.checkEpgFreshness([A, B, LOCAL])).resolves.toEqual(
            {
                freshUrls: [A],
                staleUrls: [B, LOCAL],
            }
        );
        await expect(backend.checkEpgFreshness([A], 1)).resolves.toEqual({
            freshUrls: [],
            staleUrls: [A],
        });
    });
});
