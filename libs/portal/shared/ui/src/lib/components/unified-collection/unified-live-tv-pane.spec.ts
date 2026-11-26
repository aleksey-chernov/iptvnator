import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EpgService } from '@iptvnator/epg/data-access';
import { StreamResolverService } from '@iptvnator/portal/shared/data-access';
import type { UnifiedCollectionItem } from '@iptvnator/portal/shared/util';
import { SettingsStore, TvModeService } from '@iptvnator/services';
import {
    provideTvChannelPane,
    TV_CHANNEL_PANE_FOLLOW_MS,
    TvChannelPaneFocus,
} from '@iptvnator/ui/epg';
import { createUnifiedLiveTvPane } from './unified-live-tv-pane';

function item(
    uid: string,
    sourceType: UnifiedCollectionItem['sourceType']
): UnifiedCollectionItem {
    return {
        uid,
        name: `Synthetic ${uid}`,
        contentType: 'live',
        sourceType,
        playlistId: 'synthetic-playlist',
        playlistName: 'Synthetic playlist',
        logo: 'http://localhost/logo.png',
    };
}

describe('createUnifiedLiveTvPane', () => {
    const m3u = item('m3u-news', 'm3u');
    const xtream = item('xtream-sport', 'xtream');
    const items = signal([m3u, xtream]);
    const activeItem = signal<UnifiedCollectionItem | null>(null);
    let resolver: {
        loadM3uProgramsForItem: jest.Mock;
        loadEpgItems: jest.Mock;
    };
    let play: jest.Mock;

    async function settle(): Promise<void> {
        jest.advanceTimersByTime(TV_CHANNEL_PANE_FOLLOW_MS);
        TestBed.tick();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
    }

    function setup() {
        TestBed.configureTestingModule({
            providers: [
                provideTvChannelPane(),
                { provide: TvModeService, useValue: { active: signal(true) } },
                { provide: StreamResolverService, useValue: resolver },
                {
                    provide: EpgService,
                    useValue: { scheduleRevision: signal(0) },
                },
                {
                    provide: SettingsStore,
                    useValue: { stripCountryPrefix: signal(false) },
                },
            ],
        });
        return TestBed.runInInjectionContext(() =>
            createUnifiedLiveTvPane({ items, activeItem, play })
        );
    }

    beforeEach(() => {
        jest.useFakeTimers();
        activeItem.set(null);
        play = jest.fn();
        resolver = {
            loadM3uProgramsForItem: jest.fn(async () => [
                {
                    start: '2026-06-21T12:00:00.000Z',
                    stop: '2026-06-21T13:00:00.000Z',
                    channel: 'synthetic.news',
                    title: 'Synthetic Newsroom',
                    desc: null,
                    category: null,
                },
            ]),
            loadEpgItems: jest.fn(async () => [
                {
                    id: '1',
                    epg_id: '1',
                    title: 'Synthetic Match',
                    lang: 'en',
                    start: '2026-06-21 12:00:00',
                    end: '2026-06-21 13:00:00',
                    description: 'Synthetic description',
                    channel_id: 'synthetic.sport',
                    start_timestamp: '1782043200',
                    stop_timestamp: '1782046800',
                    stop: '2026-06-21 13:00:00',
                },
            ]),
        };
    });

    afterEach(() => {
        jest.useRealTimers();
        TestBed.resetTestingModule();
    });

    it('reads an M3U row from XMLTV and a portal row from its guide', async () => {
        const pane = setup();
        await settle();
        expect(pane.view()).toMatchObject({
            key: 'm3u-news',
            programs: [
                expect.objectContaining({ title: 'Synthetic Newsroom' }),
            ],
        });

        // The list's rows are its own channel objects, sharing the item's uid.
        TestBed.inject(TvChannelPaneFocus).focused({ uid: 'xtream-sport' });
        await settle();

        expect(resolver.loadEpgItems).toHaveBeenCalledWith(xtream);
        expect(pane.view()).toMatchObject({
            key: 'xtream-sport',
            programs: [
                expect.objectContaining({
                    title: 'Synthetic Match',
                    desc: 'Synthetic description',
                }),
            ],
        });
    });

    it('plays the pane channel, the active one before any focus', () => {
        activeItem.set(xtream);
        const pane = setup();

        pane.play();

        expect(play).toHaveBeenCalledWith(xtream);
    });
});
