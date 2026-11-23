package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.tvshell.iptvnator.backend.Json;

/** Programme rows: reading, the EpgProgram JSON shape, and the per-channel schedule window. */
final class EpgPrograms {

    static final int COLUMN_COUNT = 11;

    /** One stored programme. */
    static final class Row {
        long rowid;
        long gen;
        String channel;
        long start;
        long stop;
        String title;
        String desc;
        String category;
        String iconUrl;
        String rating;
        String episodeNum;

        /** EpgProgram: ISO UTC times with milliseconds, channel = XMLTV id. */
        Map<String, Object> toJson() {
            Map<String, Object> out = Json.object();
            out.put("start", XmltvTime.iso(start));
            out.put("stop", XmltvTime.iso(stop));
            out.put("channel", channel);
            out.put("title", title == null ? GuideBatch.UNKNOWN_TITLE : title);
            out.put("desc", desc);
            out.put("category", category);
            out.put("iconUrl", iconUrl);
            out.put("rating", rating);
            out.put("episodeNum", episodeNum);
            return out;
        }
    }

    private static final Comparator<Row> BY_START = new Comparator<Row>() {
        @Override
        public int compare(Row a, Row b) {
            if (a.start != b.start) return a.start < b.start ? -1 : 1;
            return Long.compare(a.rowid, b.rowid);
        }
    };

    private EpgPrograms() {
    }

    static String columns(String prefix) {
        return prefix + "rowid, " + prefix + "gen, " + prefix + "channel_id, " + prefix + "start_ms, " + prefix + "stop_ms, "
            + prefix + "title, " + prefix + "description, " + prefix + "category, " + prefix + "icon_url, "
            + prefix + "rating, " + prefix + "episode_num";
    }

    static Row row(SqlDb.Rows rows) {
        Row row = new Row();
        row.rowid = rows.getLong(0);
        row.gen = rows.getLong(1);
        row.channel = rows.getString(2);
        row.start = rows.getLong(3);
        row.stop = rows.getLong(4);
        row.title = rows.getString(5);
        row.desc = rows.getString(6);
        row.category = rows.getString(7);
        row.iconUrl = rows.getString(8);
        row.rating = rows.getString(9);
        row.episodeNum = rows.getString(10);
        return row;
    }

    static Map<String, Object> program(SqlDb.Rows rows) {
        return row(rows).toJson();
    }

    /** Rows by rowid, read in chunks under the parameter limit. */
    static Map<Long, Row> byRowid(SqlDb db, List<Long> rowids) {
        Map<Long, Row> out = new LinkedHashMap<Long, Row>();
        for (List<Long> chunk : EpgQueries.chunks(rowids, SqlDb.MAX_PARAMS)) {
            StringBuilder sql = new StringBuilder("SELECT ").append(columns("")).append(" FROM epg_programmes WHERE rowid IN (");
            EpgChannelIndex.placeholders(sql, chunk.size()).append(')');
            try (SqlDb.Rows rows = db.query(sql.toString(), chunk.toArray())) {
                while (rows.next()) {
                    Row row = row(rows);
                    out.put(Long.valueOf(row.rowid), row);
                }
            }
        }
        return out;
    }

    /** Rows grouped by generation and channel id ({@code gen + "\n" + id}). */
    static Map<String, List<Row>> groupByChannel(Map<Long, Row> rows) {
        Map<String, List<Row>> out = new LinkedHashMap<String, List<Row>>();
        for (Row row : rows.values()) {
            String key = row.gen + "\n" + row.channel;
            List<Row> list = out.get(key);
            if (list == null) out.put(key, list = new ArrayList<Row>());
            list.add(row);
        }
        return out;
    }

    /** Ascending by start (then document order), the first of each start|title kept. */
    static List<Object> dedupeByStartAndTitle(List<Row> rows) {
        List<Row> sorted = new ArrayList<Row>(rows);
        Collections.sort(sorted, BY_START);
        List<Object> out = new ArrayList<Object>();
        Set<String> seen = new HashSet<String>();
        for (Row row : sorted) {
            if (seen.add(row.start + "|" + row.title)) out.add(row.toJson());
        }
        return out;
    }

    /**
     * The schedule panel's rows (desktop's selectChannelScheduleWindow): slots by (start, title),
     * a slot ended when its latest stop is before now. upcoming ascending, past most recent first;
     * pastLimit = 500 - min(|upcoming|, 250), pastKept = min(|past|, pastLimit),
     * upcomingKept = 500 - pastKept; answered ascending by start.
     */
    static List<Object> schedule(SqlDb db, long gen, String channelId, long nowMs) {
        List<Row> slots = new ArrayList<Row>();
        Map<String, Long> maxStop = new LinkedHashMap<String, Long>();
        try (SqlDb.Rows rows = db.query("SELECT " + columns("") + " FROM epg_programmes WHERE gen = ? AND channel_id = ?"
            + " ORDER BY start_ms, rowid", Long.valueOf(gen), channelId)) {
            while (rows.next()) {
                Row row = row(rows);
                String slot = row.start + "|" + row.title;
                Long stop = maxStop.get(slot);
                if (stop == null) slots.add(row);
                if (stop == null || row.stop > stop.longValue()) maxStop.put(slot, Long.valueOf(row.stop));
            }
        }
        List<Row> upcoming = new ArrayList<Row>();
        List<Row> past = new ArrayList<Row>();
        for (Row slot : slots) {
            if (maxStop.get(slot.start + "|" + slot.title).longValue() < nowMs) past.add(slot);
            else upcoming.add(slot);
        }
        int limit = EpgContract.CHANNEL_PROGRAMS;
        int pastLimit = limit - Math.min(upcoming.size(), EpgContract.CHANNEL_PROGRAMS_PAST);
        int pastKept = Math.min(past.size(), pastLimit);
        int upcomingKept = Math.min(upcoming.size(), limit - pastKept);
        List<Row> kept = new ArrayList<Row>(past.subList(past.size() - pastKept, past.size()));
        kept.addAll(upcoming.subList(0, upcomingKept));
        Collections.sort(kept, BY_START);
        List<Object> out = new ArrayList<Object>();
        for (Row row : kept) out.add(row.toJson());
        return out;
    }
}
