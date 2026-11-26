import { TestBed } from '@angular/core/testing';
import type {
    EpgProgram,
    ResolvedPortalPlayback,
} from '@iptvnator/shared/interfaces';
import { NEVER, of, throwError } from 'rxjs';
import {
    NATIVE_PLAYER_PROGRAMME,
    NATIVE_PLAYER_PROGRAMME_WAIT_MS,
    nativePlayerProgramme,
    nativePlayerProgrammeReader,
    type NativePlayerProgrammeLookup,
} from './native-player-programme';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-06-21T12:20:00.000Z');

function program(
    title: string,
    start: string,
    stop: string,
    extra: Partial<EpgProgram> = {}
): EpgProgram {
    return {
        channel: 'synthetic.news',
        title,
        start,
        stop,
        desc: null,
        category: null,
        ...extra,
    };
}

const schedule = [
    program(
        'Synthetic Late',
        '2026-06-21T14:00:00.000Z',
        '2026-06-21T15:00:00.000Z'
    ),
    program(
        'Synthetic Before',
        '2026-06-21T11:00:00.000Z',
        '2026-06-21T12:00:00.000Z'
    ),
    program(
        'Synthetic Next',
        '2026-06-21T13:00:00.000Z',
        '2026-06-21T14:00:00.000Z'
    ),
    program(
        'Synthetic Now',
        '2026-06-21T12:00:00.000Z',
        '2026-06-21T13:00:00.000Z'
    ),
];

describe('nativePlayerProgramme', () => {
    it('picks the programme on air and the first one after it, in any order', () => {
        expect(nativePlayerProgramme(schedule, NOW, 0)).toEqual({
            now: {
                title: 'Synthetic Now',
                startMs: Date.parse('2026-06-21T12:00:00.000Z'),
                stopMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
            next: {
                title: 'Synthetic Next',
                startMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
        });
    });

    it('decides at the provider clock and hands on the times the app shows', () => {
        // +60 min: 12:20 on screen is 11:20 in the provider's clock.
        expect(nativePlayerProgramme(schedule, NOW, 60)).toEqual({
            now: {
                title: 'Synthetic Before',
                startMs: Date.parse('2026-06-21T12:00:00.000Z'),
                stopMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
            next: {
                title: 'Synthetic Now',
                startMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
        });
    });

    it('prefers the stored timestamps and the earliest start on an overlap', () => {
        const start = Date.parse('2026-06-21T12:10:00.000Z') / 1000;
        const result = nativePlayerProgramme(
            [
                program('Synthetic Short', 'not a date', 'not a date', {
                    startTimestamp: start,
                    stopTimestamp: start + 3600,
                }),
                program(
                    'Synthetic Long',
                    '2026-06-21T12:05:00.000Z',
                    '2026-06-21T12:50:00.000Z'
                ),
            ],
            NOW,
            0
        );
        expect(result?.now?.title).toBe('Synthetic Long');
        expect(result?.next).toBeUndefined();
    });

    it('keeps titles to one bounded line and skips blank ones', () => {
        const result = nativePlayerProgramme(
            [
                program(
                    '  ',
                    '2026-06-21T12:00:00.000Z',
                    '2026-06-21T13:00:00.000Z'
                ),
                program(
                    `Synthetic\n\u0007Line\t${'x'.repeat(400)}`,
                    '2026-06-21T12:10:00.000Z',
                    '2026-06-21T13:00:00.000Z'
                ),
            ],
            NOW,
            0
        );
        expect(result?.now?.title.startsWith('Synthetic Line x')).toBe(true);
        expect(result?.now?.title).toHaveLength(200);
    });

    it('answers null when nothing airs or follows', () => {
        expect(nativePlayerProgramme([], NOW, 0)).toBeNull();
        expect(nativePlayerProgramme(schedule, NOW + 10 * HOUR, 0)).toBeNull();
    });
});

describe('nativePlayerProgrammeReader', () => {
    const playback: ResolvedPortalPlayback = {
        streamUrl: 'https://media.example.test/live/synthetic.ts',
        title: 'Synthetic News',
    };
    const info = { now: { title: 'Synthetic Now', startMs: 1, stopMs: 2 } };

    function reader(lookup?: NativePlayerProgrammeLookup) {
        TestBed.configureTestingModule({
            providers: lookup
                ? [{ provide: NATIVE_PLAYER_PROGRAMME, useValue: lookup }]
                : [],
        });
        return TestBed.runInInjectionContext(() =>
            nativePlayerProgrammeReader()
        );
    }

    afterEach(() => jest.useRealTimers());

    it('has nothing to wait for without a lookup or off live TV', () => {
        const lookup = jest.fn(() => of(info));
        expect(reader()(playback, true)).toBeUndefined();
        TestBed.resetTestingModule();
        expect(reader(lookup)(playback, false)).toBeUndefined();
        expect(lookup).not.toHaveBeenCalled();
    });

    it('answers with the lookup programme', async () => {
        const lookup = jest.fn(() => of(info));
        await expect(reader(lookup)(playback, true)).resolves.toEqual(info);
        expect(lookup).toHaveBeenCalledWith(playback);
    });

    it('gives up after the wait, and on a failed or empty answer', async () => {
        jest.useFakeTimers();
        const slow = reader(() => NEVER)(playback, true);
        jest.advanceTimersByTime(NATIVE_PLAYER_PROGRAMME_WAIT_MS);
        await expect(slow).resolves.toBeUndefined();
        jest.useRealTimers();
        TestBed.resetTestingModule();
        await expect(
            reader(() => throwError(() => new Error('synthetic')))(
                playback,
                true
            )
        ).resolves.toBeUndefined();
        TestBed.resetTestingModule();
        await expect(
            reader(() => of({}))(playback, true)
        ).resolves.toBeUndefined();
        TestBed.resetTestingModule();
        expect(
            reader(() => {
                throw new Error('synthetic');
            })(playback, true)
        ).toBeUndefined();
    });
});
