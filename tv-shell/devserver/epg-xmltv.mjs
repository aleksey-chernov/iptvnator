/**
 * XMLTV reading for the Node reference of the embedded EPG backend, the same rules as the
 * Java backend (XmltvHandler, BoundedText, XmltvTime, GuideStreams in
 * tv-shell/android/backend/.../backend/epg) and the vector README
 * (tv-shell/tests/fixtures/epg-contract/README.md):
 *   - bytes: up to two gzip layers found by their magic bytes whatever the headers say, a cap on
 *     the decompressed size, a UTF-8 byte order mark dropped, decoded as UTF-8 whatever the XML
 *     declaration says;
 *   - channel id, first display-name (else the id), first icon@src; programme start, stop,
 *     channel, first title, desc, category, icon@src, rating/value and episode-num;
 *   - text skips leading XML whitespace, keeps the first N code points (desc 400, other text
 *     1024, attributes 2048, attributes untrimmed), then drops trailing XML whitespace; empty
 *     text is absent;
 *   - a programme is dropped when its channel was not declared before it, when a time is
 *     invalid or stop is before start, or outside retention; the first channel with an id wins.
 */
import zlib from 'node:zlib';
import { SaxesParser } from 'saxes';

export const DESC_CODE_POINTS = 400;
export const TEXT_CODE_POINTS = 1024;
export const ATTRIBUTE_CODE_POINTS = 2048;
export const MAX_CHANNELS = 50_000;
export const MAX_DECODED_BYTES = 1024 * 1024 * 1024;
const GZIP_LAYERS = 2;

/** A guide whose bytes or XML cannot be read; `code` is a contract error code. */
export class GuideError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/** The guide's XML text from the downloaded bytes (gzip layers, cap, BOM). */
export function decodeGuide(bytes, maxDecoded = MAX_DECODED_BYTES) {
    let current = bytes;
    for (let layer = 0; layer < GZIP_LAYERS; layer++) {
        if (current.length < 2 || current[0] !== 0x1f || current[1] !== 0x8b) break;
        try {
            current = zlib.gunzipSync(current, { maxOutputLength: Math.min(maxDecoded + 1, 2 ** 31 - 1) });
        } catch (error) {
            if (error instanceof RangeError || error.code === 'ERR_BUFFER_TOO_LARGE') {
                throw new GuideError('epg_too_large', 'decompressed guide over the cap');
            }
            throw new GuideError('epg_parse_failed', 'malformed gzip');
        }
    }
    if (current.length > maxDecoded) throw new GuideError('epg_too_large', 'decompressed guide over the cap');
    const bom = current.length >= 3 && current[0] === 0xef && current[1] === 0xbb && current[2] === 0xbf;
    return (bom ? current.subarray(3) : current).toString('utf8');
}

const isXmlSpace = (c) => c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;

/** Text accumulated chunk by chunk up to a number of code points (BoundedText.java). */
class BoundedText {
    start(limit) {
        this.parts = [];
        this.limit = limit;
        this.codePoints = 0;
        this.leading = true;
        this.full = false;
        this.pendingHigh = false;
    }

    append(chunk) {
        if (this.full) return;
        let from = 0;
        let end = 0;
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk.charCodeAt(i);
            if (this.leading) {
                if (isXmlSpace(c)) {
                    from = end = i + 1;
                    continue;
                }
                this.leading = false;
            }
            if (this.pendingHigh && c >= 0xdc00 && c <= 0xdfff) {
                this.pendingHigh = false;
                end = i + 1;
                continue;
            }
            if (this.codePoints >= this.limit) {
                this.full = true;
                break;
            }
            this.codePoints++;
            this.pendingHigh = c >= 0xd800 && c <= 0xdbff;
            end = i + 1;
        }
        if (end > from) this.parts.push(chunk.slice(from, end));
    }

    finish() {
        const text = this.parts.join('');
        let end = text.length;
        while (end > 0 && isXmlSpace(text.charCodeAt(end - 1))) end--;
        return end === 0 ? null : text.slice(0, end);
    }
}

/** An attribute cut to `max` code points, untrimmed. */
function cut(value, max) {
    if (value === undefined || value === null) return null;
    if (value.length <= max) return value;
    let count = 0;
    let i = 0;
    while (i < value.length && count < max) {
        const c = value.charCodeAt(i);
        i += c >= 0xd800 && c <= 0xdbff && i + 1 < value.length ? 2 : 1;
        count++;
    }
    return value.slice(0, i);
}

// ------------------------------------------------------------------ times ---
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Java's Character.isWhitespace, for the gap between the time and its offset. */
function isJavaWhitespace(c) {
    if ((c >= 0x09 && c <= 0x0d) || (c >= 0x1c && c <= 0x20)) return true;
    return c === 0x1680 || (c >= 0x2000 && c <= 0x2006) || (c >= 0x2008 && c <= 0x200a)
        || c === 0x2028 || c === 0x2029 || c === 0x205f || c === 0x3000;
}

function daysFromCivil(year, month, day) {
    const y = month <= 2 ? year - 1 : year;
    const era = Math.floor((y >= 0 ? y : y - 399) / 400);
    const yoe = y - era * 400;
    const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
    const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
    return era * 146097 + doe - 719468;
}

function daysInMonth(year, month) {
    if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
    return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** `YYYYMMDDhhmmss[ ±hhmm]` → epoch ms; no offset = UTC; anything else → null. */
export function parseXmltvTime(raw) {
    if (typeof raw !== 'string') return null;
    let a = 0;
    let b = raw.length;
    while (a < b && raw.charCodeAt(a) <= 0x20) a++;
    while (b > a && raw.charCodeAt(b - 1) <= 0x20) b--;
    const s = raw.slice(a, b);
    if (s.length < 14 || !/^\d{14}/.test(s)) return null;
    const n = (from, length) => Number(s.slice(from, from + length));
    const [year, month, day, hour, minute, second] = [n(0, 4), n(4, 2), n(6, 2), n(8, 2), n(10, 2), n(12, 2)];
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
    if (hour > 23 || minute > 59 || second > 59) return null;
    let offsetMs = 0;
    let at = 14;
    while (at < s.length && isJavaWhitespace(s.charCodeAt(at))) at++;
    if (at < s.length) {
        const offset = s.slice(at);
        if (!/^[+-]\d{4}$/.test(offset)) return null;
        const hours = Number(offset.slice(1, 3));
        const minutes = Number(offset.slice(3, 5));
        if (hours > 23 || minutes > 59) return null;
        offsetMs = (offset[0] === '-' ? -1 : 1) * (hours * HOUR_MS + minutes * MINUTE_MS);
    }
    return daysFromCivil(year, month, day) * DAY_MS + hour * HOUR_MS + minute * MINUTE_MS + second * 1000 - offsetMs;
}

// ------------------------------------------------------------------ parse ---
const PROGRAMME_FIELDS = { title: 'title', desc: 'desc', category: 'category', 'episode-num': 'episodeNum' };

/**
 * Parses `xml`, calling `sink.channel(id, displayName, iconUrl)` and `sink.programme(p)` for
 * the kept rows; returns the counts. Throws GuideError epg_parse_failed on malformed XML.
 */
export function parseXmltv(xml, { keepStopFrom, keepStartUntil }, sink) {
    const stats = { channelsParsed: 0, programmesParsed: 0, programmesValid: 0, programmesKept: 0 };
    const declared = new Set();
    const text = new BoundedText();
    let depth = 0;
    let channelDepth = -1;
    let programmeDepth = -1;
    let ratingDepth = -1;
    let capturing = null;
    let captureDepth = 0;
    let channel = null;
    let programme = null;

    const capture = (field, limit) => {
        capturing = field;
        captureDepth = depth;
        text.start(limit);
    };
    const parser = new SaxesParser({ xmlns: false });
    parser.on('opentag', (tag) => {
        depth++;
        if (capturing) return;
        const name = tag.name;
        const attr = (key) => cut(tag.attributes[key], ATTRIBUTE_CODE_POINTS);
        if (programmeDepth >= 0) {
            if (ratingDepth >= 0) {
                if (depth === ratingDepth + 1 && name === 'value' && !programme.seen.has('rating')) {
                    programme.seen.add('rating');
                    capture('rating', TEXT_CODE_POINTS);
                }
                return;
            }
            if (depth !== programmeDepth + 1) return;
            const field = PROGRAMME_FIELDS[name];
            if (field) {
                if (!programme.seen.has(field)) {
                    programme.seen.add(field);
                    capture(field, field === 'desc' ? DESC_CODE_POINTS : TEXT_CODE_POINTS);
                }
            } else if (name === 'icon' && !programme.seen.has('icon')) {
                programme.seen.add('icon');
                programme.row.iconUrl = attr('src');
            } else if (name === 'rating' && !programme.seen.has('ratingElement')) {
                programme.seen.add('ratingElement');
                ratingDepth = depth;
            }
        } else if (channelDepth >= 0) {
            if (depth !== channelDepth + 1) return;
            if (name === 'display-name' && !channel.nameSeen) {
                channel.nameSeen = true;
                capture('displayName', TEXT_CODE_POINTS);
            } else if (name === 'icon' && !channel.iconSeen) {
                channel.iconSeen = true;
                channel.iconUrl = attr('src');
            }
        } else if (name === 'channel') {
            channelDepth = depth;
            channel = { id: attr('id'), displayName: null, iconUrl: null, nameSeen: false, iconSeen: false };
        } else if (name === 'programme') {
            programmeDepth = depth;
            programme = {
                seen: new Set(),
                startRaw: attr('start'),
                stopRaw: attr('stop'),
                row: { channel: attr('channel'), title: null, desc: null, category: null, iconUrl: null, rating: null, episodeNum: null },
            };
        }
    });
    const onText = (chunk) => {
        if (capturing) text.append(chunk);
    };
    parser.on('text', onText);
    parser.on('cdata', onText);
    parser.on('closetag', () => {
        try {
            if (capturing && depth === captureDepth) {
                const value = text.finish();
                if (capturing === 'displayName') channel.displayName = value;
                else programme.row[capturing] = value;
                capturing = null;
            } else if (depth === ratingDepth) {
                ratingDepth = -1;
            } else if (depth === programmeDepth) {
                programmeDepth = -1;
                finishProgramme();
            } else if (depth === channelDepth) {
                channelDepth = -1;
                finishChannel();
            }
        } finally {
            depth--;
        }
    });
    let failure = null;
    parser.on('error', (error) => {
        failure ??= error;
    });

    function finishChannel() {
        stats.channelsParsed++;
        const { id } = channel;
        if (!id || declared.size >= MAX_CHANNELS || declared.has(id)) return;
        declared.add(id);
        sink.channel(id, channel.displayName ?? id, channel.iconUrl);
    }

    function finishProgramme() {
        stats.programmesParsed++;
        const p = programme;
        programme = null;
        if (p.row.channel === null || !declared.has(p.row.channel)) return;
        const start = parseXmltvTime(p.startRaw);
        const stop = parseXmltvTime(p.stopRaw);
        if (start === null || stop === null || stop < start) return;
        stats.programmesValid++;
        if (stop < keepStopFrom || start > keepStartUntil) return;
        stats.programmesKept++;
        sink.programme({ ...p.row, start, stop });
    }

    try {
        const CHUNK = 64 * 1024;
        for (let i = 0; i < xml.length && !failure; i += CHUNK) parser.write(xml.slice(i, i + CHUNK));
        if (!failure) parser.close();
    } catch (error) {
        failure ??= error;
    }
    if (failure) throw new GuideError('epg_parse_failed', 'XML');
    return stats;
}
