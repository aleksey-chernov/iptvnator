import {
    DestroyRef,
    DOCUMENT,
    inject,
    Injectable,
    signal,
    type Signal,
} from '@angular/core';

/** What the Android TV shell exposes on the page's window. */
export type TvShellWindow = Window & {
    TvShell?: { postMessage?: unknown };
    iptvnatorAndroidPlaybackEnabled?: boolean;
};

/** The shell dispatches it when the built-in player setting changes. */
export const ANDROID_PLAYBACK_AVAILABILITY_EVENT =
    'iptvnator:android-playback-availability';

/**
 * TV mode: the page runs in the Android TV shell (its `TvShell` bridge) and
 * the shell's built-in player is enabled, so OK on a channel plays it
 * fullscreen in the native player. This is the definition the built-in
 * player hand-off (`AndroidTvPlayback` in `@iptvnator/ui/playback`) uses.
 */
export function isTvMode(win: TvShellWindow | null | undefined): boolean {
    return (
        typeof win?.TvShell?.postMessage === 'function' &&
        win.iptvnatorAndroidPlaybackEnabled === true
    );
}

/**
 * Whether TV mode is on, as a signal: the shell turns its built-in player on
 * or off at runtime (Android settings), and says so with
 * {@link ANDROID_PLAYBACK_AVAILABILITY_EVENT}. Desktop Electron and the
 * browser PWA have no bridge and are never in TV mode.
 */
@Injectable({ providedIn: 'root' })
export class TvModeService {
    private readonly window = inject(DOCUMENT)
        .defaultView as TvShellWindow | null;
    private readonly state = signal(isTvMode(this.window));
    readonly active: Signal<boolean> = this.state.asReadonly();

    constructor() {
        const win = this.window;
        if (typeof win?.TvShell?.postMessage !== 'function') return;
        const update = () => this.state.set(isTvMode(win));
        win.addEventListener(ANDROID_PLAYBACK_AVAILABILITY_EVENT, update);
        inject(DestroyRef).onDestroy(() =>
            win.removeEventListener(ANDROID_PLAYBACK_AVAILABILITY_EVENT, update)
        );
    }
}
