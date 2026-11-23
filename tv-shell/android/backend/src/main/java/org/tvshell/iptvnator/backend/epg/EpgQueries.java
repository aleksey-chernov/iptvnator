package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.tvshell.iptvnator.backend.Json;

/**
 * The read routes over the generations in scope. Keys resolve through {@link EpgChannelIndex};
 * unmatched keys never read programmes. current, window and coverage run one statement per
 * generation per chunk of channel ids on the covering index (rowid, channel and times only)
 * and choose in Java; the chosen rows are then read by rowid. Every statement stays under 900
 * parameters. Each read is a single autocommit statement on the caller's read connection.
 */
final class EpgQueries {

    private final SqlDb db;
    private final List<Long> gens;

    EpgQueries(SqlDb db, List<Long> gens) {
        this.db = db;
        this.gens = gens;
    }

    /** Candidate rows airing at {@code ?}: covering, from (gen, channel_id, start_ms, stop_ms). */
    static String currentSql(int ids) {
        return candidates("rowid, channel_id, start_ms", ids, "start_ms <= ? AND stop_ms >= ?");
    }

    /** Candidate rows overlapping a window: covering. */
    static String windowSql(int ids) {
        return candidates("rowid, channel_id", ids, "start_ms < ? AND stop_ms > ?");
    }

    static String coverageSql(int ids) {
        return candidates("DISTINCT channel_id", ids, "start_ms < ? AND stop_ms > ?");
    }

    private static String candidates(String columns, int ids, String time) {
        StringBuilder sql = new StringBuilder("SELECT ").append(columns).append(" FROM epg_programmes WHERE gen = ? AND channel_id IN (");
        return EpgChannelIndex.placeholders(sql, ids).append(") AND ").append(time).toString();
    }

    Map<String, Object> current(List<String> keys, long nowMs) {
        Map<String, EpgChannelIndex.Match> matches = EpgChannelIndex.resolve(db, keys, gens);
        Map<String, long[]> best = new HashMap<String, long[]>();
        for (Map.Entry<Long, List<String>> group : idsByGen(matches).entrySet()) {
            for (List<String> chunk : chunks(group.getValue(), SqlDb.MAX_PARAMS - 3)) {
                Object[] args = args(group.getKey(), chunk, Long.valueOf(nowMs), Long.valueOf(nowMs));
                try (SqlDb.Rows rows = db.query(currentSql(chunk.size()), args)) {
                    while (rows.next()) {
                        String slot = group.getKey() + "\n" + rows.getString(1);
                        long rowid = rows.getLong(0);
                        long start = rows.getLong(2);
                        long[] seen = best.get(slot);
                        if (seen == null || start < seen[1] || (start == seen[1] && rowid < seen[0])) {
                            best.put(slot, new long[] { rowid, start });
                        }
                    }
                }
            }
        }
        List<Long> rowids = new ArrayList<Long>();
        for (long[] row : best.values()) rowids.add(Long.valueOf(row[0]));
        Map<Long, EpgPrograms.Row> programs = EpgPrograms.byRowid(db, rowids);
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        for (String key : keys) {
            EpgChannelIndex.Match match = matches.get(key);
            long[] chosen = match == null ? null : best.get(match.gen + "\n" + match.id);
            EpgPrograms.Row row = chosen == null ? null : programs.get(Long.valueOf(chosen[0]));
            // A rowid read in a second statement must still be that channel's row.
            boolean same = row != null && row.gen == match.gen && match.id.equals(row.channel);
            out.put(key, same ? row.toJson() : null);
        }
        return out;
    }

    Map<String, Object> metadata(List<String> keys) {
        Map<String, EpgChannelIndex.Match> matches = EpgChannelIndex.resolve(db, keys, gens);
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        for (String key : keys) {
            EpgChannelIndex.Match match = matches.get(key);
            if (match == null) {
                out.put(key, null);
                continue;
            }
            Map<String, Object> channel = Json.object();
            channel.put("id", match.id);
            channel.put("displayName", match.displayName);
            channel.put("iconUrl", match.iconUrl);
            out.put(key, channel);
        }
        return out;
    }

    Map<String, Object> window(List<String> keys, long fromMs, long toMs) {
        Map<String, EpgChannelIndex.Match> matches = EpgChannelIndex.resolve(db, keys, gens);
        List<Long> rowids = new ArrayList<Long>();
        for (Map.Entry<Long, List<String>> group : idsByGen(matches).entrySet()) {
            for (List<String> chunk : chunks(group.getValue(), SqlDb.MAX_PARAMS - 3)) {
                Object[] args = args(group.getKey(), chunk, Long.valueOf(toMs), Long.valueOf(fromMs));
                try (SqlDb.Rows rows = db.query(windowSql(chunk.size()), args)) {
                    while (rows.next()) rowids.add(Long.valueOf(rows.getLong(0)));
                }
            }
        }
        Map<String, List<EpgPrograms.Row>> byChannel = EpgPrograms.groupByChannel(EpgPrograms.byRowid(db, rowids));
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        for (String key : keys) {
            EpgChannelIndex.Match match = matches.get(key);
            List<EpgPrograms.Row> rows = match == null ? null : byChannel.get(match.gen + "\n" + match.id);
            out.put(key, rows == null ? new ArrayList<Object>() : EpgPrograms.dedupeByStartAndTitle(rows));
        }
        return out;
    }

    List<String> coverage(List<String> keys, long fromMs, long toMs) {
        Map<String, EpgChannelIndex.Match> matches = EpgChannelIndex.resolve(db, keys, gens);
        Set<String> covered = new HashSet<String>();
        for (Map.Entry<Long, List<String>> group : idsByGen(matches).entrySet()) {
            for (List<String> chunk : chunks(group.getValue(), SqlDb.MAX_PARAMS - 3)) {
                Object[] args = args(group.getKey(), chunk, Long.valueOf(toMs), Long.valueOf(fromMs));
                try (SqlDb.Rows rows = db.query(coverageSql(chunk.size()), args)) {
                    while (rows.next()) covered.add(group.getKey() + "\n" + rows.getString(0));
                }
            }
        }
        List<String> out = new ArrayList<String>();
        for (String key : keys) {
            EpgChannelIndex.Match match = matches.get(key);
            if (match != null && covered.contains(match.gen + "\n" + match.id)) out.add(key);
        }
        return out;
    }

    List<Object> channelPrograms(String key, long nowMs) {
        List<String> keys = new ArrayList<String>();
        keys.add(key);
        EpgChannelIndex.Match match = EpgChannelIndex.resolve(db, keys, gens).get(key);
        if (match == null) return new ArrayList<Object>();
        return EpgPrograms.schedule(db, match.gen, match.id, nowMs);
    }

    /** title, desc or category LIKE %term% (ASCII case-insensitive), wildcards escaped; by start, then older import, then document order. */
    List<Object> search(String term, int limit) {
        List<Object> out = new ArrayList<Object>();
        if (gens.isEmpty() || term.isEmpty()) return out;
        String pattern = "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%";
        StringBuilder sql = new StringBuilder("SELECT ").append(EpgPrograms.columns("p."))
            .append(", c.display_name FROM epg_programmes p LEFT JOIN epg_channels c ON c.gen = p.gen AND c.id = p.channel_id")
            .append(" WHERE p.gen IN (");
        EpgChannelIndex.placeholders(sql, gens.size()).append(") AND (p.title LIKE ? ESCAPE '\\'")
            .append(" OR p.description LIKE ? ESCAPE '\\' OR p.category LIKE ? ESCAPE '\\')")
            .append(" ORDER BY p.start_ms, p.gen, p.rowid LIMIT ").append(limit);
        Object[] args = new Object[gens.size() + 3];
        for (int i = 0; i < gens.size(); i++) args[i] = gens.get(i);
        args[gens.size()] = pattern;
        args[gens.size() + 1] = pattern;
        args[gens.size() + 2] = pattern;
        try (SqlDb.Rows rows = db.query(sql.toString(), args)) {
            while (rows.next()) {
                Map<String, Object> program = EpgPrograms.program(rows);
                program.put("channelName", rows.getString(EpgPrograms.COLUMN_COUNT));
                out.add(program);
            }
        }
        return out;
    }

    private static Map<Long, List<String>> idsByGen(Map<String, EpgChannelIndex.Match> matches) {
        Map<Long, List<String>> out = new LinkedHashMap<Long, List<String>>();
        Set<String> seen = new HashSet<String>();
        for (EpgChannelIndex.Match match : matches.values()) {
            if (!seen.add(match.gen + "\n" + match.id)) continue;
            List<String> ids = out.get(Long.valueOf(match.gen));
            if (ids == null) out.put(Long.valueOf(match.gen), ids = new ArrayList<String>());
            ids.add(match.id);
        }
        return out;
    }

    static <T> List<List<T>> chunks(List<T> items, int size) {
        List<List<T>> out = new ArrayList<List<T>>();
        for (int from = 0; from < items.size(); from += size) out.add(items.subList(from, Math.min(items.size(), from + size)));
        return out;
    }

    private static Object[] args(Long gen, List<String> ids, Long first, Long second) {
        Object[] args = new Object[ids.size() + 3];
        args[0] = gen;
        for (int i = 0; i < ids.size(); i++) args[i + 1] = ids.get(i);
        args[ids.size() + 1] = first;
        args[ids.size() + 2] = second;
        return args;
    }
}
