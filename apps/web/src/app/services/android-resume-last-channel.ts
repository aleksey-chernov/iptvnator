import { inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { combineLatest, filter, firstValueFrom, map } from 'rxjs';
import {
    selectPlaylistsLoadFailed,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { UnifiedRecentDataService } from '@iptvnator/portal/shared/data-access';
import { getLiveCollectionPlaylistNavigation } from '@iptvnator/portal/shared/util';

/**
 * The Android TV shell's "Start with the last channel watched": on a fresh
 * launch it dispatches this event once, when the page is ready. The newest
 * live item of the global recently-viewed list is then opened in its
 * playlist the same way "Open in playlist" does, and the player's auto-open
 * takes it from there.
 */
export const ANDROID_RESUME_LAST_CHANNEL_EVENT =
    'iptvnator:android-resume-last-channel';

/** Must be called in an injection context; the returned function is not. */
export function createLastChannelResume(): () => Promise<boolean> {
    const router = inject(Router);
    const store = inject(Store);
    const recent = inject(UnifiedRecentDataService);

    return async () => {
        if (!router.navigated || router.currentNavigation()) {
            await firstValueFrom(
                router.events.pipe(filter((e) => e instanceof NavigationEnd))
            );
        }
        const startUrl = router.url;

        const loaded = await firstValueFrom(
            combineLatest([
                store.select(selectPlaylistsLoadingFlag),
                store.select(selectPlaylistsLoadFailed),
            ]).pipe(
                filter(([ready, failed]) => !!ready || failed),
                map(([ready]) => !!ready)
            )
        );
        if (!loaded) return false;

        let target = null;
        for (const item of await recent.getRecentItems('all')) {
            target = getLiveCollectionPlaylistNavigation(item);
            if (target) break;
        }
        // The user moved on while the playlists loaded: theirs is the newer choice.
        if (!target || router.url !== startUrl || router.currentNavigation()) {
            return false;
        }

        return router.navigate(target.link, { state: target.state });
    };
}
