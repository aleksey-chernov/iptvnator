import {
    DOCUMENT,
    EnvironmentInjector,
    runInInjectionContext,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { EpgService } from '@iptvnator/epg/data-access';
import {
    selectAllPlaylistsMeta,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import {
    EpgSourceSettingsService,
    PlaylistsService,
    SettingsStore,
} from '@iptvnator/services';
import type { Playlist } from '@iptvnator/shared/interfaces';
import { of } from 'rxjs';
import {
    EMBEDDED_EPG_REFRESH_MS,
    EMBEDDED_EPG_RETAIN_DEBOUNCE_MS,
    EMBEDDED_EPG_VISIBLE_REFRESH_MS,
    startEmbeddedEpg,
} from './embedded-epg-startup';

const GUIDE = 'https://epg.example.com/synthetic-guide.xml.gz';
const GLOBAL = 'https://epg.example.com/synthetic-global.xml';
const OTHER = 'https://epg.example.com/synthetic-other.xml';
const PORTAL_GUIDE = 'https://epg.example.com/synthetic-portal.xml';

const m3u = (id: string, epgUrls: string[]) =>
    ({ _id: id, title: `Synthetic ${id}`, epgUrls }) as Playlist;

class FakeDocument {
    visibilityState: DocumentVisibilityState = 'visible';
    defaultView = null;
    private readonly listeners = new Set<() => void>();
    addEventListener(_type: string, listener: () => void) {
        this.listeners.add(listener);
    }
    removeEventListener(_type: string, listener: () => void) {
        this.listeners.delete(listener);
    }
    setVisible(visible: boolean) {
        this.visibilityState = visible ? 'visible' : 'hidden';
        for (const listener of this.listeners) listener();
    }
}

describe('startEmbeddedEpg', () => {
    let doc: FakeDocument;
    let store: MockStore;
    const fetchEpg = jest.fn();
    const synchronize = jest.fn().mockResolvedValue(undefined);
    const retainPlaylistSources = jest.fn();
    const updatePlaylistMetaIfCurrent = jest.fn();
    const stored = {
        _id: 'synthetic-m3u',
        title: 'Synthetic M3U',
        playlist: {
            header: { attrs: {}, raw: `#EXTM3U url-tvg="${GUIDE}"` },
            items: [],
        },
    } as unknown as Playlist;

    beforeEach(() => {
        jest.useFakeTimers();
        fetchEpg.mockReset();
        synchronize.mockClear();
        retainPlaylistSources.mockReset();
        updatePlaylistMetaIfCurrent.mockReset();
        updatePlaylistMetaIfCurrent.mockImplementation(
            (update: Partial<Playlist>) => of({ ...stored, ...update })
        );
        doc = new FakeDocument();
        TestBed.configureTestingModule({
            providers: [
                { provide: DOCUMENT, useValue: doc },
                provideMockStore({
                    selectors: [
                        { selector: selectPlaylistsLoadingFlag, value: false },
                        { selector: selectAllPlaylistsMeta, value: [] },
                    ],
                }),
                { provide: EpgService, useValue: { fetchEpg } },
                {
                    provide: EpgSourceSettingsService,
                    useValue: {
                        // A startup snapshot the refresh must not trust.
                        getFetchableSourceUrls: () => [GLOBAL, GUIDE],
                        retainPlaylistSources,
                        synchronize,
                    },
                },
                {
                    provide: PlaylistsService,
                    useValue: {
                        getPlaylistById: () => of(stored),
                        updatePlaylistMetaIfCurrent,
                    },
                },
                {
                    provide: SettingsStore,
                    useValue: { getSettings: () => ({ epgUrl: [GLOBAL] }) },
                },
            ],
        });
        store = TestBed.inject(MockStore);
        jest.spyOn(store, 'dispatch');
        runInInjectionContext(TestBed.inject(EnvironmentInjector), () =>
            startEmbeddedEpg()
        );
    });

    afterEach(() => {
        TestBed.resetTestingModule();
        jest.useRealTimers();
    });

    function setPlaylists(playlists: Playlist[], loaded?: boolean) {
        store.overrideSelector(selectAllPlaylistsMeta, playlists);
        if (loaded !== undefined)
            store.overrideSelector(selectPlaylistsLoadingFlag, loaded);
        store.refreshState();
    }

    it('refreshes every fetchable source without force when the page becomes visible', async () => {
        setPlaylists([m3u('synthetic-m3u', [GUIDE])]);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_VISIBLE_REFRESH_MS);
        doc.setVisible(false);
        expect(fetchEpg).not.toHaveBeenCalled();

        doc.setVisible(true);

        expect(fetchEpg).toHaveBeenCalledTimes(1);
        expect(fetchEpg).toHaveBeenCalledWith([GLOBAL, GUIDE]);
    });

    it('sends one import for visibility events inside the half-hour window', async () => {
        setPlaylists([m3u('synthetic-m3u', [GUIDE])]);
        // The startup import has just run.
        doc.setVisible(false);
        doc.setVisible(true);
        expect(fetchEpg).not.toHaveBeenCalled();

        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_VISIBLE_REFRESH_MS);
        doc.setVisible(false);
        doc.setVisible(true);
        await jest.advanceTimersByTimeAsync(10 * 60 * 1000);
        doc.setVisible(false);
        doc.setVisible(true);
        expect(fetchEpg).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(20 * 60 * 1000);
        doc.setVisible(false);
        doc.setVisible(true);
        expect(fetchEpg).toHaveBeenCalledTimes(2);
    });

    it('builds each refresh from the playlists and settings of that moment', async () => {
        setPlaylists([m3u('synthetic-m3u', [GUIDE])]);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_REFRESH_MS);
        expect(fetchEpg).toHaveBeenLastCalledWith([GLOBAL, GUIDE]);

        setPlaylists([
            m3u('synthetic-m3u', [GLOBAL]),
            m3u('synthetic-added', [OTHER]),
            {
                ...m3u('synthetic-portal', [PORTAL_GUIDE]),
                serverUrl: 'http://portal.synthetic.example',
            },
        ]);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_REFRESH_MS);

        expect(fetchEpg).toHaveBeenCalledTimes(2);
        expect(fetchEpg).toHaveBeenLastCalledWith([GLOBAL, OTHER]);
    });

    it('retains again after a source is removed, and never re-imports it', async () => {
        const before = [m3u('synthetic-m3u', [GUIDE, OTHER])];
        setPlaylists(before, true);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_RETAIN_DEBOUNCE_MS);
        // The first loaded inventory belongs to the startup reconcile.
        expect(retainPlaylistSources).not.toHaveBeenCalled();

        const after = [m3u('synthetic-m3u', [OTHER])];
        setPlaylists(after);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_RETAIN_DEBOUNCE_MS);
        expect(retainPlaylistSources).toHaveBeenCalledTimes(1);
        expect(retainPlaylistSources).toHaveBeenCalledWith([GLOBAL], after);

        // A change that keeps the owned set sends nothing.
        setPlaylists([{ ...after[0], title: 'Synthetic renamed' }]);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_RETAIN_DEBOUNCE_MS);
        expect(retainPlaylistSources).toHaveBeenCalledTimes(1);

        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_REFRESH_MS);
        expect(fetchEpg).toHaveBeenCalledTimes(1);
        expect(fetchEpg).toHaveBeenCalledWith([GLOBAL, OTHER]);
    });

    it('owns the sources of a playlist added later', async () => {
        setPlaylists([m3u('synthetic-m3u', [GUIDE])], true);
        await jest.advanceTimersByTimeAsync(0);

        const added = [
            m3u('synthetic-m3u', [GUIDE]),
            m3u('synthetic-added', [OTHER]),
        ];
        setPlaylists(added);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_RETAIN_DEBOUNCE_MS);

        expect(retainPlaylistSources).toHaveBeenCalledWith([GLOBAL], added);
    });

    it('refreshes every six hours while visible, and not while hidden', async () => {
        setPlaylists([m3u('synthetic-m3u', [GUIDE])]);
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_REFRESH_MS);
        expect(fetchEpg).toHaveBeenCalledTimes(1);

        doc.visibilityState = 'hidden';
        await jest.advanceTimersByTimeAsync(EMBEDDED_EPG_REFRESH_MS);
        expect(fetchEpg).toHaveBeenCalledTimes(1);
    });

    it('backfills stored playlists after the first inventory load and re-reconciles', async () => {
        expect(updatePlaylistMetaIfCurrent).not.toHaveBeenCalled();

        store.overrideSelector(selectAllPlaylistsMeta, [
            { _id: 'synthetic-m3u', title: 'Synthetic M3U' } as Playlist,
        ]);
        store.overrideSelector(selectPlaylistsLoadingFlag, true);
        store.refreshState();
        await jest.advanceTimersByTimeAsync(0);

        expect(updatePlaylistMetaIfCurrent).toHaveBeenCalledWith(
            {
                _id: 'synthetic-m3u',
                epgUrls: [GUIDE],
                detectedEpgUrls: [GUIDE],
            },
            expect.any(Function)
        );
        expect(store.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                persist: false,
                playlist: {
                    _id: 'synthetic-m3u',
                    epgUrls: [GUIDE],
                    detectedEpgUrls: [GUIDE],
                },
            })
        );
        expect(synchronize).toHaveBeenCalledWith([GLOBAL]);
    });
});
