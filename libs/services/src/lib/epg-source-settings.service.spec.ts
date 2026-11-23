import { EpgPreferencesService } from './epg-preferences.service';
import { Injector } from '@angular/core';
import { firstValueFrom, Observable, of, Subject, throwError } from 'rxjs';
import { EpgSourceSettingsService } from './epg-source-settings.service';
import { PlaylistsService } from './playlists.service';
import { EPG_RUNTIME_BACKEND } from './epg-runtime-backend.token';

/** `Injector.create` has no root scope; this keeps the default resolver. */
const defaultEpgBackend = {
    provide: EPG_RUNTIME_BACKEND,
    useValue: () => window.electron,
};

describe('EPG source settings synchronization', () => {
    const original = window.electron;
    afterEach(() => {
        window.electron = original;
    });

    it('waits for playlist migration, normalizes URLs and invalidates pending lookups after success', async () => {
        const playlists = new Subject<never[]>();
        const reconcileEpgSources = jest
            .fn()
            .mockResolvedValue({ success: true });
        window.electron = {
            reconcileEpgSources,
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: { getAllPlaylists: () => playlists },
                },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        const pending = new Subject<string>();
        const observer = jest.fn();
        const lookup = pending.pipe(service.guard());
        lookup.subscribe(observer);
        const synchronization = service.synchronize([' a ', '', 'a']);
        expect(reconcileEpgSources).not.toHaveBeenCalled();
        pending.next('response during playlist migration');
        expect(observer).not.toHaveBeenCalled();
        playlists.next([]);
        await synchronization;
        pending.next('old programme');
        // Subscribing to a pre-deletion request later also cannot revive it.
        lookup.subscribe(observer);
        pending.next('late programme');
        expect(observer).not.toHaveBeenCalled();
        expect(service.revision()).toBe(2);
        expect(reconcileEpgSources).toHaveBeenCalledWith(['a']);
        expect(await firstValueFrom(of('new').pipe(service.guard()))).toBe(
            'new'
        );
    });

    it('resumes only fetch-eligible sources without discarding ownership of historical local paths', async () => {
        const declaredLocal = '/tmp/playlist-declared-guide.xml';
        const manualLocal = '/tmp/user-selected-guide.xml';
        const globalLocal = '/tmp/settings-guide.xml';
        const remote = 'https://example.com/guide.xml';
        window.electron = {
            reconcileEpgSources: jest.fn().mockResolvedValue({ success: true }),
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: {
                        getAllPlaylists: () =>
                            of([
                                {
                                    epgUrls: [
                                        declaredLocal,
                                        manualLocal,
                                        remote,
                                    ],
                                    manualEpgUrls: [manualLocal],
                                },
                            ]),
                    },
                },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        await service.synchronize([globalLocal]);

        expect(service.getFetchableSourceUrls()).toEqual([
            globalLocal,
            manualLocal,
            remote,
        ]);
        expect(service.retainCurrentSources([declaredLocal], 0)).toEqual([
            declaredLocal,
        ]);
    });

    it('restores a reused native worker during bootstrap without a separate enable command', async () => {
        let nativeEnabled = false;
        const setEpgEnabled = jest.fn().mockResolvedValue(undefined);
        const reconcileEpgSources = jest.fn(
            async (_urls: string[], enabled?: boolean) => {
                if (enabled !== undefined) nativeEnabled = enabled;
                return { success: true };
            }
        );
        window.electron = {
            reconcileEpgSources,
            setEpgEnabled,
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: { getAllPlaylists: () => of([]) },
                },
            ],
        });
        const preferences = injector.get(EpgPreferencesService);
        preferences.beginLoad();
        await injector.get(EpgSourceSettingsService).synchronize([], true);
        await preferences.apply(true);
        expect(nativeEnabled).toBe(true);
        expect(reconcileEpgSources).toHaveBeenCalledWith([], true);
        expect(setEpgEnabled).not.toHaveBeenCalled();
    });

    it('invalidates possibly partially deleted data and reports reconciliation failure', async () => {
        window.electron = {
            reconcileEpgSources: jest.fn().mockRejectedValue(new Error('disk')),
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: { getAllPlaylists: () => of([]) },
                },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        await expect(service.synchronize(['current'])).rejects.toThrow(
            'Failed to reconcile EPG sources'
        );
        expect(service.revision()).toBe(2);
        expect(service.retainCurrentSources(['current', 'removed'], 0)).toEqual(
            ['current']
        );
    });

    it('serializes overlapping saves and waits for the latest committed source set', async () => {
        let finishFirst!: (result: { success: boolean }) => void;
        const reconcileEpgSources = jest
            .fn()
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finishFirst = resolve;
                    })
            )
            .mockResolvedValue({ success: true });
        window.electron = {
            reconcileEpgSources,
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: { getAllPlaylists: () => of([]) },
                },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        const first = service.synchronize(['a']);
        const second = service.synchronize(['b']);
        const waiter = service.waitForReconciliation();
        await Promise.resolve();
        expect(reconcileEpgSources).toHaveBeenCalledTimes(1);
        finishFirst({ success: true });
        await Promise.all([first, second, waiter]);
        expect(reconcileEpgSources.mock.calls.map(([urls]) => urls)).toEqual([
            ['a'],
            ['b'],
        ]);
        expect(service.retainCurrentSources(['a', 'b'], 0)).toEqual(['b']);
    });
    it('retries failed inventory ownership before pruning, using the committed URLs', async () => {
        const getAllPlaylists = jest
            .fn()
            .mockReturnValue(throwError(() => new Error('disk')));
        const reconcileEpgSources = jest
            .fn()
            .mockResolvedValue({ success: true });
        window.electron = {
            reconcileEpgSources,
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                { provide: PlaylistsService, useValue: { getAllPlaylists } },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        // No known committed settings means no permission to prune defaults.
        await service.retryFailedReconciliation();
        expect(getAllPlaylists).not.toHaveBeenCalled();
        await expect(
            service.synchronize([' current ', 'current'])
        ).rejects.toThrow();
        expect(reconcileEpgSources).not.toHaveBeenCalled();
        getAllPlaylists.mockReturnValue(of([]));
        await service.retryFailedReconciliation();
        expect(reconcileEpgSources).toHaveBeenCalledWith(['current']);
        await service.retryFailedReconciliation();
        expect(reconcileEpgSources).toHaveBeenCalledTimes(1);
    });

    it('waits for a newer committed synchronization without replaying an older failed set', async () => {
        let finish!: (result: { success: boolean }) => void;
        const reconcileEpgSources = jest
            .fn()
            .mockResolvedValueOnce({ success: false })
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            );
        window.electron = {
            reconcileEpgSources,
        } as unknown as typeof window.electron;
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                defaultEpgBackend,
                EpgSourceSettingsService,
                {
                    provide: PlaylistsService,
                    useValue: { getAllPlaylists: () => of([]) },
                },
            ],
        });
        const service = injector.get(EpgSourceSettingsService);
        await expect(service.synchronize(['old'])).rejects.toThrow();
        const recovery = service.retryFailedReconciliation();
        const latest = service.synchronize(['new']);
        await Promise.resolve();
        finish({ success: true });
        await Promise.all([latest, recovery]);
        expect(reconcileEpgSources.mock.calls).toEqual([[['old']], [['new']]]);
        expect(service.retainCurrentSources(['old', 'new'], 0)).toEqual([
            'new',
        ]);
    });
    function createWithBackend(
        backend: Record<string, jest.Mock>,
        getAllPlaylists: () => Observable<unknown[]>
    ) {
        const injector = Injector.create({
            providers: [
                EpgPreferencesService,
                EpgSourceSettingsService,
                { provide: EPG_RUNTIME_BACKEND, useValue: () => backend },
                { provide: PlaylistsService, useValue: { getAllPlaylists } },
            ],
        });
        return injector.get(EpgSourceSettingsService);
    }

    it('reconciles through a provided EPG backend without reading window.electron', async () => {
        const electronReconcile = jest.fn();
        window.electron = {
            reconcileEpgSources: electronReconcile,
        } as unknown as typeof window.electron;
        const backend = {
            reconcileEpgSources: jest.fn().mockResolvedValue({ success: true }),
        };
        const service = createWithBackend(backend, () => of([]));

        await service.synchronize([' b ', 'b']);

        expect(backend.reconcileEpgSources).toHaveBeenCalledWith(['b']);
        expect(electronReconcile).not.toHaveBeenCalled();
        expect(service.revision()).toBe(2);
    });

    it('does nothing without a backend that reconciles sources', async () => {
        const getAllPlaylists = jest.fn(() => of([]));
        const service = createWithBackend(
            { fetchEpg: jest.fn() },
            getAllPlaylists
        );

        await service.synchronize(['a']);

        expect(getAllPlaylists).not.toHaveBeenCalled();
        expect(service.revision()).toBe(0);
    });

    it('hands the owned set to a backend that retains sources, without waiting for it', async () => {
        const global = 'https://epg.example.com/global.xml';
        const playlistGuide = 'https://epg.example.com/synthetic-playlist.xml';
        const backend = {
            reconcileEpgSources: jest.fn().mockResolvedValue({ success: true }),
            retainEpgSources: jest.fn(() => new Promise<void>(() => undefined)),
        };
        const service = createWithBackend(backend, () =>
            of([
                { epgUrls: [` ${playlistGuide} `] },
                // Portals never own XMLTV sources.
                {
                    serverUrl: 'http://portal.example.com',
                    epgUrls: ['https://epg.example.com/portal.xml'],
                },
            ])
        );

        await service.synchronize([global]);

        expect(backend.retainEpgSources).toHaveBeenCalledWith([
            global,
            playlistGuide,
        ]);
        expect(backend.reconcileEpgSources).toHaveBeenCalledWith([global]);
    });

    it('prunes a removed playlist guide at the next reconcile', async () => {
        const kept = 'https://epg.example.com/kept.xml';
        const removed = 'https://epg.example.com/removed.xml';
        let playlists = [{ epgUrls: [kept] }, { epgUrls: [removed] }];
        const backend = {
            reconcileEpgSources: jest.fn().mockResolvedValue({ success: true }),
            retainEpgSources: jest.fn().mockResolvedValue(undefined),
        };
        const service = createWithBackend(backend, () => of(playlists));

        await service.synchronize([]);
        playlists = [{ epgUrls: [kept] }];
        await service.synchronize([]);

        expect(backend.retainEpgSources.mock.calls).toEqual([
            [[kept, removed]],
            [[kept]],
        ]);
    });

    it('retains the owned set of given playlists without reading storage or moving the revision', () => {
        const global = 'https://epg.example.com/synthetic-global.xml';
        const kept = 'https://epg.example.com/synthetic-kept.xml';
        const backend = {
            reconcileEpgSources: jest.fn(),
            retainEpgSources: jest.fn().mockResolvedValue(undefined),
        };
        const getAllPlaylists = jest.fn(() => of([]));
        const service = createWithBackend(backend, getAllPlaylists);

        service.retainPlaylistSources(
            [global],
            [
                { epgUrls: [` ${kept} `, global] },
                {
                    macAddress: '00:1A:79:00:00:01',
                    epgUrls: ['https://epg.example.com/synthetic-portal.xml'],
                },
            ]
        );

        expect(backend.retainEpgSources).toHaveBeenCalledWith([global, kept]);
        expect(service.getFetchableSourceUrls()).toEqual([global, kept]);
        expect(getAllPlaylists).not.toHaveBeenCalled();
        expect(backend.reconcileEpgSources).not.toHaveBeenCalled();
        expect(service.revision()).toBe(0);
    });

    it('never retains after a failed playlist read and survives a rejected retain', async () => {
        const backend = {
            reconcileEpgSources: jest.fn().mockResolvedValue({ success: true }),
            retainEpgSources: jest
                .fn()
                .mockRejectedValue(new Error('synthetic retain failure')),
        };
        let fail = true;
        const service = createWithBackend(backend, () =>
            fail
                ? throwError(() => new Error('synthetic read failure'))
                : of([])
        );

        await expect(service.synchronize(['a'])).rejects.toThrow();
        expect(backend.retainEpgSources).not.toHaveBeenCalled();

        fail = false;
        await expect(service.synchronize(['a'])).resolves.toBeUndefined();
        expect(backend.retainEpgSources).toHaveBeenCalledWith(['a']);
    });
});
