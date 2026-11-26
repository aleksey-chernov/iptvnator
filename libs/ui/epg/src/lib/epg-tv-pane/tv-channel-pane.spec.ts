import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TvModeService } from '@iptvnator/services';
import type { EpgProgram } from '@iptvnator/shared/interfaces';
import {
    createTvChannelPane,
    TV_CHANNEL_PANE_CACHE_MS,
    type TvChannelPane,
} from './tv-channel-pane';
import {
    TV_CHANNEL_PANE_FOLLOW_MS,
    TvChannelPaneFocus,
} from './tv-channel-pane-focus';

interface Row {
    readonly id: string;
    readonly name: string;
}

const news: Row = { id: 'news', name: 'Synthetic News' };
const sport: Row = { id: 'sport', name: 'Synthetic Sport' };
const movies: Row = { id: 'movies', name: 'Synthetic Movies' };

function programme(title: string): EpgProgram {
    return {
        start: '2026-06-21T12:00:00.000Z',
        stop: '2026-06-21T13:00:00.000Z',
        channel: 'synthetic',
        title,
        desc: null,
        category: null,
    };
}

describe('TV channel pane', () => {
    const tvMode = signal(true);
    const active = signal<Row | null>(news);
    const revision = signal(0);
    let load: jest.Mock<Promise<readonly EpgProgram[]>, [Row]>;
    let focus: TvChannelPaneFocus;
    let pane: TvChannelPane<Row>;

    /** Lets the debounce run out, the effect read, and the read settle. */
    async function settle(ms = TV_CHANNEL_PANE_FOLLOW_MS): Promise<void> {
        jest.advanceTimersByTime(ms);
        TestBed.tick();
        await Promise.resolve();
        await Promise.resolve();
    }

    beforeEach(() => {
        jest.useFakeTimers({ now: 1_000_000 });
        tvMode.set(true);
        active.set(news);
        revision.set(0);
        load = jest.fn(async (row: Row) => [programme(`${row.name} now`)]);
        TestBed.configureTestingModule({
            providers: [
                TvChannelPaneFocus,
                { provide: TvModeService, useValue: { active: tvMode } },
            ],
        });
        focus = TestBed.inject(TvChannelPaneFocus);
        pane = TestBed.runInInjectionContext(() =>
            createTvChannelPane<Row>({
                fallback: () => active(),
                key: (row) => row.id,
                describe: (row) => ({ name: row.name, logo: '' }),
                load,
                revision,
            })
        );
    });

    afterEach(() => {
        jest.useRealTimers();
        TestBed.resetTestingModule();
    });

    it('shows the active channel before any row had the focus', async () => {
        expect(pane.view()).toMatchObject({ key: 'news', loading: true });

        await settle(0);

        expect(load).toHaveBeenCalledWith(news);
        expect(pane.view()).toMatchObject({
            key: 'news',
            name: 'Synthetic News',
            loading: false,
            programs: [
                expect.objectContaining({ title: 'Synthetic News now' }),
            ],
        });
    });

    it('follows a focused row once the focus has stayed on it', async () => {
        await settle(0);
        focus.focused(sport);
        jest.advanceTimersByTime(TV_CHANNEL_PANE_FOLLOW_MS - 1);
        expect(pane.channel()).toBe(news);

        await settle(1);

        expect(pane.channel()).toBe(sport);
        expect(pane.view()).toMatchObject({ key: 'sport', loading: false });
    });

    it('reads one schedule for rows passed quickly, the one the focus stops on', async () => {
        await settle(0);
        load.mockClear();

        focus.focused(sport);
        jest.advanceTimersByTime(TV_CHANNEL_PANE_FOLLOW_MS / 2);
        focus.focused(movies);
        await settle();

        expect(pane.channel()).toBe(movies);
        expect(load.mock.calls).toEqual([[movies]]);
    });

    it('reuses a fresh read and reads again once it is stale', async () => {
        await settle(0);
        focus.focused(sport);
        await settle();
        focus.focused(news);
        await settle();
        expect(load.mock.calls.map(([row]) => row.id)).toEqual([
            'news',
            'sport',
        ]);

        jest.advanceTimersByTime(TV_CHANNEL_PANE_CACHE_MS);
        focus.focused(sport);
        await settle();

        expect(load.mock.calls.map(([row]) => row.id)).toEqual([
            'news',
            'sport',
            'sport',
        ]);
    });

    it('reads the shown channel again when the stored programmes change', async () => {
        load.mockResolvedValueOnce([]);
        await settle(0);
        expect(pane.view()).toMatchObject({ programs: [] });

        // An import completes: the empty read is not kept for a minute.
        revision.set(1);
        await settle(0);

        expect(load).toHaveBeenCalledTimes(2);
        expect(pane.view()?.programs).toHaveLength(1);
    });

    it('shows an empty schedule when the read fails', async () => {
        load.mockRejectedValueOnce(new Error('synthetic'));

        await settle(0);

        expect(pane.view()).toMatchObject({ loading: false, programs: [] });
    });

    it('neither follows the focus nor reads outside TV mode', async () => {
        tvMode.set(false);

        focus.focused(sport);
        await settle();

        expect(pane.active()).toBe(false);
        expect(pane.channel()).toBe(news);
        expect(load).not.toHaveBeenCalled();
    });
});
