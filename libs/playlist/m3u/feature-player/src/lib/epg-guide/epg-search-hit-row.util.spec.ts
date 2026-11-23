import type { EpgGuideChannel } from '@iptvnator/ui/epg';
import { createSearchHitRowResolver } from './epg-search-hit-row.util';

function row(id: string, epgKey: string | null): EpgGuideChannel {
    return { id, number: 1, name: id, logoUrl: null, epgKey };
}

describe('createSearchHitRowResolver', () => {
    const rows = [
        row('exact-id', 'synthetic.one'),
        row('folded-id', 'Synthetic.Two'),
        row('name', 'Synthetic News'),
        row('first-duplicate', 'synthetic.dup'),
        row('second-duplicate', 'synthetic.dup'),
        row('unkeyed', null),
    ];
    const resolve = createSearchHitRowResolver(rows);

    it.each([
        ['an exact XMLTV id', 'synthetic.one', null, 'exact-id'],
        ['a case-folded XMLTV id', 'SYNTHETIC.TWO', null, 'folded-id'],
        ['an exact display name', 'x.1', 'Synthetic News', 'name'],
        ['a case-folded display name', 'x.2', 'synthetic NEWS', 'name'],
        [
            'the first of duplicate rows',
            'synthetic.dup',
            null,
            'first-duplicate',
        ],
    ])('links %s', (_case, channel, channelName, expected) => {
        expect(resolve({ channel, channelName })?.id).toBe(expected);
    });

    it('prefers an id match over a display-name match', () => {
        const ladder = createSearchHitRowResolver([
            row('by-name', 'Synthetic One'),
            row('by-id', 'synthetic.one'),
        ]);

        expect(
            ladder({ channel: 'synthetic.one', channelName: 'Synthetic One' })
                ?.id
        ).toBe('by-id');
    });

    it('leaves a hit without a matching row unlinked', () => {
        expect(
            resolve({ channel: 'synthetic.other', channelName: 'Other' })
        ).toBeUndefined();
        expect(resolve({ channel: 'synthetic.other', channelName: ' ' })).toBe(
            undefined
        );
    });
});
