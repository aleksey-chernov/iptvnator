import { inject, type Provider } from '@angular/core';
import { Store } from '@ngrx/store';
import { EpgService } from '@iptvnator/epg/data-access';
import { resolveChannelEpgLookupKey, selectActive } from '@iptvnator/m3u-state';
import { SettingsStore } from '@iptvnator/services';
import {
    NATIVE_PLAYER_PROGRAMME,
    nativePlayerProgramme,
    type NativePlayerProgrammeLookup,
} from '@iptvnator/ui/playback';
import { map, of } from 'rxjs';

/**
 * The Android TV shell's built-in player banner shows what is on the M3U
 * channel it opens: from the schedule this page already reads for the
 * active channel (`EpgService.scheduleFor`), so it costs no extra lookup.
 * A channel without an EPG key answers at once with nothing.
 */
export function provideM3uNativePlayerProgramme(): Provider {
    return {
        provide: NATIVE_PLAYER_PROGRAMME,
        useFactory: (): NativePlayerProgrammeLookup => {
            const activeChannel = inject(Store).selectSignal(selectActive);
            const epg = inject(EpgService);
            const settings = inject(SettingsStore);
            return (playback) => {
                const channel = activeChannel();
                const identity = playback.catalogIdentity;
                const key =
                    channel &&
                    identity?.type === 'live' &&
                    identity.id === channel.id
                        ? resolveChannelEpgLookupKey(channel)
                        : '';
                if (!key) return of(null);
                return epg
                    .scheduleFor(key)
                    .pipe(
                        map((programs) =>
                            nativePlayerProgramme(
                                programs,
                                Date.now(),
                                settings.resolvedEpgOffsetMinutes()
                            )
                        )
                    );
            };
        },
    };
}
