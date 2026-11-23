import {
    EmbeddedEpgClient,
    EmbeddedEpgRequestError,
    EMBEDDED_EPG_TIMEOUTS,
} from './embedded-epg-client';
import { createFakeFetch, statusOf } from './test-stubs/embedded-epg-fakes';

const keys = (count: number, prefix = 'synthetic-') =>
    Array.from({ length: count }, (_, index) => `${prefix}${index}`);

describe('EmbeddedEpgClient', () => {
    afterEach(() => jest.useRealTimers());

    it('talks to the page origin under /api with JSON bodies', async () => {
        const { fetch, requests } = createFakeFetch(() => ({
            body: statusOf([]),
        }));
        const client = new EmbeddedEpgClient(fetch);

        await client.status();
        await client.setEnabled(false);
        await client.retain(['https://epg.example.com/a.xml']);
        await client.clear();
        await client.clear('https://epg.example.com/a.xml');

        expect(
            requests.map(({ method, path, body }) => [method, path, body])
        ).toEqual([
            ['GET', '/api/v1/epg/status', undefined],
            ['PUT', '/api/v1/epg/settings', { enabled: false }],
            [
                'POST',
                '/api/v1/epg/retain',
                { urls: ['https://epg.example.com/a.xml'] },
            ],
            ['POST', '/api/v1/epg/clear', {}],
            [
                'POST',
                '/api/v1/epg/clear',
                { url: 'https://epg.example.com/a.xml' },
            ],
        ]);
    });

    it('splits now-playing keys at 500 and sends the chunks in parallel', async () => {
        let open = 0;
        let maxOpen = 0;
        const { fetch, requests } = createFakeFetch(async (request) => {
            open++;
            maxOpen = Math.max(maxOpen, open);
            await Promise.resolve();
            open--;
            const ids = (request.body as { channelIds: string[] }).channelIds;
            return {
                body: Object.fromEntries(ids.map((id) => [id, null])),
            };
        });
        const client = new EmbeddedEpgClient(fetch);

        const answer = await client.current(
            keys(1095),
            ['https://epg.example.com/a.xml'],
            42
        );

        expect(Object.keys(answer)).toHaveLength(1095);
        expect(
            requests.map(
                (request) =>
                    (request.body as { channelIds: string[] }).channelIds.length
            )
        ).toEqual([500, 500, 95]);
        expect(requests[0].body).toMatchObject({
            sourceUrls: ['https://epg.example.com/a.xml'],
            nowMs: 42,
        });
        expect(maxOpen).toBe(3);
    });

    it('keeps the keys of answered chunks when another chunk fails', async () => {
        const { fetch } = createFakeFetch((request) => {
            const ids = (request.body as { channelIds: string[] }).channelIds;
            return ids[0] === 'synthetic-0'
                ? { body: { 'synthetic-0': null } }
                : { status: 503, body: { code: 'epg_storage' } };
        });
        const client = new EmbeddedEpgClient(fetch);

        await expect(client.metadata(keys(600))).resolves.toEqual({
            'synthetic-0': null,
        });
    });

    it('rejects a keyed read when every chunk failed', async () => {
        const { fetch } = createFakeFetch(() => ({
            status: 503,
            body: { message: 'Storage unavailable', code: 'epg_storage' },
        }));
        const client = new EmbeddedEpgClient(fetch);

        await expect(client.current(keys(3))).rejects.toMatchObject({
            status: 503,
            code: 'epg_storage',
        });
    });

    it('splits guide windows at 100 keys and coverage at 2000, and rejects coverage on any failure', async () => {
        const { fetch, requests } = createFakeFetch((request) => {
            const ids = (request.body as { channelIds: string[] }).channelIds;
            if (request.path.endsWith('/coverage') && ids.length < 2000)
                return { status: 500, body: {} };
            return {
                body: request.path.endsWith('/coverage')
                    ? ids.slice(0, 1)
                    : Object.fromEntries(ids.map((id) => [id, []])),
            };
        });
        const client = new EmbeddedEpgClient(fetch);
        const query = { channelIds: keys(250), fromMs: 1, toMs: 2 };

        await expect(client.window(query)).resolves.toEqual(
            Object.fromEntries(keys(250).map((id) => [id, []]))
        );
        expect(requests).toHaveLength(3);
        await expect(
            client.coverage({ ...query, channelIds: keys(2000) })
        ).resolves.toEqual(['synthetic-0']);
        await expect(
            client.coverage({ ...query, channelIds: keys(2001) })
        ).rejects.toBeInstanceOf(EmbeddedEpgRequestError);
    });

    it('queues more than 20 import URLs in order and merges the answers', async () => {
        const { fetch, requests } = createFakeFetch((request) => {
            const urls = (request.body as { urls: string[] }).urls;
            return {
                status: 202,
                body: {
                    ...statusOf([]),
                    accepted: urls.slice(1),
                    skipped: urls.slice(0, 1),
                    rejected: [],
                },
            };
        });
        const client = new EmbeddedEpgClient(fetch);
        const urls = keys(25, 'https://epg.example.com/guide-');

        const answer = await client.import(urls, true);

        expect(requests.map((request) => request.body)).toEqual([
            { urls: urls.slice(0, 20), force: true },
            { urls: urls.slice(20), force: true },
        ]);
        expect(answer.skipped).toEqual([urls[0], urls[20]]);
        expect(answer.accepted).toHaveLength(23);
    });

    it('aborts a lookup after the renderer deadline', async () => {
        jest.useFakeTimers();
        const { fetch, requests } = createFakeFetch(
            (request) =>
                new Promise((_resolve, reject) =>
                    request.signal?.addEventListener('abort', () =>
                        reject(new Error('aborted'))
                    )
                )
        );
        const client = new EmbeddedEpgClient(fetch);

        const read = client.channelPrograms('synthetic-1');
        const failed = expect(read).rejects.toMatchObject({
            status: 0,
            code: 'timeout',
        });
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_TIMEOUTS.lookup);

        await failed;
        expect(requests[0].signal?.aborted).toBe(true);
    });

    it('reports a network failure without a URL in the message', async () => {
        const client = new EmbeddedEpgClient(() =>
            Promise.reject(new Error('offline http://192.0.2.1/secret'))
        );

        const error = await client.status().catch((caught) => caught);

        expect(error).toBeInstanceOf(EmbeddedEpgRequestError);
        expect(error.message).not.toContain('http');
    });
});
