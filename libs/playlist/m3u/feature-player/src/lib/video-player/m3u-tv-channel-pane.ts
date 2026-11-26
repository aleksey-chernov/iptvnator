import { inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { EpgService } from '@iptvnator/epg/data-access';
import {
    resolveChannelEpgLookupKey,
    selectActive,
    selectChannels,
} from '@iptvnator/m3u-state';
import { SettingsStore } from '@iptvnator/services';
import type { Channel } from '@iptvnator/shared/interfaces';
import {
    applyChannelNameStrip,
    getM3uArchiveDays,
} from '@iptvnator/shared/m3u-utils';
import { createTvChannelPane, type TvChannelPane } from '@iptvnator/ui/epg';
import { createM3uChannelPlaybackRequest } from './m3u-channel-playback-actions';

export interface M3uTvChannelPane extends TvChannelPane<Channel> {
    /** OK on a programme: play the pane's channel, as OK on its row does. */
    play(): void;
}

/**
 * The M3U channel page's TV schedule pane (`app-epg-tv-pane`): the focused
 * row's channel, read through the open channel's EPG path (its EPG key and
 * catch-up window). Before a row has the focus it shows the playing
 * channel, else the playlist's first. Must run in an injection context
 * under `provideTvChannelPane()`.
 */
export function createM3uTvChannelPane(): M3uTvChannelPane {
    const store = inject(Store);
    const epg = inject(EpgService);
    const settings = inject(SettingsStore);
    const active = store.selectSignal(selectActive);
    const channels = store.selectSignal(selectChannels);

    const pane = createTvChannelPane<Channel>({
        fallback: () => active() ?? channels()[0] ?? null,
        key: (channel) => channel.id || channel.url,
        describe: (channel) => ({
            name: applyChannelNameStrip(
                channel.name || channel.tvg?.name,
                settings.stripCountryPrefix?.()
            ),
            logo: channel.tvg?.logo?.trim() ?? '',
        }),
        load: (channel) => {
            const key = resolveChannelEpgLookupKey(channel);
            return key
                ? epg.readChannelSchedule(key, getM3uArchiveDays(channel))
                : Promise.resolve([]);
        },
        revision: epg.scheduleRevision,
    });

    return {
        ...pane,
        play(): void {
            const channel = pane.channel();
            if (!channel) return;
            // The playing channel again changes nothing in the store: the
            // built-in player hand-off reopens it on this event.
            if (channel.url && channel.url === active()?.url) {
                window.dispatchEvent(
                    new CustomEvent('iptvnator:replay-active-channel')
                );
            }
            store.dispatch(createM3uChannelPlaybackRequest(channel));
        },
    };
}
