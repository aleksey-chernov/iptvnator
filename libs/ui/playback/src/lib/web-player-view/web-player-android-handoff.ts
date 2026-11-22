import { effect, Signal, untracked } from '@angular/core';
import type { ResolvedPortalPlayback } from '@iptvnator/shared/interfaces';
import type { AndroidTvPlayback } from './android-tv-playback';

/** The player view's state the Android TV shell hand-off reads. */
export interface WebPlayerAndroidHandoffHost {
    readonly androidPlayback: AndroidTvPlayback;
    readonly resolvedPlayback: Signal<ResolvedPortalPlayback>;
    readonly resolvedIsLive: Signal<boolean>;
    readonly effectiveStartTime: Signal<number>;
    readonly showCaptions: Signal<boolean>;
    readonly fullscreenSurface: HTMLElement;
}

/**
 * Android TV shell: opens each newly selected stream in the built-in (Media3)
 * player straight away when it is enabled, instead of waiting for the web
 * engine to fail first. Once per stream URL, so "Return to web player" stays
 * in the web player. Call from an injection context.
 */
export function setupAndroidHandoff(host: WebPlayerAndroidHandoffHost): void {
    const open = (playback: ResolvedPortalPlayback) =>
        host.androidPlayback.open(
            playback,
            host.resolvedIsLive(),
            host.effectiveStartTime(),
            host.showCaptions(),
            host.fullscreenSurface
        );

    let openedUrl: string | null = null;
    effect(() => {
        const playback = host.resolvedPlayback();
        if (!host.androidPlayback.canOpen(playback)) return;
        if (openedUrl === playback.streamUrl) return;
        openedUrl = playback.streamUrl;
        untracked(() => open(playback));
    });
}
