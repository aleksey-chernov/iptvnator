/**
 * Stored guides and the read routes of the Node reference EPG backend, the same answers as the
 * Java backend (EpgChannelIndex, EpgQueries, EpgPrograms) without SQL. A generation is one
 * published import: its channels and programmes in document order, `rowid` numbering every row
 * across generations as SQLite's would.
 */
export const UNKNOWN_TITLE = 'Unknown';
export const LIMITS = {
    importUrls: 20, sources: 20, retainUrls: 100,
    currentKeys: 500, metadataKeys: 500, windowKeys: 100, coverageKeys: 2000,
    channelPrograms: 500, channelProgramsPast: 250, searchLimit: 50,
    bodyBytes: 256 * 1024, freshHours: 12,
};

let nextRowid = 1;
const STEPS = ['id', 'idLower', 'displayName', 'nameLower'];

/** An empty generation that an import fills through `channel` and `programme`. */
export function newGeneration(gen) {
    const index = Object.fromEntries(STEPS.map((step) => [step, new Map()]));
    const channels = new Map();
    const programmes = [];
    let bytes = 0;
    const first = (map, value, channel) => {
        if (!map.has(value)) map.set(value, channel);
    };
    return {
        gen,
        channels,
        programmes,
        get bytes() {
            return bytes;
        },
        channel(id, displayName, iconUrl) {
            const channel = { rowid: nextRowid++, id, displayName, iconUrl, programmes: [] };
            channels.set(id, channel);
            first(index.id, id, channel);
            first(index.idLower, id.toLowerCase(), channel);
            first(index.displayName, displayName, channel);
            first(index.nameLower, displayName.toLowerCase(), channel);
            bytes += 64 + 2 * (id.length + displayName.length) + (iconUrl?.length ?? 0);
        },
        programme(p) {
            const row = { ...p, rowid: nextRowid++, gen, title: p.title ?? UNKNOWN_TITLE };
            channels.get(p.channel).programmes.push(row);
            programmes.push(row);
            bytes += 64 + row.title.length + (row.desc?.length ?? 0) + (row.category?.length ?? 0) + (row.iconUrl?.length ?? 0);
        },
        index,
    };
}

/** EpgProgram: ISO UTC with milliseconds, channel = XMLTV id, every optional field present. */
export function programJson(row) {
    return {
        start: new Date(row.start).toISOString(),
        stop: new Date(row.stop).toISOString(),
        channel: row.channel,
        title: row.title,
        desc: row.desc,
        category: row.category,
        iconUrl: row.iconUrl,
        rating: row.rating,
        episodeNum: row.episodeNum,
    };
}

const byStart = (a, b) => a.start - b.start || a.rowid - b.rowid;

/** A-Z only, SQLite LIKE's case folding. */
function foldAscii(value) {
    return value.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/**
 * Reads over `generations` in scope order (first wins a tie between sources). Keys resolve with
 * desktop's ladder: exact id, lowercase id, exact first display-name, lowercase display-name;
 * an earlier step wins over a better source, then the first source in scope, then the channel
 * first in the document. Programmes come from the matched channel only.
 */
export function createQueries(generations) {
    function resolve(keys) {
        const result = new Map();
        if (!generations.length) return result;
        let pending = keys;
        for (let step = 0; step < STEPS.length && pending.length; step++) {
            const lower = step % 2 === 1;
            const still = [];
            for (const key of pending) {
                const value = lower ? key.toLowerCase() : key;
                let match = null;
                for (const generation of generations) {
                    match = generation.index[STEPS[step]].get(value) ?? null;
                    if (match) break;
                }
                if (match) result.set(key, match);
                else still.push(key);
            }
            pending = still;
        }
        return result;
    }

    function current(keys, nowMs) {
        const matches = resolve(keys);
        const out = {};
        for (const key of keys) {
            let best = null;
            for (const row of matches.get(key)?.programmes ?? []) {
                if (row.start <= nowMs && row.stop >= nowMs && (!best || row.start < best.start)) best = row;
            }
            out[key] = best ? programJson(best) : null;
        }
        return out;
    }

    function metadata(keys) {
        const matches = resolve(keys);
        const out = {};
        for (const key of keys) {
            const match = matches.get(key);
            out[key] = match ? { id: match.id, displayName: match.displayName, iconUrl: match.iconUrl } : null;
        }
        return out;
    }

    const overlapping = (channel, fromMs, toMs) =>
        (channel?.programmes ?? []).filter((row) => row.start < toMs && row.stop > fromMs);

    function window(keys, fromMs, toMs) {
        const matches = resolve(keys);
        const out = {};
        for (const key of keys) {
            const seen = new Set();
            out[key] = overlapping(matches.get(key), fromMs, toMs).sort(byStart)
                .filter((row) => !seen.has(`${row.start}|${row.title}`) && seen.add(`${row.start}|${row.title}`))
                .map(programJson);
        }
        return out;
    }

    function coverage(keys, fromMs, toMs) {
        const matches = resolve(keys);
        return keys.filter((key) => overlapping(matches.get(key), fromMs, toMs).length > 0);
    }

    /** desktop's selectChannelScheduleWindow (EpgPrograms.schedule). */
    function channelPrograms(key, nowMs) {
        const match = resolve([key]).get(key);
        if (!match) return [];
        const slots = [];
        const maxStop = new Map();
        for (const row of [...match.programmes].sort(byStart)) {
            const slot = `${row.start}|${row.title}`;
            const stop = maxStop.get(slot);
            if (stop === undefined) slots.push(row);
            if (stop === undefined || row.stop > stop) maxStop.set(slot, row.stop);
        }
        const upcoming = [];
        const past = [];
        for (const slot of slots) (maxStop.get(`${slot.start}|${slot.title}`) < nowMs ? past : upcoming).push(slot);
        const limit = LIMITS.channelPrograms;
        const pastLimit = limit - Math.min(upcoming.length, LIMITS.channelProgramsPast);
        const pastKept = Math.min(past.length, pastLimit);
        const upcomingKept = Math.min(upcoming.length, limit - pastKept);
        return [...past.slice(past.length - pastKept), ...upcoming.slice(0, upcomingKept)].sort(byStart).map(programJson);
    }

    /** title, desc or category contain the term (A-Z folded); by start, older import, document order. */
    function search(term, limit) {
        if (!generations.length || !term) return [];
        const needle = foldAscii(term);
        const contains = (value) => value !== null && foldAscii(value).includes(needle);
        const hits = [];
        for (const generation of generations) {
            for (const row of generation.programmes) {
                if (contains(row.title) || contains(row.desc) || contains(row.category)) hits.push(row);
            }
        }
        hits.sort((a, b) => a.start - b.start || a.gen - b.gen || a.rowid - b.rowid);
        return hits.slice(0, limit).map((row) => ({
            ...programJson(row),
            channelName: generations.find((g) => g.gen === row.gen)?.channels.get(row.channel)?.displayName ?? null,
        }));
    }

    return { current, metadata, window, coverage, channelPrograms, search };
}
