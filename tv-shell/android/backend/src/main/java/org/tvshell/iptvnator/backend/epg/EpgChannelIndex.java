package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Resolves playlist keys (tvg-id, else tvg-name, else name, trimmed) to XMLTV channels with
 * desktop's ladder: exact id, then lowercase id, then exact first display-name, then lowercase
 * display-name (Locale.ROOT, a superset of desktop's ASCII NOCASE). A better step wins over a
 * better source; within a step the first generation in scope order wins, then the channel
 * first in the document. Each step is one statement per chunk of keys, under 900 parameters.
 */
final class EpgChannelIndex {

    private static final String[] COLUMNS = { "id", "id_lower", "display_name", "name_lower" };

    /** A matched channel. */
    static final class Match {
        final long gen;
        final String id;
        final String displayName;
        final String iconUrl;
        final int rank;
        final long rowid;

        Match(long gen, String id, String displayName, String iconUrl, int rank, long rowid) {
            this.gen = gen;
            this.id = id;
            this.displayName = displayName;
            this.iconUrl = iconUrl;
            this.rank = rank;
            this.rowid = rowid;
        }

        boolean beats(Match other) {
            return other == null || rank < other.rank || (rank == other.rank && rowid < other.rowid);
        }
    }

    private EpgChannelIndex() {
    }

    /** Matches for the keys that resolve; unmatched keys are absent. */
    static Map<String, Match> resolve(SqlDb db, List<String> keys, List<Long> gens) {
        Map<String, Match> result = new LinkedHashMap<String, Match>();
        if (keys.isEmpty() || gens.isEmpty()) return result;
        List<String> pending = new ArrayList<String>(keys);
        for (int step = 0; step < COLUMNS.length && !pending.isEmpty(); step++) {
            boolean lower = step % 2 == 1;
            Map<String, List<String>> byValue = new LinkedHashMap<String, List<String>>();
            for (String key : pending) {
                String value = lower ? key.toLowerCase(Locale.ROOT) : key;
                List<String> sharing = byValue.get(value);
                if (sharing == null) byValue.put(value, sharing = new ArrayList<String>());
                sharing.add(key);
            }
            Map<String, Match> found = new LinkedHashMap<String, Match>();
            List<String> values = new ArrayList<String>(byValue.keySet());
            int chunk = SqlDb.MAX_PARAMS - gens.size();
            for (int from = 0; from < values.size(); from += chunk) {
                List<String> part = values.subList(from, Math.min(values.size(), from + chunk));
                readStep(db, COLUMNS[step], gens, part, found);
            }
            List<String> still = new ArrayList<String>();
            for (String key : pending) {
                Match match = found.get(lower ? key.toLowerCase(Locale.ROOT) : key);
                if (match != null) result.put(key, match);
                else still.add(key);
            }
            pending = still;
        }
        return result;
    }

    private static void readStep(SqlDb db, String column, List<Long> gens, List<String> values, Map<String, Match> found) {
        StringBuilder sql = new StringBuilder("SELECT gen, id, display_name, icon_url, ").append(column)
            .append(", rowid FROM epg_channels WHERE gen IN (");
        placeholders(sql, gens.size()).append(") AND ").append(column).append(" IN (");
        placeholders(sql, values.size()).append(')');
        Object[] args = new Object[gens.size() + values.size()];
        for (int i = 0; i < gens.size(); i++) args[i] = gens.get(i);
        for (int i = 0; i < values.size(); i++) args[gens.size() + i] = values.get(i);
        try (SqlDb.Rows rows = db.query(sql.toString(), args)) {
            while (rows.next()) {
                long gen = rows.getLong(0);
                Match match = new Match(gen, rows.getString(1), rows.getString(2), rows.getString(3),
                    gens.indexOf(Long.valueOf(gen)), rows.getLong(5));
                String value = rows.getString(4);
                if (match.beats(found.get(value))) found.put(value, match);
            }
        }
    }

    static StringBuilder placeholders(StringBuilder sql, int count) {
        for (int i = 0; i < count; i++) sql.append(i == 0 ? "?" : ", ?");
        return sql;
    }
}
