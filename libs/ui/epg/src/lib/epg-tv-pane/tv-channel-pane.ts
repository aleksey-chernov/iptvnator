import {
    computed,
    effect,
    inject,
    signal,
    untracked,
    type Signal,
} from '@angular/core';
import type { EpgProgram } from '@iptvnator/shared/interfaces';
import { TvChannelPaneFocus } from './tv-channel-pane-focus';

/** What the pane shows: one channel and its schedule. */
export interface TvChannelPaneView {
    /** The channel's identity in its host; a new key starts on today. */
    readonly key: string;
    readonly name: string;
    readonly logo: string;
    readonly programs: readonly EpgProgram[];
    readonly loading: boolean;
}

/** How a host's channels reach the pane. */
export interface TvChannelPaneSource<T> {
    /** Before any row had the focus: the active channel, else the first. */
    readonly fallback: () => T | null;
    /** The host's channel for a reported row object; rows are channels when absent. */
    readonly resolve?: (row: unknown) => T | null;
    readonly key: (channel: T) => string;
    readonly describe: (channel: T) => { name: string; logo: string };
    /** Its schedule through the host's EPG path; rejects count as empty. */
    readonly load: (channel: T) => Promise<readonly EpgProgram[]>;
    /** Changes when the stored programmes do: the reads are made again. */
    readonly revision?: () => number;
}

export interface TvChannelPane<T> {
    /** TV mode is on: the host renders the pane. */
    readonly active: Signal<boolean>;
    /** The channel the pane shows. */
    readonly channel: Signal<T | null>;
    readonly view: Signal<TvChannelPaneView | null>;
}

/** A schedule read stays fresh for a minute: Up/Down through rows reread none. */
export const TV_CHANNEL_PANE_CACHE_MS = 60_000;
const CACHE_SIZE = 64;

/**
 * The schedule pane's state for the focused channel row (see
 * `TvChannelPaneFocus`): the channel, then its programmes once read. Reads
 * only while TV mode is on. Must run in an injection context under a
 * component that provides `provideTvChannelPane()`.
 */
export function createTvChannelPane<T>(
    source: TvChannelPaneSource<T>
): TvChannelPane<T> {
    const focus = inject(TvChannelPaneFocus);
    const channel = computed<T | null>(() => {
        const row = focus.focusedRow();
        const resolved =
            row === null
                ? null
                : source.resolve
                  ? source.resolve(row)
                  : (row as T);
        return resolved ?? source.fallback();
    });
    const key = computed(() => {
        const current = channel();
        return current === null ? null : source.key(current);
    });
    const schedule = signal<{
        key: string;
        programs: readonly EpgProgram[];
    } | null>(null);
    const cache = new Map<
        string,
        { at: number; programs: readonly EpgProgram[] }
    >();

    let readRevision: number | undefined;
    effect((onCleanup) => {
        const current = key();
        const revision = source.revision?.() ?? 0;
        if (!focus.active() || current === null) return;
        if (revision !== readRevision) {
            readRevision = revision;
            cache.clear();
        }
        const cached = cache.get(current);
        if (cached && Date.now() - cached.at < TV_CHANNEL_PANE_CACHE_MS) {
            schedule.set({ key: current, programs: cached.programs });
            return;
        }
        let live = true;
        onCleanup(() => (live = false));
        const settle = (programs: readonly EpgProgram[]) => {
            cache.delete(current);
            cache.set(current, { at: Date.now(), programs });
            if (cache.size > CACHE_SIZE) {
                cache.delete(cache.keys().next().value as string);
            }
            if (live) schedule.set({ key: current, programs });
        };
        untracked(() => source.load(channel() as T)).then(settle, () =>
            settle([])
        );
    });

    const view = computed<TvChannelPaneView | null>(() => {
        const current = channel();
        if (current === null) return null;
        const currentKey = source.key(current);
        const loaded = schedule();
        const ready = loaded?.key === currentKey;
        return {
            key: currentKey,
            ...source.describe(current),
            programs: ready ? loaded.programs : [],
            loading: !ready,
        };
    });

    return { active: focus.active, channel, view };
}
