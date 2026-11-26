import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ParentalLockService } from '@iptvnator/services';
import { NEVER, Subject, of, type Observable } from 'rxjs';
import { AndroidTvPlayback } from './android-tv-playback';
import {
    NATIVE_PLAYER_PROGRAMME,
    NATIVE_PLAYER_PROGRAMME_WAIT_MS,
    type NativePlayerProgramme,
} from './native-player-programme';

@Component({ template: '' })
class RenderHost {}

const PROGRAMME: NativePlayerProgramme = {
    now: {
        title: 'Synthetic Now',
        startMs: Date.parse('2026-06-21T12:00:00.000Z'),
        stopMs: Date.parse('2026-06-21T13:00:00.000Z'),
    },
    next: {
        title: 'Synthetic Next',
        startMs: Date.parse('2026-06-21T13:00:00.000Z'),
    },
};

/** The built-in player's channel banner: now/next ride in the playNative payload. */
describe('AndroidTvPlayback programme', () => {
    let lookup: jest.Mock<Observable<NativePlayerProgramme | null>>;
    let postMessage: jest.Mock;

    function setup() {
        postMessage = jest.fn();
        TestBed.configureTestingModule({
            providers: [
                {
                    provide: ParentalLockService,
                    useValue: { enabled: signal(false) },
                },
                { provide: NATIVE_PLAYER_PROGRAMME, useValue: lookup },
            ],
        });
        Object.assign(window, {
            TvShell: { postMessage },
            iptvnatorAndroidPlaybackEnabled: true,
        });
        const fixture = TestBed.createComponent(RenderHost);
        const playback = TestBed.runInInjectionContext(
            () =>
                new AndroidTvPlayback(
                    () => 'synthetic-session',
                    signal(Symbol()),
                    signal(1),
                    jest.fn(),
                    jest.fn(),
                    jest.fn(),
                    jest.fn()
                )
        );
        const open = (live: boolean) => {
            playback.open(
                {
                    streamUrl: 'https://media.example.test/synthetic-live.m3u8',
                    title: 'Synthetic channel',
                },
                live,
                0,
                false,
                document.createElement('div')
            );
            fixture.detectChanges();
        };
        return { open };
    }

    const request = () =>
        JSON.parse(postMessage.mock.lastCall?.[0] as string)[2];
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    afterEach(() => {
        jest.useRealTimers();
        Reflect.deleteProperty(window, 'TvShell');
        Reflect.deleteProperty(window, 'iptvnatorAndroidPlaybackEnabled');
    });

    it('sends now/next of a live channel under its title', async () => {
        lookup = jest.fn(() => of(PROGRAMME));
        setup().open(true);
        await settle();
        expect(request()).toMatchObject({
            title: 'Synthetic channel',
            programme: PROGRAMME,
        });
        expect(lookup).toHaveBeenCalledTimes(1);
    });

    it('waits for a programme still being read', async () => {
        const answer = new Subject<NativePlayerProgramme | null>();
        lookup = jest.fn(() => answer);
        setup().open(true);
        await settle();
        expect(postMessage).not.toHaveBeenCalled();
        answer.next(PROGRAMME);
        await settle();
        expect(request().programme).toEqual(PROGRAMME);
    });

    it('opens without it after the wait', async () => {
        jest.useFakeTimers();
        lookup = jest.fn(() => NEVER);
        setup().open(true);
        await jest.advanceTimersByTimeAsync(
            NATIVE_PLAYER_PROGRAMME_WAIT_MS - 1
        );
        expect(postMessage).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(request()).not.toHaveProperty('programme');
        expect(request().title).toBe('Synthetic channel');
    });

    it('sends nothing for a channel without a guide', async () => {
        lookup = jest.fn(() => of(null));
        setup().open(true);
        await settle();
        expect(request()).not.toHaveProperty('programme');
    });

    it('never asks for anything but live TV, and opens at once', () => {
        lookup = jest.fn(() => of(PROGRAMME));
        setup().open(false);
        expect(request()).not.toHaveProperty('programme');
        expect(lookup).not.toHaveBeenCalled();
    });
});
