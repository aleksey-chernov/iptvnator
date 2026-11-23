import type {
    ElectronBridgeEpgProgress,
    EmbeddedEpgSourceStatus,
    EmbeddedEpgStatus,
} from '@iptvnator/shared/interfaces';

export type EmbeddedEpgProgressListener = (
    progress: ElectronBridgeEpgProgress
) => void;

/** Called after every poll: the status, or `undefined` when the poll failed. */
export type EmbeddedEpgStatusListener = (
    status: EmbeddedEpgStatus | undefined
) => void;

export interface EmbeddedEpgStatusPollerOptions {
    readonly readStatus: () => Promise<EmbeddedEpgStatus>;
    /** Text for a source's error code; never the code itself. */
    readonly formatError: (code: string | undefined) => string;
    readonly intervalMs?: number;
    readonly document?: Pick<
        Document,
        'addEventListener' | 'visibilityState'
    > | null;
}

interface TrackedSource {
    readonly generation: number;
    readonly active: boolean;
    /** The outcome of `generation` has been seen (or predates this page). */
    readonly settled: boolean;
    readonly lastSuccessAt?: string;
    readonly progressKey?: string;
}

const isActive = (source: EmbeddedEpgSourceStatus) =>
    source.state === 'queued' || source.state === 'loading';

/**
 * Turns `GET /v1/epg/status` into the desktop's progress events. Polls once
 * a second while a `fetchEpg` waits (`hold`) or a source is queued or
 * loading, otherwise only when the page becomes visible. The first status is
 * a silent baseline; afterwards events go only to URLs this page requested:
 * `queued`, `loading`, then `complete`, `error` or `cancelled` once per
 * generation. A requested source that disappears (a clear, a retain drop)
 * is reported `cancelled`, so its progress row goes away.
 */
export class EmbeddedEpgStatusPoller {
    private readonly listeners = new Set<EmbeddedEpgProgressListener>();
    private readonly statusListeners = new Set<EmbeddedEpgStatusListener>();
    private readonly requested = new Set<string>();
    private readonly tracked = new Map<string, TrackedSource>();
    private readonly intervalMs: number;
    private baseline: Promise<void> | undefined;
    private hasBaseline = false;
    private latestStatus: EmbeddedEpgStatus | undefined;
    private holds = 0;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private inFlight: Promise<EmbeddedEpgStatus | undefined> | undefined;
    private inFlightEpoch = 0;
    /** Moves on every mutation answer, so an older poll cannot overwrite it. */
    private epoch = 0;
    private failures = 0;

    constructor(private readonly options: EmbeddedEpgStatusPollerOptions) {
        this.intervalMs = options.intervalMs ?? 1_000;
        const doc = options.document;
        doc?.addEventListener('visibilitychange', () => {
            if (doc.visibilityState === 'visible') void this.poll();
        });
    }

    get latest(): EmbeddedEpgStatus | undefined {
        return this.latestStatus;
    }

    /** Polls that failed in a row; 0 after any answer. */
    get consecutiveFailures(): number {
        return this.failures;
    }

    onProgress(listener: EmbeddedEpgProgressListener): void {
        this.listeners.add(listener);
    }

    onStatus(listener: EmbeddedEpgStatusListener): () => void {
        this.statusListeners.add(listener);
        return () => this.statusListeners.delete(listener);
    }

    markRequested(urls: readonly string[]): void {
        for (const url of urls) this.requested.add(url);
    }

    emit(progress: ElectronBridgeEpgProgress): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(progress);
            } catch {
                // One failing listener must not starve the others.
            }
        }
    }

    /** Resolves after the first status was read (or could not be). */
    ensureBaseline(): Promise<void> {
        this.baseline ??= this.poll().then(() => {
            // Without an answer, later statuses are diffed against nothing.
            this.hasBaseline = true;
        });
        return this.baseline;
    }

    /** Keeps polling until the returned release is called. */
    hold(): () => void {
        this.holds++;
        this.schedule();
        let released = false;
        return () => {
            if (released) return;
            released = true;
            this.holds--;
        };
    }

    /**
     * Reads the status once. A read already in flight is shared, unless a
     * mutation answered since it started: its answer will be dropped, so a
     * fresh read follows it.
     */
    poll(): Promise<EmbeddedEpgStatus | undefined> {
        if (this.inFlight) {
            return this.inFlightEpoch === this.epoch
                ? this.inFlight
                : this.inFlight.then(() => this.poll());
        }
        const epoch = this.epoch;
        this.inFlightEpoch = epoch;
        const read = this.options.readStatus().then(
            (status) => {
                this.failures = 0;
                if (epoch === this.epoch) this.observe(status);
                return status;
            },
            () => {
                this.failures++;
                this.notify(undefined);
                return undefined;
            }
        );
        this.inFlight = read.finally(() => {
            this.inFlight = undefined;
            this.schedule();
        });
        return this.inFlight;
    }

    /** A status a mutation answered with: newer than any poll in flight. */
    observeMutation(status?: EmbeddedEpgStatus): void {
        this.epoch++;
        if (status) this.observe(status);
    }

    private observe(status: EmbeddedEpgStatus): void {
        const silent = !this.hasBaseline;
        this.hasBaseline = true;
        this.latestStatus = status;
        const present = new Set<string>();
        for (const source of status.sources) {
            present.add(source.url);
            this.track(source, silent);
        }
        for (const [url, previous] of this.tracked) {
            if (present.has(url)) continue;
            this.tracked.delete(url);
            if (!silent && this.requested.has(url)) {
                this.emit({
                    url,
                    generation: previous.generation,
                    status: 'cancelled',
                });
            }
        }
        this.notify(status);
        this.schedule();
    }

    private track(source: EmbeddedEpgSourceStatus, silent: boolean): void {
        const previous = this.tracked.get(source.url);
        const active = isActive(source);
        const next: TrackedSource = {
            generation: source.generation,
            active,
            settled: !active,
            lastSuccessAt: source.lastSuccessAt,
            progressKey: active ? progressKey(source) : undefined,
        };
        this.tracked.set(source.url, next);
        if (silent || !this.requested.has(source.url)) return;

        if (active) {
            if (previous?.progressKey !== next.progressKey) {
                this.emit({
                    url: source.url,
                    generation: source.generation,
                    status: source.state === 'queued' ? 'queued' : 'loading',
                    ...(source.queuePosition === undefined
                        ? {}
                        : { queuePosition: source.queuePosition }),
                    ...(source.stats ? { stats: source.stats } : {}),
                });
            }
            return;
        }

        const unseenOutcome = previous
            ? !previous.settled || previous.generation !== source.generation
            : source.state === 'error';
        if (unseenOutcome) this.emitOutcome(source, previous);
    }

    private emitOutcome(
        source: EmbeddedEpgSourceStatus,
        previous: TrackedSource | undefined
    ): void {
        const base = { url: source.url, generation: source.generation };
        if (source.state === 'error') {
            this.emit({
                ...base,
                status: 'error',
                error: this.options.formatError(source.errorCode),
            });
        } else if (source.lastSuccessAt !== previous?.lastSuccessAt) {
            this.emit({ ...base, status: 'complete' });
        } else {
            this.emit({ ...base, status: 'cancelled' });
        }
    }

    private notify(status: EmbeddedEpgStatus | undefined): void {
        for (const listener of [...this.statusListeners]) listener(status);
    }

    private schedule(): void {
        if (this.timer !== undefined || this.inFlight) return;
        const busy =
            this.holds > 0 ||
            (this.latestStatus?.sources.some(isActive) ?? false);
        if (!busy) return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.poll();
        }, this.intervalMs);
    }
}

function progressKey(source: EmbeddedEpgSourceStatus): string {
    return [
        source.state,
        source.generation,
        source.queuePosition ?? '',
        source.stats?.totalChannels ?? '',
        source.stats?.totalPrograms ?? '',
    ].join('|');
}
