import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { EpgService } from '@iptvnator/epg/data-access';
import { selectActive, selectChannels } from '@iptvnator/m3u-state';
import { SettingsStore, TvModeService } from '@iptvnator/services';
import type { Channel } from '@iptvnator/shared/interfaces';
import {
    provideTvChannelPane,
    TV_CHANNEL_PANE_FOLLOW_MS,
    TvChannelPaneFocus,
} from '@iptvnator/ui/epg';
import { createM3uChannelPlaybackRequest } from './m3u-channel-playback-actions';
import { createM3uTvChannelPane } from './m3u-tv-channel-pane';

function channel(id: string, tvgId = ''): Channel {
    return {
        id,
        name: `Synthetic ${id}`,
        url: `http://localhost/${id}.m3u8`,
        tvg: { id: tvgId, name: '', logo: '', url: '', rec: '' },
    } as Channel;
}

describe('createM3uTvChannelPane', () => {
    const news = channel('news', 'synthetic.news');
    const sport = channel('sport', 'synthetic.sport');
    const active = signal<Channel | undefined>(undefined);
    const channels = signal<Channel[]>([news, sport]);
    let dispatch: jest.Mock;
    let readChannelSchedule: jest.Mock;

    function setup() {
        TestBed.configureTestingModule({
            providers: [
                provideTvChannelPane(),
                { provide: TvModeService, useValue: { active: signal(true) } },
                {
                    provide: Store,
                    useValue: {
                        dispatch,
                        selectSignal: (selector: unknown) =>
                            selector === selectActive
                                ? active
                                : selector === selectChannels
                                  ? channels
                                  : signal(undefined),
                    },
                },
                {
                    provide: EpgService,
                    useValue: {
                        readChannelSchedule,
                        scheduleRevision: signal(0),
                    },
                },
                {
                    provide: SettingsStore,
                    useValue: { stripCountryPrefix: signal(false) },
                },
            ],
        });
        return TestBed.runInInjectionContext(() => createM3uTvChannelPane());
    }

    beforeEach(() => {
        jest.useFakeTimers();
        active.set(undefined);
        dispatch = jest.fn();
        readChannelSchedule = jest.fn(async () => []);
    });

    afterEach(() => {
        jest.useRealTimers();
        TestBed.resetTestingModule();
    });

    it('shows the playing channel before a row has the focus, else the first', () => {
        const pane = setup();
        expect(pane.channel()).toBe(news);

        active.set(sport);
        expect(pane.channel()).toBe(sport);
    });

    it('reads the focused channel by its EPG key', async () => {
        const pane = setup();
        TestBed.inject(TvChannelPaneFocus).focused(sport);
        jest.advanceTimersByTime(TV_CHANNEL_PANE_FOLLOW_MS);
        TestBed.tick();

        expect(pane.view()).toMatchObject({ name: 'Synthetic sport' });
        expect(readChannelSchedule).toHaveBeenCalledWith('synthetic.sport', 0);
    });

    it('plays the pane channel as OK on its row does', () => {
        const pane = setup();
        const replay = jest.fn();
        window.addEventListener('iptvnator:replay-active-channel', replay);
        try {
            pane.play();
            expect(dispatch).toHaveBeenCalledWith(
                createM3uChannelPlaybackRequest(news)
            );
            expect(replay).not.toHaveBeenCalled();

            // The playing channel again: the built-in player reopens it.
            active.set(news);
            pane.play();
            expect(replay).toHaveBeenCalledTimes(1);
        } finally {
            window.removeEventListener(
                'iptvnator:replay-active-channel',
                replay
            );
        }
    });
});
