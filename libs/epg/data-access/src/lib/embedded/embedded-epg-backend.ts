import {
    EMBEDDED_EPG_ERROR_CODES,
    EMBEDDED_EPG_LIMITS,
} from '@iptvnator/shared/interfaces/embedded-epg';
import type {
    ElectronBridgeEpgFetchResult,
    ElectronBridgeErrorResult,
    ElectronBridgeEpgFreshnessResult,
    ElectronBridgeResult,
    EmbeddedEpgImportResponse,
    EpgRuntimeBackend,
} from '@iptvnator/shared/interfaces';
import { EmbeddedEpgClient } from './embedded-epg-client';
import { settleEmbeddedEpgImport } from './embedded-epg-import-settle';
import {
    EMBEDDED_EPG_LOCAL_ERRORS,
    embeddedEpgErrorKey,
    type EmbeddedEpgMessageFormatter,
} from './embedded-epg-messages';
import { EmbeddedEpgReads, normalizeList } from './embedded-epg-reads';
import { EmbeddedEpgStatusPoller } from './embedded-epg-status-poller';

/** The bridge methods the embedded backend answers; mapping and the file picker stay desktop-only. */
export type EmbeddedEpgBackendMethod =
    | 'fetchEpg'
    | 'forceFetchEpg'
    | 'clearEpgData'
    | 'clearEpgDataForSource'
    | 'reconcileEpgSources'
    | 'retainEpgSources'
    | 'setEpgEnabled'
    | 'checkEpgFreshness'
    | 'getChannelPrograms'
    | 'getCurrentProgramsBatch'
    | 'getEpgChannelMetadata'
    | 'getEpgProgramsForChannels'
    | 'getEpgProgramCoverage'
    | 'searchEpgPrograms'
    | 'onEpgProgress';

export interface EmbeddedEpgBackendOptions {
    readonly client?: EmbeddedEpgClient;
    readonly document?: Pick<
        Document,
        'addEventListener' | 'visibilityState'
    > | null;
    readonly pollIntervalMs?: number;
    readonly settleTimeoutMs?: number;
    readonly maxPollFailures?: number;
    readonly now?: () => number;
}

const HOUR_MS = 3_600_000;
/** A success stamped further ahead than this is a wrong clock: stale. */
const FUTURE_SKEW_MS = 10 * 60_000;

/**
 * The renderer's EPG backend for the Android TV shell: the Electron bridge
 * shapes over the embedded XMLTV HTTP contract. `fetchEpg` resolves after
 * the accepted imports settled, as on desktop; reads are in
 * `EmbeddedEpgReads`.
 */
export class EmbeddedEpgBackend
    extends EmbeddedEpgReads
    implements Required<Pick<EpgRuntimeBackend, EmbeddedEpgBackendMethod>>
{
    private readonly messages: { format: EmbeddedEpgMessageFormatter };
    private readonly now: () => number;
    private readonly settleTimeoutMs: number;
    private readonly maxPollFailures: number;
    /** The last retained owned set, plus URLs requested since then. */
    private retained: string[] = [];
    private readonly requestedSinceRetain = new Set<string>();
    private enabledKnown: boolean | undefined;

    constructor(options: EmbeddedEpgBackendOptions = {}) {
        const client = options.client ?? new EmbeddedEpgClient();
        const messages = { format: (key: string) => key };
        const poller = new EmbeddedEpgStatusPoller({
            readStatus: () => client.status(),
            formatError: (code) => messages.format(embeddedEpgErrorKey(code)),
            intervalMs: options.pollIntervalMs,
            document: options.document,
        });
        super(client, poller);
        this.messages = messages;
        this.now = options.now ?? Date.now;
        this.settleTimeoutMs = options.settleTimeoutMs ?? 35 * 60_000;
        this.maxPollFailures = options.maxPollFailures ?? 5;
        void poller.ensureBaseline().then(() => {
            this.enabledKnown ??= poller.latest?.enabled;
        });
    }

    /** Set by the app with `TranslateService.instant`; keys are `EPG.IMPORT_ERROR.*`. */
    setMessageFormatter(formatter: EmbeddedEpgMessageFormatter): void {
        this.messages.format = formatter;
    }

    fetchEpg(urls: string[]): Promise<ElectronBridgeEpgFetchResult> {
        return this.importAndSettle(urls, false);
    }

    forceFetchEpg(url: string): Promise<ElectronBridgeEpgFetchResult> {
        return this.importAndSettle([url], true);
    }

    /** Clears every guide, then imports the owned sources again (forced). */
    async clearEpgData(): Promise<ElectronBridgeResult> {
        try {
            await this.client.clear();
        } catch (error) {
            return this.failedResult(error);
        }
        this.poller.observeMutation();
        const owned = [
            ...new Set([...this.retained, ...this.requestedSinceRetain]),
        ];
        if (owned.length > 0) {
            void this.importAndSettle(owned, true).catch(() => undefined);
        } else {
            void this.poller.poll();
        }
        return { success: true };
    }

    async clearEpgDataForSource(
        sourceUrl: string
    ): Promise<ElectronBridgeResult> {
        const url = sourceUrl.trim();
        try {
            await this.client.clear(url);
        } catch (error) {
            return this.failedResult(error);
        }
        this.requestedSinceRetain.delete(url);
        this.retained = this.retained.filter((owned) => owned !== url);
        this.poller.observeMutation();
        void this.poller.poll();
        return { success: true };
    }

    /**
     * Applies only the enabled flag, answering from memory: ownership comes
     * through `retainEpgSources`, and startup never waits for the server.
     */
    reconcileEpgSources(
        _urls: string[],
        epgEnabled?: boolean
    ): Promise<ElectronBridgeResult> {
        if (epgEnabled !== undefined && epgEnabled !== this.enabledKnown) {
            this.enabledKnown = epgEnabled;
            this.client.setEnabled(epgEnabled).catch(() => {
                this.enabledKnown = undefined;
            });
        }
        return Promise.resolve({ success: true });
    }

    async retainEpgSources(urls: string[]): Promise<void> {
        const owned = normalizeList(urls);
        // Over the cap the server would ignore the rest and drop them.
        if (owned.length > EMBEDDED_EPG_LIMITS.retainUrls) return;
        this.retained = owned;
        this.requestedSinceRetain.clear();
        try {
            this.poller.observeMutation(await this.client.retain(owned));
        } catch {
            // The next retain sends the whole set again.
        }
    }

    async setEpgEnabled(enabled: boolean): Promise<void> {
        if (enabled === this.enabledKnown) return;
        try {
            this.enabledKnown = (await this.client.setEnabled(enabled)).enabled;
        } catch {
            this.enabledKnown = undefined;
        }
    }

    /** Fresh: a success within `maxAgeHours`, not stamped in the future. */
    async checkEpgFreshness(
        urls: string[],
        maxAgeHours: number = EMBEDDED_EPG_LIMITS.freshHours
    ): Promise<ElectronBridgeEpgFreshnessResult> {
        const requested = normalizeList(urls);
        const status = await this.poller.poll();
        const now = this.now();
        const fresh = (url: string) => {
            const source = status?.sources.find((entry) => entry.url === url);
            const at = Date.parse(source?.lastSuccessAt ?? '');
            return (
                Number.isFinite(at) &&
                at <= now + FUTURE_SKEW_MS &&
                now - at < maxAgeHours * HOUR_MS
            );
        };
        return {
            freshUrls: requested.filter(fresh),
            staleUrls: requested.filter((url) => !fresh(url)),
        };
    }

    /**
     * Result: success unless every accepted URL failed, and something was
     * accepted or skipped; `skipped` from the server; a translated message,
     * never a URL. Rejected URLs, and every URL of a failed request, get a
     * synthetic error event.
     */
    private async importAndSettle(
        urls: string[],
        force: boolean
    ): Promise<ElectronBridgeEpgFetchResult> {
        const invalid = EMBEDDED_EPG_ERROR_CODES.InvalidUrl;
        const requested = normalizeList(urls);
        if (requested.length === 0) {
            return { success: false, message: this.message(invalid) };
        }
        for (const url of requested) this.requestedSinceRetain.add(url);
        this.poller.markRequested(requested);
        await this.poller.ensureBaseline();

        let response: EmbeddedEpgImportResponse;
        try {
            response = await this.client.import(requested, force);
        } catch (error) {
            // The panel is the only place a TV import failure shows.
            const message = this.message(codeOf(error));
            for (const url of requested) {
                this.poller.emit({ url, status: 'error', error: message });
            }
            return { success: false, message };
        }
        this.poller.observeMutation(response);
        for (const url of response.rejected) {
            this.poller.emit({
                url,
                status: 'error',
                error: this.message(invalid),
            });
        }

        const outcomes = await settleEmbeddedEpgImport(this.poller, response, {
            timeoutMs: this.settleTimeoutMs,
            maxPollFailures: this.maxPollFailures,
        });
        const failures: { code?: string }[] = [];
        outcomes.forEach((outcome) => {
            if (!outcome.ok) failures.push(outcome);
        });
        const { accepted, skipped } = response;
        const success =
            !(accepted.length > 0 && failures.length === accepted.length) &&
            accepted.length + skipped.length > 0;
        if (success) return { success, skipped: [...skipped] };
        return {
            success,
            skipped: [...skipped],
            message: this.message(failures[0] ? failures[0].code : invalid),
        };
    }

    private failedResult(error: unknown): ElectronBridgeErrorResult {
        return { success: false, error: this.message(codeOf(error)) };
    }

    private message(code: string | undefined): string {
        return this.messages.format(embeddedEpgErrorKey(code));
    }
}

/** Creates the backend the web app selects with `EPG_BACKEND: 'embedded'`. */
export function createEmbeddedEpgBackend(
    options: EmbeddedEpgBackendOptions = {}
): EmbeddedEpgBackend {
    return new EmbeddedEpgBackend({
        document: typeof document === 'undefined' ? null : document,
        ...options,
    });
}

/** A request that got no answer is "unavailable"; a 5xx carries its code. */
function codeOf(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code;
    if (typeof code === 'string' && code.startsWith('epg_')) return code;
    return EMBEDDED_EPG_LOCAL_ERRORS.Unavailable;
}
