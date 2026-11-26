import { signal, type FactoryProvider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { EpgService } from '@iptvnator/epg/data-access';
import { SettingsStore } from '@iptvnator/services';
import type {
    Channel,
    EpgProgram,
    ResolvedPortalPlayback,
} from '@iptvnator/shared/interfaces';
import type { NativePlayerProgrammeLookup } from '@iptvnator/ui/playback';
import { firstValueFrom, of } from 'rxjs';

// The playback barrel loads Video.js, which needs a browser.
jest.unstable_mockModule('video.js', () => ({ default: jest.fn() }));
jest.unstable_mockModule('@yangkghjh/videojs-aspect-ratio-panel', () => ({}));
jest.unstable_mockModule('videojs-contrib-quality-levels', () => ({}));
jest.unstable_mockModule('videojs-quality-selector-hls', () => ({}));

const NOW = Date.parse('2026-06-21T12:20:00.000Z');

function channel(id: string, tvgId: string, name = 'Synthetic News'): Channel {
    return {
        id,
        name,
        url: `https://media.example.test/${id}.ts`,
        tvg: { id: tvgId },
    } as Channel;
}

function playback(id: string): ResolvedPortalPlayback {
    return {
        streamUrl: `https://media.example.test/${id}.ts`,
        title: 'Synthetic News',
        isLive: true,
        catalogIdentity: { playlistId: 'synthetic-playlist', type: 'live', id },
    };
}

const schedule: EpgProgram[] = [
    {
        channel: 'synthetic.news',
        title: 'Synthetic Now',
        start: '2026-06-21T12:00:00.000Z',
        stop: '2026-06-21T13:00:00.000Z',
        desc: null,
        category: null,
    },
    {
        channel: 'synthetic.news',
        title: 'Synthetic Next',
        start: '2026-06-21T13:00:00.000Z',
        stop: '2026-06-21T14:00:00.000Z',
        desc: null,
        category: null,
    },
];

describe('provideM3uNativePlayerProgramme', () => {
    let provider: FactoryProvider;
    const active = signal<Channel | undefined>(undefined);
    const offset = signal(0);
    let scheduleFor: jest.Mock;

    beforeAll(async () => {
        const { provideM3uNativePlayerProgramme } =
            await import('./m3u-native-player-programme');
        provider = provideM3uNativePlayerProgramme() as FactoryProvider;
    });

    beforeEach(() => {
        jest.useFakeTimers({ now: NOW });
        active.set(channel('row-1', 'synthetic.news'));
        offset.set(0);
        scheduleFor = jest.fn(() => of(schedule));
        TestBed.configureTestingModule({
            providers: [
                provider,
                { provide: Store, useValue: { selectSignal: () => active } },
                { provide: EpgService, useValue: { scheduleFor } },
                {
                    provide: SettingsStore,
                    useValue: { resolvedEpgOffsetMinutes: offset },
                },
            ],
        });
    });

    afterEach(() => jest.useRealTimers());

    const ask = (target: ResolvedPortalPlayback) =>
        firstValueFrom(
            TestBed.inject<NativePlayerProgrammeLookup>(provider.provide)(
                target
            )
        );

    it('reads now/next from the active channel schedule by its EPG key', async () => {
        await expect(ask(playback('row-1'))).resolves.toEqual({
            now: {
                title: 'Synthetic Now',
                startMs: Date.parse('2026-06-21T12:00:00.000Z'),
                stopMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
            next: {
                title: 'Synthetic Next',
                startMs: Date.parse('2026-06-21T13:00:00.000Z'),
            },
        });
        expect(scheduleFor).toHaveBeenCalledWith('synthetic.news');
    });

    it('shows the times with the EPG display offset', async () => {
        // -30 min: 12:20 on screen is 12:50 in the provider's clock.
        offset.set(-30);
        const info = await ask(playback('row-1'));
        expect(info?.now).toEqual({
            title: 'Synthetic Now',
            startMs: Date.parse('2026-06-21T11:30:00.000Z'),
            stopMs: Date.parse('2026-06-21T12:30:00.000Z'),
        });
    });

    it('asks nothing for another channel, a catch-up, or a channel without a key', async () => {
        await expect(ask(playback('row-2'))).resolves.toBeNull();
        await expect(
            ask({ ...playback('row-1'), catalogIdentity: undefined })
        ).resolves.toBeNull();
        active.set({ id: 'row-1', url: 'u', name: ' ' } as Channel);
        await expect(ask(playback('row-1'))).resolves.toBeNull();
        expect(scheduleFor).not.toHaveBeenCalled();
    });

    it('answers null for a channel whose guide has nothing now or next', async () => {
        scheduleFor.mockReturnValue(of([]));
        await expect(ask(playback('row-1'))).resolves.toBeNull();
    });
});
