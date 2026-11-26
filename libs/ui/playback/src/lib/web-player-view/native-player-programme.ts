import { InjectionToken, Injector, inject } from '@angular/core';
import {
    epgDisplayTimeMs,
    epgProviderClockMs,
    type EpgProgram,
    type ResolvedPortalPlayback,
} from '@iptvnator/shared/interfaces';
import { catchError, firstValueFrom, of, take, timeout } from 'rxjs';
import type { Observable } from 'rxjs';

/**
 * What is on the live channel the Android TV shell's built-in player opens,
 * for its channel banner. Times are the instants the app shows (the EPG
 * display offset applied), in milliseconds since the epoch.
 */
export interface NativePlayerProgramme {
    readonly now?: {
        readonly title: string;
        readonly startMs: number;
        readonly stopMs: number;
    };
    readonly next?: { readonly title: string; readonly startMs: number };
}

/**
 * Provided by a live view whose page already reads the open channel's
 * schedule: what is on the channel `playback` opens, or `null` without a
 * guide. It must not start work for a source that has no EPG on the web side.
 */
export type NativePlayerProgrammeLookup = (
    playback: ResolvedPortalPlayback
) => Observable<NativePlayerProgramme | null>;

export const NATIVE_PLAYER_PROGRAMME =
    new InjectionToken<NativePlayerProgrammeLookup>('NATIVE_PLAYER_PROGRAMME');

/** How long the built-in player waits for the programme before it opens without it. */
export const NATIVE_PLAYER_PROGRAMME_WAIT_MS = 150;

/** Provider data in a one-line banner: no control characters, bounded. */
const TITLE_LIMIT = 200;

export type NativePlayerProgrammeReader = (
    playback: ResolvedPortalPlayback,
    live: boolean
) => Promise<NativePlayerProgramme | undefined> | undefined;

/**
 * For `AndroidTvPlayback`: starts the view's lookup for a live stream, so it
 * runs while the player request is prepared, and settles within
 * {@link NATIVE_PLAYER_PROGRAMME_WAIT_MS}. `undefined` (nothing to wait for)
 * without a lookup or for anything but live TV. The lookup is resolved on
 * the first live hand-off, so runtimes without the built-in player never
 * create it. Call from an injection context.
 */
export function nativePlayerProgrammeReader(): NativePlayerProgrammeReader {
    const injector = inject(Injector);
    return (playback, live) => {
        if (!live) return undefined;
        const lookup = injector.get(NATIVE_PLAYER_PROGRAMME, null);
        if (!lookup) return undefined;
        let answer: Observable<NativePlayerProgramme | null>;
        try {
            answer = lookup(playback);
        } catch {
            return undefined;
        }
        return firstValueFrom(
            answer.pipe(
                take(1),
                timeout({
                    first: NATIVE_PLAYER_PROGRAMME_WAIT_MS,
                    with: () => of(null),
                }),
                catchError(() => of(null))
            ),
            { defaultValue: null }
        ).then((info) => (info?.now || info?.next ? info : undefined));
    };
}

function programmeTimeMs(value: string, timestamp?: number | null): number {
    if (Number.isFinite(timestamp) && Number(timestamp) > 0) {
        return Number(timestamp) * 1000;
    }
    return Date.parse(value);
}

function bannerTitle(title: string | null | undefined): string {
    const line = (title ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim();
    return Array.from(line).slice(0, TITLE_LIMIT).join('');
}

/**
 * The programme airing at `nowMs` (the earliest start on an overlap, as the
 * EPG backends pick it) and the first one starting after it, from a
 * channel's schedule in any order. Raw times are compared at the provider
 * clock and handed on in the display form (`epg-display-offset.util.ts`).
 */
export function nativePlayerProgramme(
    programs: readonly EpgProgram[],
    nowMs: number,
    offsetMinutes: number
): NativePlayerProgramme | null {
    const clock = epgProviderClockMs(nowMs, offsetMinutes);
    let now: { title: string; start: number; stop: number } | undefined;
    let next: { title: string; start: number } | undefined;
    for (const program of programs) {
        const title = bannerTitle(program.title);
        const start = programmeTimeMs(program.start, program.startTimestamp);
        const stop = programmeTimeMs(program.stop, program.stopTimestamp);
        if (!title || !Number.isFinite(start)) continue;
        if (start <= clock && clock < stop) {
            if (!now || start < now.start) now = { title, start, stop };
        } else if (start > clock && (!next || start < next.start)) {
            next = { title, start };
        }
    }
    if (!now && !next) return null;
    const shown = (ms: number) => epgDisplayTimeMs(ms, offsetMinutes);
    return {
        ...(now && {
            now: {
                title: now.title,
                startMs: shown(now.start),
                stopMs: shown(now.stop),
            },
        }),
        ...(next && {
            next: { title: next.title, startMs: shown(next.start) },
        }),
    };
}
