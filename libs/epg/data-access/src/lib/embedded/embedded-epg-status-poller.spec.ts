import type {
    ElectronBridgeEpgProgress,
    EmbeddedEpgStatus,
} from '@iptvnator/shared/interfaces';
import { EmbeddedEpgStatusPoller } from './embedded-epg-status-poller';
import { source, statusOf } from './test-stubs/embedded-epg-fakes';

const A = 'https://epg.example.com/synthetic-a.xml';
const B = 'https://epg.example.com/synthetic-b.xml';

class FakeDocument {
    visibilityState: DocumentVisibilityState = 'visible';
    private listener?: () => void;
    addEventListener(_type: string, listener: () => void) {
        this.listener = listener;
    }
    show() {
        this.visibilityState = 'visible';
        this.listener?.();
    }
}

describe('EmbeddedEpgStatusPoller', () => {
    let current: EmbeddedEpgStatus;
    let readStatus: jest.Mock<Promise<EmbeddedEpgStatus>, []>;
    let events: ElectronBridgeEpgProgress[];
    let doc: FakeDocument;
    let poller: EmbeddedEpgStatusPoller;

    beforeEach(() => {
        jest.useFakeTimers();
        current = statusOf([]);
        readStatus = jest.fn(async () => current);
        events = [];
        doc = new FakeDocument();
        poller = new EmbeddedEpgStatusPoller({
            readStatus,
            formatError: (code) => `text for ${code}`,
            document: doc as unknown as Document,
        });
        poller.onProgress((event) => events.push(event));
    });

    afterEach(() => jest.useRealTimers());

    it('takes the first status as a silent baseline', async () => {
        current = statusOf([
            source(A, { lastSuccessAt: '2026-01-01T00:00:00.000Z' }),
            source(B, { state: 'error', errorCode: 'epg_network' }),
        ]);
        poller.markRequested([A, B]);

        await poller.ensureBaseline();

        expect(events).toEqual([]);
        expect(poller.latest).toBe(current);
    });

    it('reports queued, loading and complete once each for a requested source', async () => {
        await poller.ensureBaseline();
        poller.markRequested([A]);
        const release = poller.hold();

        poller.observeMutation(
            statusOf([
                source(A, { state: 'queued', generation: 7, queuePosition: 1 }),
            ])
        );
        current = statusOf([
            source(A, {
                state: 'loading',
                generation: 7,
                stats: { totalChannels: 3, totalPrograms: 40 },
            }),
        ]);
        await jest.advanceTimersByTimeAsync(1_000);
        await jest.advanceTimersByTimeAsync(1_000);
        current = statusOf([
            source(A, {
                generation: 7,
                lastSuccessAt: '2026-11-23T10:00:00.000Z',
            }),
        ]);
        await jest.advanceTimersByTimeAsync(1_000);
        release();
        await jest.advanceTimersByTimeAsync(5_000);

        expect(events).toEqual([
            { url: A, generation: 7, status: 'queued', queuePosition: 1 },
            {
                url: A,
                generation: 7,
                status: 'loading',
                stats: { totalChannels: 3, totalPrograms: 40 },
            },
            { url: A, generation: 7, status: 'complete' },
        ]);
        // Baseline, three held polls, and the one already scheduled when
        // the hold was released; then polling stops.
        expect(readStatus).toHaveBeenCalledTimes(5);
    });

    it('never reports sources this page did not request', async () => {
        await poller.ensureBaseline();
        poller.observeMutation(
            statusOf([source(B, { state: 'loading', generation: 2 })])
        );
        poller.observeMutation(statusOf([]));

        expect(events).toEqual([]);
    });

    it('reports an error with translated text and without an error code', async () => {
        await poller.ensureBaseline();
        poller.markRequested([A]);
        poller.observeMutation(
            statusOf([source(A, { state: 'queued', generation: 3 })])
        );
        poller.observeMutation(
            statusOf([
                source(A, {
                    state: 'error',
                    generation: 3,
                    errorCode: 'epg_http_status',
                    errorHost: 'epg.example.com',
                }),
            ])
        );

        expect(events.at(-1)).toEqual({
            url: A,
            generation: 3,
            status: 'error',
            error: 'text for epg_http_status',
        });
    });

    it('reports a source that failed before it was ever queued (source cap)', async () => {
        await poller.ensureBaseline();
        poller.markRequested([A]);
        poller.observeMutation(
            statusOf([
                source(A, {
                    state: 'error',
                    generation: 9,
                    errorCode: 'epg_too_many_sources',
                }),
            ])
        );

        expect(events).toEqual([
            {
                url: A,
                generation: 9,
                status: 'error',
                error: 'text for epg_too_many_sources',
            },
        ]);
    });

    it('cancels a requested source that disappears, keeping its generation', async () => {
        current = statusOf([source(A, { generation: 4 })]);
        await poller.ensureBaseline();
        poller.markRequested([A]);

        current = statusOf([]);
        await poller.poll();

        expect(events).toEqual([
            { url: A, generation: 4, status: 'cancelled' },
        ]);
    });

    it('reports cancelled when an import ends without a success', async () => {
        await poller.ensureBaseline();
        poller.markRequested([A]);
        poller.observeMutation(
            statusOf([source(A, { state: 'loading', generation: 5 })])
        );
        poller.observeMutation(statusOf([source(A, { generation: 5 })]));

        expect(events.at(-1)).toEqual({
            url: A,
            generation: 5,
            status: 'cancelled',
        });
    });

    it('polls every second only while held or importing, and once when the page becomes visible', async () => {
        await poller.ensureBaseline();
        expect(readStatus).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(10_000);
        expect(readStatus).toHaveBeenCalledTimes(1);

        const release = poller.hold();
        await jest.advanceTimersByTimeAsync(3_000);
        expect(readStatus).toHaveBeenCalledTimes(4);
        release();
        await jest.advanceTimersByTimeAsync(10_000);
        expect(readStatus).toHaveBeenCalledTimes(5);

        doc.show();
        await jest.advanceTimersByTimeAsync(0);
        expect(readStatus).toHaveBeenCalledTimes(6);

        current = statusOf([source(B, { state: 'queued' })]);
        doc.show();
        await jest.advanceTimersByTimeAsync(2_000);
        expect(readStatus).toHaveBeenCalledTimes(9);
    });

    it('drops a poll answer that started before a mutation answer', async () => {
        await poller.ensureBaseline();
        poller.markRequested([A]);
        let answer!: (status: EmbeddedEpgStatus) => void;
        readStatus.mockImplementationOnce(
            () => new Promise((resolve) => (answer = resolve))
        );
        const stale = poller.poll();
        const fresh = statusOf([source(A, { state: 'queued', generation: 2 })]);
        poller.observeMutation(fresh);
        answer(statusOf([]));
        await stale;

        expect(poller.latest).toBe(fresh);
        expect(events.map((event) => event.status)).toEqual(['queued']);
    });

    it('reads again after a mutation instead of sharing a stale read', async () => {
        await poller.ensureBaseline();
        let answer!: (status: EmbeddedEpgStatus) => void;
        readStatus.mockImplementationOnce(
            () => new Promise((resolve) => (answer = resolve))
        );
        const stale = poller.poll();
        poller.observeMutation();
        current = statusOf([source(A)]);
        const fresh = poller.poll();
        answer(statusOf([]));

        await expect(fresh).resolves.toBe(current);
        await stale;
        expect(poller.latest).toBe(current);
        expect(readStatus).toHaveBeenCalledTimes(3);
    });

    it('counts failed polls in a row and resets after an answer', async () => {
        await poller.ensureBaseline();
        readStatus.mockRejectedValueOnce(new Error('synthetic'));
        readStatus.mockRejectedValueOnce(new Error('synthetic'));
        const results: unknown[] = [];
        poller.onStatus((status) => results.push(status));

        await poller.poll();
        await poller.poll();
        expect(poller.consecutiveFailures).toBe(2);
        await poller.poll();

        expect(poller.consecutiveFailures).toBe(0);
        expect(results).toEqual([undefined, undefined, current]);
    });

    it('delivers every event to every listener, even after one throws', async () => {
        const second: ElectronBridgeEpgProgress[] = [];
        poller.onProgress(() => {
            throw new Error('synthetic listener failure');
        });
        poller.onProgress((event) => second.push(event));

        poller.emit({ url: A, status: 'error', error: 'synthetic' });

        expect(events).toHaveLength(1);
        expect(second).toHaveLength(1);
    });
});
