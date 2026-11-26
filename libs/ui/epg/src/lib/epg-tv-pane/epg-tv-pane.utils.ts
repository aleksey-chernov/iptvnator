import type { EpgProgram } from '@iptvnator/shared/interfaces';
import {
    buildEpgListRows,
    type EpgListRow,
} from '../epg-list-view/epg-list-view.utils';
import { shiftEpgDateKey } from '../epg-date';

/** The pane's schedule for one day: what is on now, and the list below it. */
export interface EpgTvPaneSchedule {
    /** The programme airing now (today's), or null in a gap. */
    readonly now: EpgListRow | null;
    /**
     * Today: the programmes after the one on now, for at least the next
     * TODAY_AHEAD_MS (past midnight: late in the evening the rest of the
     * calendar day is empty). Another day: all of it.
     */
    readonly rows: readonly EpgListRow[];
}

/** How far the Today list reaches at least, midnight or not. */
export const TODAY_AHEAD_MS = 12 * 60 * 60_000;

const TV_ROW_OPTIONS = {
    // The pane plays the channel live: no catch-up, no archive highlight.
    archivePlaybackAvailable: false,
    archiveDays: 0,
    activeProgram: null,
} as const;

/**
 * Splits a channel's programmes into the pane's ON NOW card and its list
 * for `dayKey`, in display time (raw times shifted by `offsetMinutes`).
 */
export function buildEpgTvPaneSchedule(
    programs: readonly EpgProgram[],
    dayKey: string,
    todayKey: string,
    nowMs: number,
    offsetMinutes: number
): EpgTvPaneSchedule {
    const options = { ...TV_ROW_OPTIONS, offsetMinutes };
    const today = buildEpgListRows(programs, todayKey, nowMs, options);
    const now = today.find((row) => row.when === 'now') ?? null;
    if (dayKey !== todayKey) {
        return { now, rows: buildEpgListRows(programs, dayKey, nowMs, options) };
    }
    const rows = today.filter((row) => row.when === 'future');
    const seen = new Set(rows.map((row) => row.startMs));
    const horizonMs = nowMs + TODAY_AHEAD_MS;
    for (const row of buildEpgListRows(
        programs,
        shiftEpgDateKey(todayKey, 'next'),
        nowMs,
        options
    )) {
        // A programme across midnight is in both days' rows.
        if (row.when !== 'future' || row.startMs >= horizonMs) continue;
        if (seen.has(row.startMs)) continue;
        seen.add(row.startMs);
        rows.push(row);
    }
    return { now, rows };
}

/** Whole minutes left of the programme on now; null without one. */
export function epgTvPaneMinutesLeft(
    now: EpgListRow | null,
    nowMs: number
): number | null {
    return now ? Math.max(0, Math.round((now.stopMs - nowMs) / 60_000)) : null;
}
