import type { Playlist, PlaylistMeta } from '@iptvnator/shared/interfaces';
import {
    derivePlaylistEpgUrls,
    hasPlaylistEpgUrlState,
} from '@iptvnator/shared/m3u-utils';

export interface PlaylistEpgUrlBackfillDeps {
    /** The full stored playlist, header included. */
    readPlaylist(id: string): Promise<Playlist | null | undefined>;
    /** The playlist meta update path, applied only while `isCurrent` holds. */
    persist(
        update: PlaylistMeta,
        isCurrent: (stored: Playlist) => boolean
    ): Promise<Playlist | null>;
    /** Brings the saved EPG fields into the store (already persisted). */
    publish(update: PlaylistMeta): void;
    /** Ids already read and found without a header guide. */
    readonly checked: {
        has(id: string): boolean;
        add(id: string): void;
    };
}

/**
 * Gives stored M3U playlists that were imported without EPG fields (a TV
 * shell `/parse` before the embedded EPG) the header guide an import would
 * have set. Playlists that carry `epgUrls` or `detectedEpgUrls`, even
 * empty, are never touched; the write itself re-checks that, so repeating
 * the backfill, or racing a user edit, changes nothing. Portals are skipped.
 * Returns how many playlists were updated.
 */
export async function backfillPlaylistEpgUrls(
    playlists: readonly PlaylistMeta[],
    deps: PlaylistEpgUrlBackfillDeps
): Promise<number> {
    let updated = 0;
    for (const meta of playlists) {
        if (
            meta.serverUrl ||
            meta.macAddress ||
            meta.portalUrl ||
            hasPlaylistEpgUrlState(meta) ||
            deps.checked.has(meta._id)
        )
            continue;
        const stored = await deps.readPlaylist(meta._id).catch(() => null);
        if (!stored || hasPlaylistEpgUrlState(stored)) continue;
        const derived = derivePlaylistEpgUrls(stored);
        if (!derived) {
            deps.checked.add(meta._id);
            continue;
        }
        const saved = await deps
            .persist(
                {
                    _id: meta._id,
                    epgUrls: derived.epgUrls,
                    detectedEpgUrls: derived.detectedEpgUrls,
                } as PlaylistMeta,
                (current) => !hasPlaylistEpgUrlState(current)
            )
            .catch(() => null);
        if (!saved) continue;
        deps.publish({
            _id: meta._id,
            epgUrls: saved.epgUrls ?? [],
            detectedEpgUrls: saved.detectedEpgUrls ?? [],
        } as PlaylistMeta);
        updated++;
    }
    return updated;
}
