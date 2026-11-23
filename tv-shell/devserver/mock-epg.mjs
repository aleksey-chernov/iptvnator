/**
 * Synthetic XMLTV guide and M3U playlist of the mock provider, for the EPG checks
 * (tv-shell/tests/tv-epg.mjs). Two channel groups:
 *   - "Synthetic Guide": playlist tvg-ids equal the XMLTV channel ids (ladder step 1);
 *   - "Synthetic Names": no tvg-id or tvg-name; the playlist names equal the guide's
 *     display-names in another case (ladder step 4, lowercase display-name).
 * Programmes are 30-minute slots from 6 h before to 46 h after the request, so "now" always
 * airs and the next day has a schedule. One programme per channel group carries a title the
 * search test looks for.
 */
export const GUIDE_CHANNELS = [
    { id: 'synthetic.guide.news', name: 'Synthetic Guide News', group: 'Synthetic Guide', show: 'Synthetic Newsroom' },
    { id: 'synthetic.guide.sport', name: 'Synthetic Guide Sport', group: 'Synthetic Guide', show: 'Synthetic Match' },
    { id: 'synthetic.guide.movies', name: 'Synthetic Guide Movies', group: 'Synthetic Guide', show: 'Synthetic Feature' },
    { id: 'synthetic.names.kids', name: 'Synthetic Names Kids', group: 'Synthetic Names', show: 'Synthetic Cartoon', playlistName: 'SYNTHETIC NAMES KIDS' },
    { id: 'synthetic.names.docs', name: 'Synthetic Names Docs', group: 'Synthetic Names', show: 'Synthetic Documentary', playlistName: 'synthetic names docs' },
];
/** Searchable titles: tomorrow 20:00 UTC on the first channel of each group. */
export const SEARCH_TITLES = { 'synthetic.guide.news': 'Synthetic Lighthouse Special', 'synthetic.names.kids': 'Synthetic Comet Hour' };
/** The guide served slowly (an import that stays in progress for a while). */
export const SLOW_GUIDE_CHANNELS = [{ id: 'synthetic.slow', name: 'Synthetic Slow Channel', show: 'Synthetic Slow Show' }];

const SLOT_MS = 30 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

const pad = (n, w = 2) => String(n).padStart(w, '0');
function xmltvTime(ms) {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00 +0000`;
}
const escapeXml = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The guide around `nowMs`; `channels` defaults to every mock channel. */
export function mockGuideXml(nowMs, base, channels = GUIDE_CHANNELS) {
    const first = Math.floor(nowMs / SLOT_MS) * SLOT_MS - 6 * HOUR_MS;
    const last = first + 52 * HOUR_MS;
    const tomorrowEvening = Date.UTC(new Date(nowMs).getUTCFullYear(), new Date(nowMs).getUTCMonth(), new Date(nowMs).getUTCDate() + 1, 20);
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<tv generator-info-name="Synthetic mock provider">'];
    for (const channel of channels) {
        lines.push(`  <channel id="${channel.id}"><display-name>${escapeXml(channel.name)}</display-name>`
            + `<icon src="${base}/logos/${channel.id}.png"/></channel>`);
    }
    for (const channel of channels) {
        for (let start = first, n = 0; start < last; start += SLOT_MS, n++) {
            const special = start === tomorrowEvening && SEARCH_TITLES[channel.id];
            const title = special || `${channel.show} ${pad(new Date(start).getUTCHours())}:${pad(new Date(start).getUTCMinutes())}`;
            lines.push(`  <programme start="${xmltvTime(start)}" stop="${xmltvTime(start + SLOT_MS)}" channel="${channel.id}">`
                + `<title>${escapeXml(title)}</title><desc>Synthetic episode ${n} of ${escapeXml(channel.show)}.</desc>`
                + `<category>Synthetic</category></programme>`);
        }
    }
    lines.push('</tv>');
    return lines.join('\n') + '\n';
}

/** The EPG playlist: its header points at the mock origin's guide. */
export function sampleEpgM3u(base) {
    const lines = [`#EXTM3U url-tvg="${base}/guide.xml.gz"`];
    for (const channel of GUIDE_CHANNELS) {
        const id = channel.playlistName ? '' : ` tvg-id="${channel.id}"`;
        lines.push(`#EXTINF:-1${id} group-title="${channel.group}",${channel.playlistName ?? channel.name}`);
        lines.push(`${base}/live/user/pass/${channel.id}.ts`);
    }
    lines.push('#EXTINF:-1 group-title="Synthetic Names",Synthetic Without Guide');
    lines.push(`${base}/live/user/pass/synthetic-without-guide.ts`);
    return lines.join('\n') + '\n';
}
