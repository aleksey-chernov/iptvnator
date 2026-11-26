import { TestBed } from '@angular/core/testing';
import {
    ANDROID_PLAYBACK_AVAILABILITY_EVENT,
    isTvMode,
    TvModeService,
    type TvShellWindow,
} from './tv-mode.service';

describe('TvModeService', () => {
    const win = window as TvShellWindow;

    afterEach(() => {
        delete win.TvShell;
        delete win.iptvnatorAndroidPlaybackEnabled;
        TestBed.resetTestingModule();
    });

    it('is off without the TV shell bridge (desktop and the browser PWA)', () => {
        win.iptvnatorAndroidPlaybackEnabled = true;

        expect(TestBed.inject(TvModeService).active()).toBe(false);
    });

    it('is off in the shell while its built-in player is disabled', () => {
        win.TvShell = { postMessage: jest.fn() };
        win.iptvnatorAndroidPlaybackEnabled = false;

        expect(TestBed.inject(TvModeService).active()).toBe(false);
    });

    it('is on in the shell with the built-in player enabled', () => {
        win.TvShell = { postMessage: jest.fn() };
        win.iptvnatorAndroidPlaybackEnabled = true;

        expect(TestBed.inject(TvModeService).active()).toBe(true);
    });

    it('follows the shell when the built-in player is switched at runtime', () => {
        win.TvShell = { postMessage: jest.fn() };
        win.iptvnatorAndroidPlaybackEnabled = true;
        const service = TestBed.inject(TvModeService);

        win.iptvnatorAndroidPlaybackEnabled = false;
        window.dispatchEvent(new Event(ANDROID_PLAYBACK_AVAILABILITY_EVENT));
        expect(service.active()).toBe(false);

        win.iptvnatorAndroidPlaybackEnabled = true;
        window.dispatchEvent(new Event(ANDROID_PLAYBACK_AVAILABILITY_EVENT));
        expect(service.active()).toBe(true);
    });

    it('needs a callable bridge', () => {
        expect(
            isTvMode({
                TvShell: { postMessage: 'not a function' },
                iptvnatorAndroidPlaybackEnabled: true,
            } as unknown as TvShellWindow)
        ).toBe(false);
        expect(isTvMode(null)).toBe(false);
    });
});
