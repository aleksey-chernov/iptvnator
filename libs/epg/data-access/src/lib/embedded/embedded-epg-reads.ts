import { EMBEDDED_EPG_LIMITS } from '@iptvnator/shared/interfaces/embedded-epg';
import type {
    ElectronBridgeCurrentProgramsOptions,
    ElectronBridgeEpgGuideWindow,
    ElectronBridgeEpgLookupOptions,
    ElectronBridgeEpgProgress,
    ElectronBridgeEpgSearchProgram,
    EpgChannelMetadata,
    EpgProgram,
} from '@iptvnator/shared/interfaces';
import type { EmbeddedEpgClient } from './embedded-epg-client';
import type { EmbeddedEpgStatusPoller } from './embedded-epg-status-poller';

/**
 * The read half of the embedded backend, with desktop's error behaviour:
 * schedules answer `[]` unless `rejectOnError`, batches answer `{}` on
 * error, coverage and search reject. Every read short-circuits without a
 * request while the known status has no source with a published guide (the
 * collection and dashboard surfaces ask for Xtream items too).
 */
export class EmbeddedEpgReads {
    constructor(
        protected readonly client: EmbeddedEpgClient,
        protected readonly poller: EmbeddedEpgStatusPoller
    ) {}

    async getChannelPrograms(
        channelId: string,
        options?: ElectronBridgeEpgLookupOptions
    ): Promise<EpgProgram[]> {
        const key = typeof channelId === 'string' ? channelId.trim() : '';
        if (!key || !this.hasGuide()) return [];
        try {
            return await this.client.channelPrograms(
                key,
                options?.sourceUrls,
                options?.nowMs
            );
        } catch (error) {
            if (options?.rejectOnError) throw error;
            return [];
        }
    }

    async getCurrentProgramsBatch(
        channelIds: string[],
        options?: ElectronBridgeCurrentProgramsOptions
    ): Promise<Record<string, EpgProgram | null>> {
        const keys = normalizeList(channelIds);
        if (keys.length === 0) return {};
        if (!this.hasGuide()) return keyedWith(keys, null);
        return this.client
            .current(keys, options?.sourceUrls, options?.nowMs)
            .catch(() => ({}));
    }

    async getEpgChannelMetadata(
        channelIds: string[],
        options?: ElectronBridgeEpgLookupOptions
    ): Promise<Record<string, EpgChannelMetadata | null>> {
        const keys = normalizeList(channelIds);
        if (keys.length === 0) return {};
        if (!this.hasGuide()) return keyedWith(keys, null);
        return this.client
            .metadata(keys, options?.sourceUrls)
            .catch(() => ({}));
    }

    async getEpgProgramsForChannels(
        guideWindow: ElectronBridgeEpgGuideWindow
    ): Promise<Record<string, EpgProgram[]>> {
        const keys = normalizeList(guideWindow.channelIds);
        if (keys.length === 0 || !validWindow(guideWindow)) return {};
        if (!this.hasGuide()) {
            return keyedWith<EpgProgram[]>(keys, []);
        }
        return this.client
            .window({ ...guideWindow, channelIds: keys })
            .catch(() => ({}));
    }

    /** Rejects on error: an empty answer would hide every guide row. */
    async getEpgProgramCoverage(
        guideWindow: ElectronBridgeEpgGuideWindow
    ): Promise<string[]> {
        const keys = normalizeList(guideWindow.channelIds);
        if (keys.length === 0 || !validWindow(guideWindow)) return [];
        if (!this.hasGuide()) return [];
        return this.client.coverage({ ...guideWindow, channelIds: keys });
    }

    async searchEpgPrograms(
        searchTerm: string,
        limit: number = EMBEDDED_EPG_LIMITS.searchLimit
    ): Promise<ElectronBridgeEpgSearchProgram[]> {
        const term = typeof searchTerm === 'string' ? searchTerm.trim() : '';
        if (!term || !this.hasGuide()) return [];
        const capped = Math.min(
            EMBEDDED_EPG_LIMITS.searchLimit,
            Math.max(1, Math.floor(limit) || EMBEDDED_EPG_LIMITS.searchLimit)
        );
        return this.client.search(term, capped);
    }

    /** Several services subscribe once each; every one gets every event. */
    onEpgProgress(callback: (data: ElectronBridgeEpgProgress) => void): void {
        this.poller.onProgress(callback);
    }

    /**
     * False only when a status is known and no source has a published guide.
     * Unknown (the first status is still on its way) lets the request decide.
     */
    protected hasGuide(): boolean {
        const status = this.poller.latest;
        return (
            !status || status.sources.some((source) => !!source.lastSuccessAt)
        );
    }
}

/** Trimmed, deduplicated, without blanks or non-strings. */
export function normalizeList(
    values: readonly unknown[] | undefined
): string[] {
    return [
        ...new Set(
            (values ?? [])
                .filter((value): value is string => typeof value === 'string')
                .map((value) => value.trim())
                .filter(Boolean)
        ),
    ];
}

function keyedWith<T>(keys: readonly string[], value: T): Record<string, T> {
    const result: Record<string, T> = {};
    for (const key of keys) result[key] = value;
    return result;
}

function validWindow(window: ElectronBridgeEpgGuideWindow): boolean {
    return (
        Number.isFinite(window.fromMs) &&
        Number.isFinite(window.toMs) &&
        window.fromMs < window.toMs
    );
}
