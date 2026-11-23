import type { Playlist } from '@iptvnator/shared/interfaces';
import {
    derivePlaylistEpgUrls,
    hasPlaylistEpgUrlState,
    withDerivedPlaylistEpgUrls,
} from './playlist-epg-url-derivation';

const GUIDE = 'https://epg.example.com/synthetic-guide.xml.gz';
const SECOND = 'https://epg.example.com/synthetic-second.xml';

/** What the TV shell's `/parse` answers: a header, no EPG URL fields. */
function parsed(raw: string, attrs: Record<string, string> = {}) {
    return {
        _id: 'synthetic-playlist',
        title: 'Synthetic playlist',
        playlist: { header: { attrs, raw }, items: [] },
    } as unknown as Playlist;
}

describe('playlist EPG URL derivation', () => {
    it('derives the header guide like an import would', () => {
        const playlist = parsed(`#EXTM3U url-tvg="${GUIDE}"`, {
            'url-tvg': GUIDE,
        });

        expect(withDerivedPlaylistEpgUrls(playlist)).toMatchObject({
            epgUrls: [GUIDE],
            detectedEpgUrls: [GUIDE],
        });
    });

    it('reads every header attribute from the raw line', () => {
        expect(
            derivePlaylistEpgUrls(
                parsed(`#EXTM3U x-tvg-url="${GUIDE},${SECOND}"`)
            )
        ).toEqual({
            epgUrls: [GUIDE, SECOND],
            detectedEpgUrls: [GUIDE, SECOND],
        });
    });

    it('keeps detected URLs but enables none when the playlist opted out', () => {
        const playlist = {
            ...parsed(`#EXTM3U tvg-url="${GUIDE}"`),
            autoImportEpg: false,
        } as Playlist;

        expect(withDerivedPlaylistEpgUrls(playlist)).toMatchObject({
            detectedEpgUrls: [GUIDE],
        });
        expect(withDerivedPlaylistEpgUrls(playlist).epgUrls).toBeUndefined();
    });

    it('never touches a playlist that already carries EPG state, even empty', () => {
        const withState = {
            ...parsed(`#EXTM3U url-tvg="${GUIDE}"`),
            epgUrls: [],
        } as Playlist;

        expect(withDerivedPlaylistEpgUrls(withState)).toBe(withState);
        expect(hasPlaylistEpgUrlState(withState)).toBe(true);
        expect(
            hasPlaylistEpgUrlState({ detectedEpgUrls: [] } as Partial<Playlist>)
        ).toBe(true);
    });

    it('leaves a playlist without a header guide or header unchanged', () => {
        const none = parsed('#EXTM3U');
        const local = parsed('#EXTM3U url-tvg="file:///synthetic/guide.xml"');

        expect(withDerivedPlaylistEpgUrls(none)).toBe(none);
        expect(withDerivedPlaylistEpgUrls(local)).toBe(local);
        expect(derivePlaylistEpgUrls({ _id: 'x' } as Playlist)).toBeNull();
    });

    it('is safe to repeat', () => {
        const once = withDerivedPlaylistEpgUrls(
            parsed(`#EXTM3U url-tvg="${GUIDE}"`)
        );

        expect(withDerivedPlaylistEpgUrls(once)).toBe(once);
    });
});
