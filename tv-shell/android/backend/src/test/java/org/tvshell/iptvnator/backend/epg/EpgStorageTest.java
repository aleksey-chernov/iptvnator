package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

import java.io.File;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.tvshell.iptvnator.backend.TestMain;

/** JdbcSqlDb keeps Android's limits; EpgSchema undoes Android's build defaults. */
public class EpgStorageTest {

    private static String placeholders(int n) {
        StringBuilder sql = new StringBuilder();
        for (int i = 0; i < n; i++) sql.append(i == 0 ? "?" : ",?");
        return sql.toString();
    }

    public void testMoreThan999PlaceholdersThrowLikeAndroid() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("params");
        Object[] args = new Object[999];
        for (int i = 0; i < args.length; i++) args[i] = "k" + i;
        try (SqlDb.Rows rows = db.query("SELECT count(*) FROM epg_channels WHERE id IN (" + placeholders(999) + ")", args)) {
            assertTrue("999 is allowed", rows.next());
        }
        try {
            db.query("SELECT count(*) FROM epg_channels WHERE id IN (" + placeholders(1000) + ")", new Object[1000]);
            throw new TestMain.AssertionFailed("1000 placeholders must fail");
        } catch (SqlDb.SqlException expected) {
            assertTrue("message", expected.getMessage().contains("too many SQL variables"));
        }
        db.close();
    }

    public void testAndroidDefaultsEndWithAutoVacuumNoneAndSecureDeleteOff() throws Exception {
        File file = new File(EpgTestSupport.tempDir("vacuum"), "epg.db");
        JdbcSqlDb db = new JdbcSqlDb(file);
        assertEquals("opened with Android's auto_vacuum FULL", "1", db.pragma("PRAGMA auto_vacuum"));
        assertEquals("and secure_delete", "1", db.pragma("PRAGMA secure_delete"));
        assertEquals("WAL", "wal", db.pragma("PRAGMA journal_mode"));
        EpgSchema.migrate(db);
        assertEquals("auto_vacuum NONE", "0", db.pragma("PRAGMA auto_vacuum"));
        assertEquals("still WAL", "wal", db.pragma("PRAGMA journal_mode"));
        assertEquals("user_version", String.valueOf(EpgSchema.VERSION), db.pragma("PRAGMA user_version"));
        EpgSchema.beforeDelete(db);
        assertEquals("secure_delete off before deletes", "0", db.pragma("PRAGMA secure_delete"));
        db.close();
        JdbcSqlDb reopened = new JdbcSqlDb(file);
        EpgSchema.migrate(reopened);
        assertEquals("kept across opens", "0", reopened.pragma("PRAGMA auto_vacuum"));
        reopened.close();
    }

    public void testAutoVacuumNoneEvenAfterAndroidCreatedItsMetadataTable() throws Exception {
        JdbcSqlDb db = new JdbcSqlDb(new File(EpgTestSupport.tempDir("metadata"), "epg.db"));
        // What SQLiteDatabase does at open without NO_LOCALIZED_COLLATORS, before EpgSchema runs.
        db.exec("CREATE TABLE IF NOT EXISTS android_metadata (locale TEXT)");
        EpgSchema.migrate(db);
        assertEquals("auto_vacuum NONE", "0", db.pragma("PRAGMA auto_vacuum"));
        assertEquals("user_version", String.valueOf(EpgSchema.VERSION), db.pragma("PRAGMA user_version"));
        db.close();
    }

    public void testMigrateIsRepeatableAndRebuildsANewerFile() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("migrate");
        db.exec("INSERT INTO epg_settings(key, value) VALUES ('revision', '7')");
        EpgSchema.migrate(db);
        try (SqlDb.Rows rows = db.query("SELECT value FROM epg_settings WHERE key = 'revision'")) {
            assertTrue("data kept on a repeated start", rows.next() && "7".equals(rows.getString(0)));
        }
        String[] indexes = { "epg_channels_id", "epg_channels_id_lower", "epg_channels_name", "epg_channels_name_lower", "epg_programmes_lookup" };
        for (String index : indexes) {
            try (SqlDb.Rows rows = db.query("SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?", index)) {
                assertTrue("index " + index, rows.next() && rows.getLong(0) == 1);
            }
        }
        db.exec("PRAGMA user_version = 99");
        EpgSchema.migrate(db);
        assertEquals("rebuilt at this version", String.valueOf(EpgSchema.VERSION), db.pragma("PRAGMA user_version"));
        try (SqlDb.Rows rows = db.query("SELECT count(*) FROM epg_settings")) {
            assertTrue("a newer file's cache is dropped", rows.next() && rows.getLong(0) == 0);
        }
        db.close();
    }

    public void testReadersSeeOnlyCommittedRowsAndNeverWaitForTheWriter() throws Exception {
        final JdbcSqlDb db = new JdbcSqlDb(new File(EpgTestSupport.tempDir("isolation"), "epg.db"));
        final CountDownLatch inside = new CountDownLatch(1);
        final CountDownLatch release = new CountDownLatch(1);
        final AtomicReference<Throwable> failure = new AtomicReference<Throwable>();
        Thread writer = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    EpgSchema.migrate(db);
                    db.transaction(new Runnable() {
                        @Override
                        public void run() {
                            db.exec("INSERT INTO epg_channels(gen, id) VALUES (1, 'synthetic.one')");
                            inside.countDown();
                            try {
                                release.await(5, TimeUnit.SECONDS);
                            } catch (InterruptedException e) {
                                throw new IllegalStateException(e);
                            }
                        }
                    });
                } catch (Throwable e) {
                    failure.set(e);
                }
            }
        });
        writer.start();
        assertTrue("writer inside its transaction", inside.await(5, TimeUnit.SECONDS));
        long started = System.nanoTime();
        try (SqlDb.Rows rows = db.query("SELECT count(*) FROM epg_channels")) {
            assertTrue("uncommitted rows are invisible", rows.next() && rows.getLong(0) == 0);
        }
        assertTrue("the read did not wait", System.nanoTime() - started < 1_000_000_000L);
        release.countDown();
        writer.join(5000);
        assertTrue("writer ok: " + failure.get(), failure.get() == null);
        try (SqlDb.Rows rows = db.query("SELECT count(*) FROM epg_channels")) {
            assertTrue("committed rows are visible", rows.next() && rows.getLong(0) == 1);
        }
        try {
            db.exec("INSERT INTO epg_channels(gen, id) VALUES (2, 'synthetic.two')");
            throw new TestMain.AssertionFailed("writes are confined to the first writing thread");
        } catch (IllegalStateException expected) {
            // like the EpgService executor rule
        }
        db.close();
    }

    public void testNoReadInsideATransactionAndNoNullQueryArgument() throws Exception {
        final JdbcSqlDb db = EpgTestSupport.migratedDb("rules");
        try {
            db.transaction(new Runnable() {
                @Override
                public void run() {
                    db.query("SELECT 1").close();
                }
            });
            throw new TestMain.AssertionFailed("a read inside a transaction must fail");
        } catch (IllegalStateException expected) {
            // Android would read uncommitted rows on the primary connection
        }
        try {
            db.query("SELECT ?", (Object) null);
            throw new TestMain.AssertionFailed("rawQuery cannot bind null");
        } catch (IllegalArgumentException expected) {
            // as Android's bindString
        }
        db.close();
    }
}
