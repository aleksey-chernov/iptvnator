import { inject, Injectable, Injector, signal } from '@angular/core';
import { LazySnackBar } from '@iptvnator/services/lazy-snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, from, Observable, of } from 'rxjs';
import { catchError, filter, switchMap, take, tap } from 'rxjs/operators';
import {
    EpgChannelMetadata,
    EpgProgram,
    epgProviderClockMs,
} from '@iptvnator/shared/interfaces';
import {
    EpgPreferencesService,
    EpgSourceSettingsService,
    SettingsStore,
} from '@iptvnator/services';
import {
    EpgLookupOptions,
    EpgRuntimeBridgeService,
} from './epg-runtime-bridge.service';
import type { EpgScheduleFeed } from './epg-schedule-feed';
import { EpgProgramCache } from './epg-program-cache';
import { EpgLookupLoader } from './epg-lookup-loader';
import type { EpgLookupContext } from './epg-lookup-context';
import {
    normalizeLookupChannelIds,
    normalizeLookupSourceUrls,
} from './epg-lookup-normalization.util';
import { normalizeEpgUrls } from '@iptvnator/shared/m3u-utils';

@Injectable({
    providedIn: 'root',
})
export class EpgService {
    private readonly injector = inject(Injector);
    private snackBar = inject(LazySnackBar);
    private translate = inject(TranslateService);
    private readonly epgBridge = inject(EpgRuntimeBridgeService);
    private readonly settingsStore = inject(SettingsStore);
    private readonly sourceSettings = inject(EpgSourceSettingsService);
    private readonly epgPreferences = inject(EpgPreferencesService);

    /**
     * Counts changes of the stored programmes (an import, a mapping, a
     * changed source set), for views that keep their own schedule reads.
     */
    private readonly scheduleRevisionState = signal(0);
    readonly scheduleRevision = this.scheduleRevisionState.asReadonly();

    constructor() {
        let wasEnabled = this.epgPreferences.enabled();
        this.sourceSettings.changed$.subscribe(() => {
            this.clearCache();
            this.scheduleRevisionState.update((revision) => revision + 1);
            this.currentEpgPrograms.next([]);
            const enabled = this.epgPreferences.enabled();
            this.epgAvailable.next(enabled);
            if (enabled && !wasEnabled) {
                void this.fetchEpg(
                    this.sourceSettings.getFetchableSourceUrls()
                );
            }
            wasEnabled = enabled;
            // The remaining sources may still carry the channel's schedule.
            if (enabled) this.withScheduleFeed((feed) => feed.refill());
        });
        // An import finished anywhere — a refresh or retry from Settings,
        // a startup or background import — replaces the stored programmes,
        // also before any channel was opened (the airing cache).
        this.epgBridge.onProgress?.((progress) => {
            if (progress.status === 'complete') this.refreshEpgData();
        });
    }

    /** Loaded with the first channel opened (`epg-schedule-feed.ts`). */
    private scheduleFeed: Promise<EpgScheduleFeed> | null = null;

    /** The dynamic import; a field so specs can substitute it. */
    loadScheduleFeed = () => import('./epg-schedule-feed');

    private epgAvailable = new BehaviorSubject<boolean>(false);
    private currentEpgPrograms = new BehaviorSubject<EpgProgram[]>([]);

    /** 60 s "currently airing" memory, keyed by scope + display offset. */
    private readonly programCache = new EpgProgramCache(
        () => this.epgOffsetMinutes(),
        () => this.sourceSettings.guard()
    );

    /** The whole "what is on air" scope ladder, single channel or batch. */
    private readonly lookupContext: EpgLookupContext = {
        bridge: this.epgBridge,
        cache: this.programCache,
        guard: () => (source) =>
            source.pipe(
                this.sourceSettings.guard(),
                this.epgPreferences.guard()
            ),
        offsetMinutes: () => this.epgOffsetMinutes(),
        clockMs: () => this.epgClockMs(),
        globalSourceUrls: (excluding) => this.getGlobalEpgSourceUrls(excluding),
    };
    private readonly lookups = new EpgLookupLoader(
        this.lookupContext,
        () => this.epgPreferences.enabled(),
        () => this.sourceSettings.revision()
    );

    /** Display offset every "currently airing" decision in here is made with. */
    private epgOffsetMinutes(): number {
        return this.settingsStore.resolvedEpgOffsetMinutes();
    }

    /**
     * Wall-clock now expressed in the provider's uncorrected EPG clock. Raw
     * programme rows are compared against this instant, so the row picked
     * as "now" is the one the UI also renders as "now" once it shifts the
     * times for display (`epg-display-offset.util.ts`, clock form).
     */
    private epgClockMs(): number {
        return epgProviderClockMs(Date.now(), this.epgOffsetMinutes());
    }

    readonly epgAvailable$ = this.epgAvailable.asObservable();
    readonly currentEpgPrograms$ = this.currentEpgPrograms.asObservable();

    /**
     * Fetches EPG from the given URLs
     */
    async fetchEpg(urls: string[]): Promise<void> {
        if (!this.epgBridge.supportsImport) return;

        // Filter out empty and duplicate URLs and send all URLs at once.
        const revision = this.sourceSettings.revision();
        await this.settingsStore.loadSettings();
        if (!this.epgPreferences.enabled()) return;
        await this.sourceSettings.waitForReconciliation();
        const validUrls = this.sourceSettings.retainCurrentSources(
            normalizeEpgUrls(urls),
            revision
        );
        if (validUrls.length === 0) return;

        from(
            this.epgBridge.fetchEpg(
                validUrls,
                this.settingsStore.getTrustOptions()
            )
        )
            .pipe(
                this.sourceSettings.guard(),
                this.epgPreferences.guard(),
                tap((result) => {
                    if (result === null) return;

                    if (result.success) {
                        this.refreshEpgData();
                        this.epgAvailable.next(true);
                    } else {
                        this.epgAvailable.next(false);
                        // With progress reporting, every failed source is a
                        // row of the import panel, with its error and a
                        // Retry; a toast would repeat the backend's text
                        // beside that row. A runtime that imports without
                        // reporting progress has no row, so it keeps the
                        // generic toast.
                        if (!this.epgBridge.supportsProgress) {
                            this.showErrorSnackbar();
                        }
                    }
                }),
                catchError((err) => {
                    console.error('EPG fetch error:', err);
                    this.epgAvailable.next(false);
                    this.showErrorSnackbar();
                    return of(null);
                })
            )
            .subscribe();
    }

    /** Reads a channel's schedule into `currentEpgPrograms$`. */
    getChannelPrograms(channelId: string, archiveDays = 0): void {
        if (!this.epgBridge.supportsProgramLookup) return;
        this.scheduleFeed ??= this.loadScheduleFeed().then(
            ({ EpgScheduleFeed }) =>
                new EpgScheduleFeed(
                    this.lookupContext,
                    this.epgPreferences,
                    this.injector,
                    this.currentEpgPrograms,
                    this.epgAvailable,
                    () => this.showErrorSnackbar()
                )
        );
        this.withScheduleFeed((feed) => feed.read(channelId, archiveDays));
    }

    /**
     * A channel's schedule, read without making it the open channel's (the
     * TV schedule pane follows the focused row, not the playing one). Empty
     * when EPG is off, the runtime has no programme reads, or the read fails
     * or takes longer than `timeoutMs`.
     */
    readChannelSchedule(
        channelId: string,
        archiveDays = 0,
        timeoutMs = 5000
    ): Promise<EpgProgram[]> {
        if (
            !channelId ||
            !this.epgPreferences.enabled() ||
            !this.epgBridge.supportsProgramLookup
        ) {
            return Promise.resolve([]);
        }
        const read = Promise.all([
            this.epgBridge.getChannelPrograms(channelId, {
                nowMs: this.epgClockMs(),
                ...(archiveDays > 0 ? { archiveDays } : {}),
            }),
            import('./epg-program-normalization.util'),
        ]).then(([programs, { normalizeEpgPrograms }]) =>
            normalizeEpgPrograms(programs ?? [])
        );
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<EpgProgram[]>((resolve) => {
            timer = setTimeout(() => resolve([]), timeoutMs);
        });
        return Promise.race([read, late])
            .catch(() => [])
            .finally(() => clearTimeout(timer));
    }

    /**
     * The open channel's schedule (`currentEpgPrograms$`) once it is the one
     * read for `channelId`: at once when it already is, else when that read
     * publishes. Empty when EPG is off, this runtime reads no schedules, or
     * no channel was opened. For the Android TV shell's built-in player
     * banner, which must not show the previous channel's programmes.
     */
    scheduleFor(channelId: string): Observable<EpgProgram[]> {
        const pending = this.scheduleFeed;
        if (
            !pending ||
            !channelId ||
            !this.epgPreferences.enabled() ||
            !this.epgBridge.supportsProgramLookup
        ) {
            return of([]);
        }
        return from(pending).pipe(
            switchMap((feed) =>
                this.currentEpgPrograms.pipe(
                    filter(() => feed.publishedChannelId === channelId)
                )
            ),
            take(1)
        );
    }

    /**
     * A channel without an EPG key was opened: its panel is empty, and a
     * later refill must not bring back the previous channel's schedule.
     */
    clearSchedule(): void {
        this.withScheduleFeed((feed) => feed.clear());
    }

    /**
     * The stored EPG changed (an import, a mapping): drop the "currently
     * airing" cache and read the open channel's schedule again, so its
     * programme panel does not stay empty or stale until the next zap.
     */
    refreshEpgData(): void {
        this.clearCache();
        this.scheduleRevisionState.update((revision) => revision + 1);
        this.withScheduleFeed((feed) => feed.refill());
    }

    /** In call order, once the feed is loaded; nothing before a first zap. */
    private withScheduleFeed(run: (feed: EpgScheduleFeed) => void): void {
        const pending = this.scheduleFeed;
        void pending?.then(run, () => {
            if (this.scheduleFeed === pending) this.scheduleFeed = null;
        });
    }

    /**
     * The generic EPG failure toast, for failures no import panel row
     * reports (the bridge call itself, a programme lookup). Material's
     * default bottom-centre position, as every other toast.
     */
    private showErrorSnackbar(): void {
        void this.snackBar.open(
            this.translate.instant('EPG.ERROR'),
            this.translate.instant('CLOSE'),
            { duration: 3000 }
        );
    }

    /**
     * Gets the current EPG program for a specific channel (with caching)
     * @param channelId Channel ID (tvg-id or channel name)
     * @returns Observable of current program or null
     */
    getCurrentProgramForChannel(
        channelId: string,
        options?: EpgLookupOptions
    ): Observable<EpgProgram | null> {
        if (
            !this.epgPreferences.enabled() ||
            !this.epgBridge.supportsProgramLookup ||
            !channelId
        ) {
            return of(null);
        }
        return this.lookups.run(
            ({ single }) => single.forChannel(channelId, options),
            null
        );
    }

    /**
     * Gets current programs for multiple channels (batch operation)
     * @param channelIds Array of channel IDs
     * @returns Observable of Map with channelId -> current program
     */
    getCurrentProgramsForChannels(
        channelIds: string[],
        options?: EpgLookupOptions
    ): Observable<Map<string, EpgProgram | null>> {
        if (
            !this.epgPreferences.enabled() ||
            !this.epgBridge.supportsProgramLookup
        ) {
            return of(new Map());
        }
        if (!channelIds || channelIds.length === 0) {
            return of(new Map());
        }
        return this.lookups.run(
            ({ current }) => current.forChannels(channelIds, options),
            new Map<string, EpgProgram | null>()
        );
    }

    getChannelMetadataForChannels(
        channelIds: string[],
        options?: EpgLookupOptions
    ): Observable<Map<string, EpgChannelMetadata | null>> {
        if (
            !this.epgPreferences.enabled() ||
            !this.epgBridge.supportsChannelMetadata
        ) {
            return of(new Map());
        }

        const normalizedChannelIds = normalizeLookupChannelIds(channelIds);
        if (normalizedChannelIds.length === 0) {
            return of(new Map());
        }

        return this.lookups.run(
            ({ metadata }) =>
                metadata.forChannels(
                    normalizedChannelIds,
                    normalizeLookupSourceUrls(options)
                ),
            new Map<string, EpgChannelMetadata | null>()
        );
    }

    private getGlobalEpgSourceUrls(excluding: string[] = []): string[] {
        const excludedUrls = new Set(excluding);
        return normalizeEpgUrls(
            this.settingsStore.getSettings().epgUrl ?? []
        ).filter((url) => !excludedUrls.has(url));
    }

    /**
     * Clears the program cache (useful when EPG is refreshed)
     */
    clearCache(): void {
        this.programCache.clear();
    }
}
