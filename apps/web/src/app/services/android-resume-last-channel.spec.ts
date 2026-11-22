import { ApplicationInitStatus, DOCUMENT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Subject } from 'rxjs';
import {
    selectPlaylistsLoadFailed,
    selectPlaylistsLoadingFlag,
} from '@iptvnator/m3u-state';
import { UnifiedRecentDataService } from '@iptvnator/portal/shared/data-access';
import type { UnifiedCollectionItem } from '@iptvnator/portal/shared/util';
import {
    ANDROID_RESUME_LAST_CHANNEL_EVENT,
    createLastChannelResume,
} from './android-resume-last-channel';
import { provideAndroidResumeLastChannel } from './android-resume-last-channel.providers';

const movie: UnifiedCollectionItem = {
    uid: 'xtream::synthetic-portal::movie::7',
    name: 'Synthetic Movie',
    contentType: 'movie',
    sourceType: 'xtream',
    playlistId: 'synthetic-portal',
    playlistName: 'Synthetic Portal',
    xtreamId: 7,
};
const channel: UnifiedCollectionItem = {
    uid: 'm3u::synthetic-playlist::http://stream.example.test/one',
    name: 'Synthetic One',
    contentType: 'live',
    sourceType: 'm3u',
    playlistId: 'synthetic-playlist',
    playlistName: 'Synthetic Playlist',
    streamUrl: 'http://stream.example.test/one',
};
const olderChannel: UnifiedCollectionItem = {
    ...channel,
    uid: 'm3u::synthetic-playlist::http://stream.example.test/two',
    name: 'Synthetic Two',
    streamUrl: 'http://stream.example.test/two',
};

function configure(
    items: UnifiedCollectionItem[],
    loaded = true,
    providers: unknown[] = []
) {
    const events = new Subject<unknown>();
    const router = {
        navigated: true,
        url: '/workspace/dashboard',
        events,
        currentNavigation: jest.fn(() => null),
        navigate: jest.fn(async () => true),
    };
    const recent = { getRecentItems: jest.fn(async () => items) };
    TestBed.configureTestingModule({
        providers: [
            provideMockStore({
                selectors: [
                    { selector: selectPlaylistsLoadingFlag, value: loaded },
                    { selector: selectPlaylistsLoadFailed, value: false },
                ],
            }),
            { provide: Router, useValue: router },
            { provide: UnifiedRecentDataService, useValue: recent },
            ...(providers as []),
        ],
    });
    return { router, recent, events };
}

function setup(items: UnifiedCollectionItem[], loaded = true) {
    const configured = configure(items, loaded);
    const resume = TestBed.runInInjectionContext(() =>
        createLastChannelResume()
    );
    return { ...configured, resume, store: TestBed.inject(MockStore) };
}

describe('createLastChannelResume', () => {
    afterEach(() => TestBed.resetTestingModule());

    it('opens the newest live channel in its playlist', async () => {
        const { resume, router, recent } = setup([
            movie,
            channel,
            olderChannel,
        ]);

        await expect(resume()).resolves.toBe(true);

        expect(recent.getRecentItems).toHaveBeenCalledWith('all');
        expect(router.navigate).toHaveBeenCalledTimes(1);
        expect(router.navigate).toHaveBeenCalledWith(
            ['/workspace', 'playlists', 'synthetic-playlist', 'all'],
            { state: { openM3uChannelUrl: 'http://stream.example.test/one' } }
        );
    });

    it('keeps the start view when nothing live was watched', async () => {
        const { resume, router } = setup([movie]);

        await expect(resume()).resolves.toBe(false);
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('waits for the playlists before reading the recent list', async () => {
        const { resume, router, recent, store } = setup([channel], false);

        const result = resume();
        await Promise.resolve();
        expect(recent.getRecentItems).not.toHaveBeenCalled();

        store.overrideSelector(selectPlaylistsLoadingFlag, true);
        store.refreshState();

        await expect(result).resolves.toBe(true);
        expect(router.navigate).toHaveBeenCalledTimes(1);
    });

    it('gives up when the playlists fail to load', async () => {
        const { resume, router, recent, store } = setup([channel], false);

        const result = resume();
        store.overrideSelector(selectPlaylistsLoadFailed, true);
        store.refreshState();

        await expect(result).resolves.toBe(false);
        expect(recent.getRecentItems).not.toHaveBeenCalled();
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('leaves the user where they went while the list loaded', async () => {
        const { resume, router, recent } = setup([channel]);
        recent.getRecentItems.mockImplementation(async () => {
            router.url = '/workspace/sources';
            return [channel];
        });

        await expect(resume()).resolves.toBe(false);
        expect(router.navigate).not.toHaveBeenCalled();
    });

    it('takes the start view only after the initial navigation ends', async () => {
        const { resume, router, events } = setup([channel]);
        router.navigated = false;
        router.url = '/';

        const result = resume();
        await Promise.resolve();
        expect(router.navigate).not.toHaveBeenCalled();

        router.url = '/workspace/dashboard';
        events.next(new NavigationEnd(1, '/', '/workspace/dashboard'));

        await expect(result).resolves.toBe(true);
    });
});

describe('provideAndroidResumeLastChannel', () => {
    afterEach(() => TestBed.resetTestingModule());

    async function start(window: EventTarget & Record<string, unknown>) {
        const { router } = configure([channel], true, [
            { provide: DOCUMENT, useValue: { defaultView: window } },
            provideAndroidResumeLastChannel(),
        ]);
        await TestBed.inject(ApplicationInitStatus).donePromise;
        return router;
    }

    async function settle() {
        for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r));
    }

    it('resumes once when the Android shell asks', async () => {
        const window = Object.assign(new EventTarget(), {
            TvShell: { postMessage: jest.fn() },
        });
        const router = await start(window);

        window.dispatchEvent(new Event(ANDROID_RESUME_LAST_CHANNEL_EVENT));
        window.dispatchEvent(new Event(ANDROID_RESUME_LAST_CHANNEL_EVENT));
        await settle();

        expect(router.navigate).toHaveBeenCalledTimes(1);
    });

    it('does nothing outside the Android shell', async () => {
        const window = new EventTarget() as EventTarget &
            Record<string, unknown>;
        const router = await start(window);

        window.dispatchEvent(new Event(ANDROID_RESUME_LAST_CHANNEL_EVENT));
        await settle();

        expect(router.navigate).not.toHaveBeenCalled();
    });
});
