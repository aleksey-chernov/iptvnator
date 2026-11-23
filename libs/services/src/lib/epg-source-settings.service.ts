import {
    inject,
    Injectable,
    Injector,
    signal,
    DestroyRef,
} from '@angular/core';
import {
    firstValueFrom,
    Subject,
    Observable,
    MonoTypeOperatorFunction,
    filter,
    takeUntil,
} from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import type { PlaylistMeta } from '@iptvnator/shared/interfaces';
import { filterPlaylistEpgUrlsForFetch } from '@iptvnator/shared/m3u-utils';
import { EpgPreferencesService } from './epg-preferences.service';
import { EPG_RUNTIME_BACKEND } from './epg-runtime-backend.token';
import { PlaylistsService } from './playlists.service';

export class EpgSourceReconciliationError extends Error {
    constructor() {
        super('Failed to reconcile EPG sources');
    }
}

export function normalizeEpgSourceUrls(urls: unknown): string[] {
    return [
        ...new Set(
            (Array.isArray(urls) ? urls : [urls])
                .filter((url): url is string => typeof url === 'string')
                .map((url) => url.trim())
                .filter(Boolean)
        ),
    ];
}

export function epgSourceUrlsChanged(
    previous: string[] | string | undefined,
    next: string[] | string | undefined
): boolean {
    return (
        next !== undefined &&
        JSON.stringify(normalizeEpgSourceUrls(previous).sort()) !==
            JSON.stringify(normalizeEpgSourceUrls(next).sort())
    );
}

export type EpgSourcePlaylist = Pick<
    PlaylistMeta,
    'epgUrls' | 'manualEpgUrls' | 'serverUrl' | 'macAddress'
>;

/**
 * The owned set (global URLs plus every M3U playlist's `epgUrls`) and the
 * fetchable set (global URLs plus each playlist's fetch-eligible ones).
 * Portals never own XMLTV sources.
 */
export function resolveEpgSourceSets(
    globalUrls: string[] | string | undefined,
    playlists: readonly EpgSourcePlaylist[]
): { owned: Set<string>; fetchable: Set<string> } {
    const normalized = normalizeEpgSourceUrls(globalUrls);
    const owned = new Set(normalized);
    const fetchable = new Set(normalized);
    for (const playlist of playlists) {
        if (playlist.serverUrl || playlist.macAddress) continue;
        for (const url of playlist.epgUrls ?? []) {
            if (url.trim()) owned.add(url.trim());
        }
        for (const url of filterPlaylistEpgUrlsForFetch(
            playlist.epgUrls,
            normalized,
            playlist.manualEpgUrls
        )) {
            fetchable.add(url);
        }
    }
    return { owned, fetchable };
}

/** Synchronizes committed global XMLTV settings, never unsaved form edits. */
@Injectable({ providedIn: 'root' })
export class EpgSourceSettingsService {
    private readonly injector = inject(Injector);
    /** Called per use, never its result kept. */
    private readonly resolveEpgBackend = inject(EPG_RUNTIME_BACKEND);
    private readonly preferences = inject(EpgPreferencesService);
    private activeUrls = new Set<string>();
    private fetchableUrls = new Set<string>();
    private reconciliation: Promise<void> | undefined;
    private failedReconciliation: { urls: string[] } | undefined;
    readonly revision = signal(0);
    readonly changed$ = new Subject<void>();

    constructor() {
        this.preferences.changed$
            .pipe(takeUntilDestroyed(inject(DestroyRef)))
            .subscribe(() => {
                this.revision.update((revision) => revision + 1);
                this.changed$.next();
            });
    }

    retainCurrentSources(urls: string[], requestedRevision: number): string[] {
        return requestedRevision === this.revision()
            ? urls
            : urls.filter((url) => this.activeUrls.has(url));
    }

    getFetchableSourceUrls(): string[] {
        return [...this.fetchableUrls];
    }

    guard<T>(): MonoTypeOperatorFunction<T> {
        const revision = this.revision();
        return (source: Observable<T>) =>
            source.pipe(
                takeUntil(this.changed$),
                filter(() => revision === this.revision())
            );
    }

    async waitForReconciliation(): Promise<void> {
        while (this.reconciliation) {
            await this.reconciliation.catch(() => undefined);
        }
    }

    /** A recovered inventory must finish any previously authorized cleanup. */
    async retryFailedReconciliation(): Promise<void> {
        // A save can start between the wait resolving and this continuation.
        // Recheck ownership before scheduling a retry of the failed URL set.
        do {
            await this.waitForReconciliation();
        } while (this.reconciliation);
        if (this.failedReconciliation) {
            await this.synchronize(this.failedReconciliation.urls);
        }
    }

    async synchronize(
        urls: string[] | string | undefined,
        epgEnabled?: boolean
    ): Promise<void> {
        // Without a backend that owns XMLTV sources (the browser PWA) there
        // is nothing to reconcile.
        if (!this.resolveEpgBackend()?.reconcileEpgSources) return;
        // Fence existing lookups before playlist migration or IPC can yield.
        this.revision.update((revision) => revision + 1);
        const previous = this.reconciliation;
        const operation = previous
            ? previous
                  .catch(() => undefined)
                  .then(() => this.reconcile(urls, epgEnabled))
            : this.reconcile(urls, epgEnabled);
        const pending = operation.finally(() => {
            if (this.reconciliation === pending)
                this.reconciliation = undefined;
        });
        this.reconciliation = pending;
        return pending;
    }

    private async reconcile(
        urls: string[] | string | undefined,
        epgEnabled?: boolean
    ): Promise<void> {
        const normalized = normalizeEpgSourceUrls(urls);
        // These globals are committed even if playlist ownership or cleanup
        // cannot be read. Never keep the previous global list on failure.
        this.activeUrls = new Set(normalized);
        this.fetchableUrls = new Set(normalized);
        try {
            // This includes the legacy IndexedDB → SQLite playlist migration.
            const playlists = await firstValueFrom(
                this.injector.get(PlaylistsService).getAllPlaylists()
            );
            const sets = resolveEpgSourceSets(normalized, playlists);
            this.activeUrls = sets.owned;
            this.fetchableUrls = sets.fetchable;
            this.retainOwnedSources([...this.activeUrls]);
            const reconcile = async () => {
                // Read again: the backend can change while playlists migrate.
                const backend = this.resolveEpgBackend();
                if (!backend?.reconcileEpgSources)
                    throw new Error('EPG source reconciliation is unavailable');
                const result =
                    epgEnabled === undefined
                        ? await backend.reconcileEpgSources(normalized)
                        : await backend.reconcileEpgSources(
                              normalized,
                              epgEnabled
                          );
                if (!result.success)
                    throw new Error('EPG source reconciliation failed');
            };
            if (epgEnabled === undefined) await reconcile();
            else
                await this.preferences.synchronizeNative(epgEnabled, reconcile);
            this.failedReconciliation = undefined;
        } catch {
            this.failedReconciliation = { urls: normalized };
            throw new EpgSourceReconciliationError();
        } finally {
            this.revision.update((revision) => revision + 1);
            this.changed$.next();
        }
    }

    /**
     * Embedded runtime only: after a playlist is added, removed or its EPG
     * sources change, hands the owned set of these (store) playlists to the
     * backend, so a removed source is dropped and a new one owned. Unlike
     * `synchronize` it reads no storage, reconciles nothing and leaves the
     * lookup revision alone, so programme caches survive.
     */
    retainPlaylistSources(
        globalUrls: string[] | string | undefined,
        playlists: readonly EpgSourcePlaylist[]
    ): void {
        const sets = resolveEpgSourceSets(globalUrls, playlists);
        this.activeUrls = sets.owned;
        this.fetchableUrls = sets.fetchable;
        this.retainOwnedSources([...sets.owned]);
    }

    /**
     * Hands the complete owned set (global plus every M3U playlist's URLs)
     * to a backend that drops the other sources (the embedded TV backend;
     * Electron prunes inside `reconcileEpgSources`). Only after a successful
     * playlist read, never awaited: ownership never blocks settings.
     */
    private retainOwnedSources(urls: string[]): void {
        const backend = this.resolveEpgBackend();
        if (!backend?.retainEpgSources) return;
        try {
            void backend.retainEpgSources(urls).catch(() => undefined);
        } catch {
            // A synchronous failure is as harmless as a rejected one.
        }
    }
}
