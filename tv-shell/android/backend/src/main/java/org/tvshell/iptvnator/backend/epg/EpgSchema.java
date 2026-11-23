package org.tvshell.iptvnator.backend.epg;

/**
 * The EPG database layout, versioned with {@code PRAGMA user_version}.
 *
 * Android's SQLite is built with auto_vacuum FULL and secure_delete: every chunked delete of
 * an old generation would then relocate the pages just inserted and zero-fill the freed ones.
 * A new file therefore gets auto_vacuum NONE before its first table. Opening with
 * ENABLE_WRITE_AHEAD_LOGGING already writes the file header, which fixes auto_vacuum, so the
 * empty file is vacuumed once to apply NONE. secure_delete is a per-connection setting and is
 * turned off before every delete phase ({@link #beforeDelete}).
 *
 * The data is a cache of re-downloadable guides: a file written by a newer schema version
 * (after a downgrade) is emptied and rebuilt rather than misread.
 */
final class EpgSchema {

    static final int VERSION = 1;

    private static final String[] TABLES = { "epg_sources", "epg_settings", "epg_channels", "epg_programmes" };

    private static final String[] DDL = {
        "CREATE TABLE IF NOT EXISTS epg_sources(url TEXT PRIMARY KEY, seq INTEGER, active_gen INTEGER,"
            + " importing_gen INTEGER, generation INTEGER, last_requested_at INTEGER, last_attempt_at INTEGER,"
            + " last_success_at INTEGER, channels INTEGER, programmes INTEGER, error_code TEXT, error_host TEXT)",
        "CREATE TABLE IF NOT EXISTS epg_settings(key TEXT PRIMARY KEY, value TEXT)",
        "CREATE TABLE IF NOT EXISTS epg_channels(gen INTEGER, id TEXT, id_lower TEXT, display_name TEXT,"
            + " name_lower TEXT, icon_url TEXT)",
        "CREATE INDEX IF NOT EXISTS epg_channels_id ON epg_channels(gen, id)",
        "CREATE INDEX IF NOT EXISTS epg_channels_id_lower ON epg_channels(gen, id_lower)",
        "CREATE INDEX IF NOT EXISTS epg_channels_name ON epg_channels(gen, display_name)",
        "CREATE INDEX IF NOT EXISTS epg_channels_name_lower ON epg_channels(gen, name_lower)",
        "CREATE TABLE IF NOT EXISTS epg_programmes(gen INTEGER, channel_id TEXT, start_ms INTEGER, stop_ms INTEGER,"
            + " title TEXT, description TEXT, category TEXT, icon_url TEXT, rating TEXT, episode_num TEXT)",
        // Covering for current/window/coverage: the airing test reads stop_ms from the index.
        "CREATE INDEX IF NOT EXISTS epg_programmes_lookup ON epg_programmes(gen, channel_id, start_ms, stop_ms)",
    };

    private EpgSchema() {
    }

    /** Brings the open database to {@link #VERSION}; safe to repeat on every start. */
    static void migrate(final SqlDb db) {
        int version = intOf(db.pragma("PRAGMA user_version"));
        if (version == VERSION) return;
        if (version > VERSION) {
            db.transaction(new Runnable() {
                @Override
                public void run() {
                    for (String table : TABLES) db.exec("DROP TABLE IF EXISTS " + table);
                }
            });
        }
        if (!hasEpgTables(db)) {
            db.pragma("PRAGMA auto_vacuum = NONE");
            if (intOf(db.pragma("PRAGMA auto_vacuum")) != 0) db.exec("VACUUM");
        }
        db.transaction(new Runnable() {
            @Override
            public void run() {
                for (String ddl : DDL) db.exec(ddl);
                db.exec("PRAGMA user_version = " + VERSION);
            }
        });
    }

    /** Before a delete phase: no zero-filling of freed pages (Android's default). */
    static void beforeDelete(SqlDb db) {
        db.pragma("PRAGMA secure_delete = OFF");
    }

    /** Only this store's tables count: Android may have created android_metadata at open. */
    private static boolean hasEpgTables(SqlDb db) {
        try (SqlDb.Rows rows = db.query("SELECT count(*) FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 4) = 'epg_'")) {
            return rows.next() && rows.getLong(0) > 0;
        }
    }

    static int intOf(String value) {
        if (value == null) return 0;
        try {
            return Integer.parseInt(value.trim());
        } catch (NumberFormatException e) {
            return 0;
        }
    }
}
