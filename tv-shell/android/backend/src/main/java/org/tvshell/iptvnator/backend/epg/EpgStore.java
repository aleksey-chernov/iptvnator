package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.List;
import java.util.TreeSet;

import org.tvshell.iptvnator.backend.Json;

/**
 * The EPG store's metadata on disk ({@code epg_sources}, {@code epg_settings}) and the deletion
 * of whole generations. Metadata is small (at most a few dozen rows), so every save writes the
 * whole snapshot in one short transaction. Executor thread only, except the reads.
 */
final class EpgStore {

    static final int DELETE_CHUNK = 5000;

    /** Everything persisted besides the guide rows. */
    static final class Snapshot {
        boolean enabled = true;
        long revision;
        long nextGen = 1;
        List<String> retained = new ArrayList<String>();
        List<EpgSource> sources = new ArrayList<EpgSource>();
    }

    private EpgStore() {
    }

    static Snapshot load(SqlDb db) {
        Snapshot s = new Snapshot();
        try (SqlDb.Rows rows = db.query("SELECT key, value FROM epg_settings")) {
            while (rows.next()) {
                String key = rows.getString(0);
                String value = rows.getString(1);
                if (value == null) continue;
                if (key.equals("enabled")) s.enabled = !value.equals("false");
                else if (key.equals("revision")) s.revision = longOf(value);
                else if (key.equals("next_gen")) s.nextGen = Math.max(1, longOf(value));
                else if (key.equals("retained")) s.retained = stringsOf(value);
            }
        }
        try (SqlDb.Rows rows = db.query("SELECT url, seq, active_gen, importing_gen, generation, last_requested_at,"
            + " last_attempt_at, last_success_at, channels, programmes, error_code, error_host FROM epg_sources ORDER BY seq")) {
            while (rows.next()) {
                EpgSource source = new EpgSource(rows.getString(0));
                source.seq = rows.getLong(1);
                source.activeGen = rows.getLong(2);
                source.importingGen = rows.getLong(3);
                source.generation = rows.getLong(4);
                source.lastRequestedAt = rows.getLong(5);
                source.lastAttemptAt = rows.getLong(6);
                source.lastSuccessAt = rows.getLong(7);
                source.channels = (int) rows.getLong(8);
                source.programmes = (int) rows.getLong(9);
                source.errorCode = rows.getString(10);
                source.errorHost = rows.getString(11);
                source.state = source.errorCode == null ? EpgSource.IDLE : EpgSource.ERROR;
                s.sources.add(source);
            }
        }
        return s;
    }

    static void save(final SqlDb db, final Snapshot s) {
        db.transaction(new Runnable() {
            @Override
            public void run() {
                db.exec("DELETE FROM epg_sources");
                for (EpgSource x : s.sources) {
                    db.exec("INSERT INTO epg_sources(url, seq, active_gen, importing_gen, generation, last_requested_at,"
                        + " last_attempt_at, last_success_at, channels, programmes, error_code, error_host)"
                        + " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        x.url, Long.valueOf(x.seq), gen(x.activeGen), gen(x.importingGen), Long.valueOf(x.generation),
                        time(x.lastRequestedAt), time(x.lastAttemptAt), time(x.lastSuccessAt),
                        Long.valueOf(x.channels), Long.valueOf(x.programmes), x.errorCode, x.errorHost);
                }
                setting(db, "enabled", s.enabled ? "true" : "false");
                setting(db, "revision", Long.toString(s.revision));
                setting(db, "next_gen", Long.toString(s.nextGen));
                setting(db, "retained", Json.write(s.retained));
            }
        });
    }

    private static void setting(SqlDb db, String key, String value) {
        db.exec("INSERT OR REPLACE INTO epg_settings(key, value) VALUES (?, ?)", key, value);
    }

    /** Every generation with rows, found by index seeks (one per generation), not a scan. */
    static TreeSet<Long> storedGenerations(SqlDb db) {
        TreeSet<Long> gens = new TreeSet<Long>();
        for (String table : new String[] { "epg_programmes", "epg_channels" }) {
            long after = 0;
            while (true) {
                try (SqlDb.Rows rows = db.query("SELECT gen FROM " + table + " WHERE gen > ? ORDER BY gen LIMIT 1", Long.valueOf(after))) {
                    if (!rows.next()) break;
                    after = rows.getLong(0);
                }
                gens.add(Long.valueOf(after));
            }
        }
        return gens;
    }

    /**
     * Deletes one generation's rows in chunks, each its own short write, so readers never wait
     * on one long delete. {@code checkStop} (may be null) throws to stop early; the rows left are
     * deleted by the next start's cleanup.
     */
    static void deleteGeneration(SqlDb db, long gen, Runnable checkStop) {
        if (gen <= 0) return;
        EpgSchema.beforeDelete(db);
        for (String table : new String[] { "epg_programmes", "epg_channels" }) {
            SqlDb.Stmt delete = db.prepare("DELETE FROM " + table + " WHERE rowid IN (SELECT rowid FROM " + table
                + " WHERE gen = ? LIMIT " + DELETE_CHUNK + ")");
            try {
                while (true) {
                    if (checkStop != null) checkStop.run();
                    delete.bind(1, Long.valueOf(gen));
                    if (delete.execute() == 0) break;
                }
            } finally {
                delete.close();
            }
        }
    }

    /** {@code page_count * page_size}. */
    static long databaseBytes(SqlDb db) {
        long pages;
        long size;
        try (SqlDb.Rows rows = db.query("PRAGMA page_count")) {
            pages = rows.next() ? rows.getLong(0) : 0;
        }
        try (SqlDb.Rows rows = db.query("PRAGMA page_size")) {
            size = rows.next() ? rows.getLong(0) : 0;
        }
        return pages * size;
    }

    private static Long gen(long value) {
        return value > 0 ? Long.valueOf(value) : null;
    }

    private static Long time(long value) {
        return value != 0 ? Long.valueOf(value) : null;
    }

    private static long longOf(String value) {
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    @SuppressWarnings("unchecked")
    private static List<String> stringsOf(String json) {
        List<String> out = new ArrayList<String>();
        try {
            Object parsed = Json.parse(json);
            if (parsed instanceof List) {
                for (Object item : (List<Object>) parsed) if (item instanceof String) out.add((String) item);
            }
        } catch (RuntimeException ignored) {
            // an unreadable list is an empty one
        }
        return out;
    }
}
