import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { LazySnackBar } from '@iptvnator/services/lazy-snack-bar';
import { TranslateService } from '@ngx-translate/core';
import { Subject, type Observable } from 'rxjs';
import {
    EpgPreferencesService,
    EpgSourceSettingsService,
    SettingsStore,
} from '@iptvnator/services';
import type { EpgProgram } from '@iptvnator/shared/interfaces';
import { EpgRuntimeBridgeService } from './epg-runtime-bridge.service';
import { EpgService } from './epg.service';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function program(channel: string, title: string): EpgProgram {
    return {
        channel,
        title,
        start: '2026-06-21T12:00:00.000Z',
        stop: '2026-06-21T13:00:00.000Z',
        desc: null,
        category: null,
    };
}

/**
 * `scheduleFor` hands the built-in player's banner the open channel's
 * schedule only once it is the one read for the requested key, never the
 * previous channel's while a zap is still being read.
 */
describe('EpgService scheduleFor', () => {
    let service: EpgService;
    let reads: Map<string, (programs: EpgProgram[]) => void>;
    let epgEnabled: boolean;
    let supportsProgramLookup: boolean;

    beforeEach(() => {
        reads = new Map();
        epgEnabled = true;
        supportsProgramLookup = true;
        const identity =
            () =>
            <T>(source: Observable<T>) =>
                source;
        TestBed.configureTestingModule({
            providers: [
                EpgService,
                {
                    provide: EpgRuntimeBridgeService,
                    useValue: {
                        supportsImport: true,
                        supportsProgress: true,
                        get supportsProgramLookup() {
                            return supportsProgramLookup;
                        },
                        getChannelPrograms: (channelId: string) =>
                            new Promise<EpgProgram[]>((resolve) =>
                                reads.set(channelId, resolve)
                            ),
                        onProgress: jest.fn(),
                    },
                },
                {
                    provide: EpgPreferencesService,
                    useValue: { enabled: () => epgEnabled, guard: identity },
                },
                {
                    provide: EpgSourceSettingsService,
                    useValue: {
                        changed$: new Subject<void>(),
                        guard: identity,
                        revision: () => 0,
                        getFetchableSourceUrls: () => [],
                    },
                },
                {
                    provide: SettingsStore,
                    useValue: {
                        getSettings: () => ({ epgUrl: [] }),
                        resolvedEpgOffsetMinutes: signal(0),
                    },
                },
                { provide: LazySnackBar, useValue: { open: jest.fn() } },
                {
                    provide: TranslateService,
                    useValue: { instant: (key: string) => key },
                },
            ],
        });
        service = TestBed.inject(EpgService);
    });

    function titles(channelId: string): EpgProgram['title'][][] {
        const seen: EpgProgram['title'][][] = [];
        service
            .scheduleFor(channelId)
            .subscribe((programs) =>
                seen.push(programs.map(({ title }) => title))
            );
        return seen;
    }

    it('waits for the read of the channel, not the schedule on screen', async () => {
        service.getChannelPrograms('first.example');
        await flush();
        reads.get('first.example')?.([program('first.example', 'First')]);
        await flush();

        service.getChannelPrograms('second.example');
        await flush();
        const seen = titles('second.example');
        await flush();
        expect(seen).toEqual([]);

        reads.get('second.example')?.([program('second.example', 'Second')]);
        await flush();
        expect(seen).toEqual([['Second']]);
    });

    it('answers at once with the schedule already read for the channel', async () => {
        service.getChannelPrograms('first.example');
        await flush();
        reads.get('first.example')?.([program('first.example', 'First')]);
        await flush();

        const seen = titles('first.example');
        await flush();
        expect(seen).toEqual([['First']]);
    });

    it('answers empty when EPG is off, unsupported, or no channel was read', async () => {
        expect(titles('first.example')).toEqual([[]]);
        service.getChannelPrograms('first.example');
        await flush();
        epgEnabled = false;
        expect(titles('first.example')).toEqual([[]]);
        epgEnabled = true;
        supportsProgramLookup = false;
        expect(titles('first.example')).toEqual([[]]);
        expect(titles('')).toEqual([[]]);
    });

    it('never answers with a channel cleared for having no key', async () => {
        service.getChannelPrograms('first.example');
        await flush();
        reads.get('first.example')?.([program('first.example', 'First')]);
        await flush();
        service.clearSchedule();
        await flush();

        const seen = titles('first.example');
        await flush();
        expect(seen).toEqual([]);
    });
});
