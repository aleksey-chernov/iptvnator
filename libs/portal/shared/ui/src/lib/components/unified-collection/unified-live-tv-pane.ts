import { inject, type Signal } from '@angular/core';
import { EpgService } from '@iptvnator/epg/data-access';
import { StreamResolverService } from '@iptvnator/portal/shared/data-access';
import type { UnifiedCollectionItem } from '@iptvnator/portal/shared/util';
import { SettingsStore } from '@iptvnator/services';
import { isCatalogUnavailable } from '@iptvnator/shared/interfaces';
import { applyChannelNameStrip } from '@iptvnator/shared/m3u-utils';
import { createTvChannelPane, type TvChannelPane } from '@iptvnator/ui/epg';
import { toEpgProgram } from './unified-live-epg-summary.util';

export interface UnifiedLiveTvPane extends TvChannelPane<UnifiedCollectionItem> {
    /** OK on a programme: play the pane's channel, as OK on its row does. */
    play(): void;
}

/**
 * The favourites and recent live tabs' TV schedule pane
 * (`app-epg-tv-pane`): the focused row's channel and its schedule, read as
 * the EPG panel reads the selected one (XMLTV for M3U rows, the provider's
 * guide for Xtream and Stalker rows). Before a row has the focus it shows
 * the playing channel, else the first available one. Must run in an
 * injection context under `provideTvChannelPane()`.
 */
export function createUnifiedLiveTvPane(options: {
    items: Signal<UnifiedCollectionItem[]>;
    activeItem: Signal<UnifiedCollectionItem | null>;
    play: (item: UnifiedCollectionItem) => void;
}): UnifiedLiveTvPane {
    const resolver = inject(StreamResolverService);
    const settings = inject(SettingsStore);
    const epg = inject(EpgService);
    const byUid = (uid: unknown) =>
        options.items().find((item) => item.uid === uid) ?? null;

    const pane = createTvChannelPane<UnifiedCollectionItem>({
        fallback: () =>
            options.activeItem() ??
            options.items().find((item) => !isCatalogUnavailable(item)) ??
            null,
        // The rows are the list's channel objects; they share the item's uid.
        resolve: (row) => byUid((row as { uid?: unknown } | null)?.uid),
        key: (item) => item.uid,
        describe: (item) => ({
            name: applyChannelNameStrip(
                item.name,
                settings.stripCountryPrefix?.()
            ),
            logo: item.logo?.trim() ?? '',
        }),
        load: async (item) => {
            if (item.radio === 'true' || isCatalogUnavailable(item)) return [];
            if (item.sourceType === 'm3u') {
                return resolver.loadM3uProgramsForItem(item);
            }
            return (await resolver.loadEpgItems(item)).map(toEpgProgram);
        },
        revision: epg.scheduleRevision,
    });

    return {
        ...pane,
        play(): void {
            const item = pane.channel();
            if (item && !isCatalogUnavailable(item)) options.play(item);
        },
    };
}
