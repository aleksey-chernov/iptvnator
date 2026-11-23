import { DestroyRef, DOCUMENT, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import {
    debounceTime,
    distinctUntilChanged,
    filter,
    firstValueFrom,
    map,
    skip,
    switchMap,
    take,
} from 'rxjs';
import { EpgService } from '@iptvnator/epg/data-access';
import {
    PlaylistActions,
    selectAllPlaylistsMeta,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import {
    EpgSourceSettingsService,
    PlaylistsService,
    resolveEpgSourceSets,
    SettingsStore,
} from '@iptvnator/services';
import type { PlaylistMeta } from '@iptvnator/shared/interfaces';
import { createLogger } from '@iptvnator/portal/shared/util/logger';
import { backfillPlaylistEpgUrls } from './playlist-epg-url-backfill';

/** Background guide refresh while the page is visible; the 12 h freshness rule keeps it cheap. */
export const EMBEDDED_EPG_REFRESH_MS = 6 * 60 * 60 * 1000;
/**
 * The least time between refreshes a page becoming visible starts. Every
 * return from the native player makes the page visible, and the freshness
 * rule skips only sources that succeeded: a failing guide would download
 * and parse again on each return.
 */
export const EMBEDDED_EPG_VISIBLE_REFRESH_MS = 30 * 60 * 1000;
/** Coalesces a burst of playlist changes into one ownership update. */
export const EMBEDDED_EPG_RETAIN_DEBOUNCE_MS = 500;
const CHECKED_KEY = 'iptvnator:embedded-epg-backfill-checked';

const logger = createLogger('EmbeddedEpg');

/**
 * Runs in an injection context once the embedded backend exists: the
 * one-time `epgUrls` backfill after the first inventory load, then a
 * non-forced refresh of every fetchable source every six hours while the
 * page is visible, and when it becomes visible at most once per half hour.
 * Refresh and ownership follow the current playlists and settings, never a
 * startup snapshot: a TV keeps one page for days.
 */
export function startEmbeddedEpg(): void {
    const doc = inject(DOCUMENT);
    const epg = inject(EpgService);
    const store = inject(Store);
    const sources = inject(EpgSourceSettingsService);
    const settings = inject(SettingsStore);
    const destroyRef = inject(DestroyRef);

    void runBackfill().catch((error: unknown) =>
        logger.warn('EPG URL backfill failed', error)
    );

    const globalUrls = () => settings.getSettings().epgUrl;
    const playlists = () => currentPlaylists(store);
    // The startup import has just run.
    let lastRefreshAt = Date.now();
    const refresh = () => {
        if (doc.visibilityState !== 'visible') return;
        lastRefreshAt = Date.now();
        const { fetchable } = resolveEpgSourceSets(globalUrls(), playlists());
        if (fetchable.size > 0) void epg.fetchEpg([...fetchable]);
    };
    const onVisibility = () => {
        if (Date.now() - lastRefreshAt >= EMBEDDED_EPG_VISIBLE_REFRESH_MS)
            refresh();
    };
    doc.addEventListener('visibilitychange', onVisibility);
    const timer = setInterval(refresh, EMBEDDED_EPG_REFRESH_MS);

    // A playlist added, removed or with edited sources changes ownership:
    // retain again, so a removed source is dropped and a new one owned.
    // The first loaded inventory is the startup reconcile's.
    const ownership = store
        .select(selectPlaylistsLoadingFlag)
        .pipe(
            filter(Boolean),
            take(1),
            switchMap(() => store.select(selectAllPlaylistsMeta)),
            map((all) => ownedKey(resolveEpgSourceSets([], all).owned)),
            distinctUntilChanged(),
            skip(1),
            debounceTime(EMBEDDED_EPG_RETAIN_DEBOUNCE_MS)
        )
        .subscribe(() =>
            sources.retainPlaylistSources(globalUrls(), playlists())
        );
    destroyRef.onDestroy(() => {
        doc.removeEventListener('visibilitychange', onVisibility);
        clearInterval(timer);
        ownership.unsubscribe();
    });
}

function currentPlaylists(store: Store): PlaylistMeta[] {
    let playlists: PlaylistMeta[] = [];
    store
        .select(selectAllPlaylistsMeta)
        .pipe(take(1))
        .subscribe((value) => (playlists = value));
    return playlists;
}

function ownedKey(owned: Set<string>): string {
    return [...owned].sort().join('\n');
}

async function runBackfill(): Promise<void> {
    const store = inject(Store);
    const playlistsService = inject(PlaylistsService);
    const sources = inject(EpgSourceSettingsService);
    const settings = inject(SettingsStore);
    const storage = localStorageOf(inject(DOCUMENT));

    const playlists = await firstValueFrom(
        store.select(selectPlaylistsLoadingFlag).pipe(
            filter(Boolean),
            take(1),
            switchMap(() => store.select(selectAllPlaylistsMeta).pipe(take(1)))
        )
    );
    const checked = readChecked(storage);
    const updated = await backfillPlaylistEpgUrls(playlists, {
        readPlaylist: (id) =>
            firstValueFrom(playlistsService.getPlaylistById(id)),
        persist: (update, isCurrent) =>
            firstValueFrom(
                playlistsService.updatePlaylistMetaIfCurrent(update, isCurrent)
            ),
        // Persisted already: the store update also starts the fetch.
        publish: (update) =>
            store.dispatch(
                PlaylistActions.updatePlaylistMeta({
                    playlist: update,
                    persist: false,
                })
            ),
        checked,
    });
    writeChecked(storage, checked);
    // The owned and fetchable sets now include the backfilled guides.
    if (updated > 0) {
        await sources.synchronize(settings.getSettings().epgUrl);
    }
}

function localStorageOf(doc: Document): Storage | undefined {
    try {
        return doc.defaultView?.localStorage ?? undefined;
    } catch {
        return undefined;
    }
}

function readChecked(storage: Storage | undefined): Set<string> {
    try {
        const raw = JSON.parse(storage?.getItem(CHECKED_KEY) ?? '[]');
        return new Set(
            Array.isArray(raw)
                ? raw.filter((id): id is string => typeof id === 'string')
                : []
        );
    } catch {
        return new Set();
    }
}

function writeChecked(storage: Storage | undefined, ids: Set<string>): void {
    try {
        storage?.setItem(CHECKED_KEY, JSON.stringify([...ids]));
    } catch {
        // Without storage the next start reads those playlists again.
    }
}
