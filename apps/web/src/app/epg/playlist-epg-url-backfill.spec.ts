import type { Playlist, PlaylistMeta } from '@iptvnator/shared/interfaces';
import {
    backfillPlaylistEpgUrls,
    type PlaylistEpgUrlBackfillDeps,
} from './playlist-epg-url-backfill';

const GUIDE = 'https://epg.example.com/synthetic-guide.xml.gz';

function stored(id: string, raw: string, extra: Partial<Playlist> = {}) {
    return {
        _id: id,
        title: `Synthetic ${id}`,
        playlist: { header: { attrs: {}, raw }, items: [] },
        ...extra,
    } as Playlist;
}

function meta(playlist: Playlist | undefined): PlaylistMeta {
    const rest: Partial<Playlist> = { ...playlist };
    delete rest.playlist;
    return rest as PlaylistMeta;
}

describe('backfillPlaylistEpgUrls', () => {
    let rows: Map<string, Playlist>;
    let published: PlaylistMeta[];
    let checked: Set<string>;
    let deps: PlaylistEpgUrlBackfillDeps;

    beforeEach(() => {
        rows = new Map();
        published = [];
        checked = new Set();
        deps = {
            readPlaylist: jest.fn(async (id: string) => rows.get(id)),
            persist: jest.fn(async (update: PlaylistMeta, isCurrent) => {
                const current = rows.get(update._id);
                if (!current || !isCurrent(current)) return null;
                const next = { ...current, ...update } as Playlist;
                rows.set(update._id, next);
                return next;
            }),
            publish: (update) => published.push(update),
            checked,
        };
    });

    it('stores the header guide once for an M3U playlist imported without EPG fields', async () => {
        rows.set('a', stored('a', `#EXTM3U url-tvg="${GUIDE}"`));

        await expect(
            backfillPlaylistEpgUrls([meta(rows.get('a'))], deps)
        ).resolves.toBe(1);
        expect(rows.get('a')).toMatchObject({
            epgUrls: [GUIDE],
            detectedEpgUrls: [GUIDE],
        });
        expect(published).toEqual([
            { _id: 'a', epgUrls: [GUIDE], detectedEpgUrls: [GUIDE] },
        ]);

        // Repeated startup: the playlist now carries the fields.
        await expect(
            backfillPlaylistEpgUrls([meta(rows.get('a'))], deps)
        ).resolves.toBe(0);
        expect(deps.persist).toHaveBeenCalledTimes(1);
    });

    it('never touches playlists that carry EPG fields, portals, or rows that gained them meanwhile', async () => {
        const withState = stored('kept', `#EXTM3U url-tvg="${GUIDE}"`, {
            epgUrls: [],
        });
        const xtream = stored('xtream', `#EXTM3U url-tvg="${GUIDE}"`, {
            serverUrl: 'http://portal.example.com',
        });
        const raced = stored('raced', `#EXTM3U url-tvg="${GUIDE}"`);
        rows.set('kept', withState);
        rows.set('xtream', xtream);
        rows.set('raced', { ...raced, detectedEpgUrls: [] });

        await expect(
            backfillPlaylistEpgUrls(
                [meta(withState), meta(xtream), meta(raced)],
                deps
            )
        ).resolves.toBe(0);
        expect(deps.readPlaylist).toHaveBeenCalledTimes(1);
        expect(deps.persist).not.toHaveBeenCalled();
        expect(published).toEqual([]);
    });

    it('remembers playlists without a header guide and skips them next time', async () => {
        rows.set('none', stored('none', '#EXTM3U'));

        await backfillPlaylistEpgUrls([meta(rows.get('none'))], deps);
        await backfillPlaylistEpgUrls([meta(rows.get('none'))], deps);

        expect([...checked]).toEqual(['none']);
        expect(deps.readPlaylist).toHaveBeenCalledTimes(1);
        expect(deps.persist).not.toHaveBeenCalled();
    });

    it('keeps going when one playlist cannot be read or written', async () => {
        rows.set('b', stored('b', `#EXTM3U url-tvg="${GUIDE}"`));
        (deps.readPlaylist as jest.Mock).mockImplementationOnce(() =>
            Promise.reject(new Error('synthetic read failure'))
        );

        await expect(
            backfillPlaylistEpgUrls(
                [{ _id: 'broken' } as PlaylistMeta, meta(rows.get('b'))],
                deps
            )
        ).resolves.toBe(1);
    });
});
