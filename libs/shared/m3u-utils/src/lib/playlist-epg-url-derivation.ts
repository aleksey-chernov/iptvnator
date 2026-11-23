import type { ParsedPlaylist, Playlist } from '@iptvnator/shared/interfaces';
import {
    resolveM3uEpgUrlSelection,
    resolvePlaylistEpgSourceState,
} from './playlist.utils';

export interface DerivedPlaylistEpgUrls {
    readonly epgUrls: string[];
    readonly detectedEpgUrls: string[];
}

/**
 * True once a playlist carries its EPG source state (`epgUrls` or
 * `detectedEpgUrls`), even empty: such a playlist is never re-derived, so
 * a user's choices stay as they are.
 */
export function hasPlaylistEpgUrlState(playlist: Partial<Playlist>): boolean {
    return (
        playlist.epgUrls !== undefined || playlist.detectedEpgUrls !== undefined
    );
}

/**
 * The header-declared EPG URLs (`url-tvg`, `x-tvg-url`, `tvg-url`) with the
 * same selection `createPlaylistObject` applies at import, honouring the
 * playlist's `autoImportEpg`. `null` when the header declares none.
 */
export function derivePlaylistEpgUrls(
    playlist: Partial<Playlist>
): DerivedPlaylistEpgUrls | null {
    const parsed = parsedPlaylistOf(playlist);
    if (!parsed) return null;
    const { detectedEpgUrls, enabledEpgUrls } =
        resolveM3uEpgUrlSelection(parsed);
    const state = resolvePlaylistEpgSourceState({
        autoImportEpg: playlist.autoImportEpg,
        detectedEpgUrls,
        enabledEpgUrls,
    });
    return state.detectedEpgUrls.length > 0
        ? { epgUrls: state.epgUrls, detectedEpgUrls: state.detectedEpgUrls }
        : null;
}

/**
 * A parsed playlist with its EPG URLs, for parsers that do not set them
 * (the Android TV shell's `/parse`). Records that already carry the state
 * are returned unchanged.
 */
export function withDerivedPlaylistEpgUrls<T extends Partial<Playlist>>(
    playlist: T
): T {
    if (!playlist || hasPlaylistEpgUrlState(playlist)) return playlist;
    const derived = derivePlaylistEpgUrls(playlist);
    if (!derived) return playlist;
    return {
        ...playlist,
        ...(derived.epgUrls.length > 0 ? { epgUrls: derived.epgUrls } : {}),
        detectedEpgUrls: derived.detectedEpgUrls,
    };
}

function parsedPlaylistOf(
    playlist: Partial<Playlist>
): Pick<ParsedPlaylist, 'header' | 'items'> | null {
    const nested = playlist.playlist as Partial<ParsedPlaylist> | undefined;
    const header = (nested?.header ?? playlist.header) as
        ParsedPlaylist['header'] | undefined;
    if (!header) return null;
    const items = (nested?.items ??
        playlist.items ??
        []) as ParsedPlaylist['items'];
    return { header, items: Array.isArray(items) ? items : [] };
}
