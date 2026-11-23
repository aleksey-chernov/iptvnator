package org.tvshell.iptvnator.epg;

import android.database.Cursor;
import android.database.SQLException;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteStatement;
import android.util.Log;

import org.tvshell.iptvnator.ShellApp;
import org.tvshell.iptvnator.backend.DiagnosticRedactor;
import org.tvshell.iptvnator.backend.epg.SqlDb;

import java.io.File;

/**
 * {@link SqlDb} on Android's framework SQLite, opened directly (no SQLiteOpenHelper: EpgSchema
 * versions the file itself). WAL lets request threads read on the pool's read connections while
 * the EpgService executor writes on the primary connection.
 *
 * Every SQLite failure leaves as a {@link SqlDb.SqlException}: the importer maps that to
 * epg_storage and any other RuntimeException to epg_parse_failed. A closed database or pool
 * (IllegalStateException from the framework) is a storage failure too. Messages carry the
 * statement at most, never bound values: URLs are always bound.
 */
public final class AndroidSqlDb implements SqlDb {

    private final SQLiteDatabase db;

    private AndroidSqlDb(SQLiteDatabase db) {
        this.db = db;
    }

    /** Opens or creates {@code file}; runs on the EpgService executor. */
    public static AndroidSqlDb open(File file) {
        File parent = file.getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs() && !parent.isDirectory()) {
            throw new SqlException("cannot create the database directory", null);
        }
        try {
            // No localized collation is used; without the flag the framework creates android_metadata at open.
            SQLiteDatabase db = SQLiteDatabase.openDatabase(file.getPath(), null,
                SQLiteDatabase.CREATE_IF_NECESSARY | SQLiteDatabase.ENABLE_WRITE_AHEAD_LOGGING
                    | SQLiteDatabase.NO_LOCALIZED_COLLATORS);
            Log.i(ShellApp.TAG, DiagnosticRedactor.redact(
                "EPG database open, write-ahead logging " + db.isWriteAheadLoggingEnabled()));
            return new AndroidSqlDb(db);
        } catch (SQLException | IllegalStateException e) {
            throw wrap("open failed", e);
        }
    }

    private static SqlException wrap(String what, RuntimeException e) {
        return new SqlException(what, e);
    }

    @Override
    public void exec(String sql, Object... args) {
        try {
            if (args == null || args.length == 0) db.execSQL(sql);
            else db.execSQL(sql, args); // Long, Integer, String and null bind natively
        } catch (SQLException | IllegalStateException e) {
            throw wrap("exec failed", e);
        }
    }

    /**
     * execSQL refuses statements that return a row, and a rawQuery outside a transaction runs on
     * a read connection: inside one it runs on the primary (write) connection, where pragmas such
     * as secure_delete must take effect.
     */
    @Override
    public String pragma(String sql) {
        try {
            db.beginTransaction();
            try {
                String value;
                Cursor cursor = db.rawQuery(sql, null);
                try {
                    value = cursor.moveToFirst() ? cursor.getString(0) : null;
                } finally {
                    cursor.close();
                }
                db.setTransactionSuccessful();
                return value;
            } finally {
                db.endTransaction();
            }
        } catch (SQLException | IllegalStateException e) {
            throw wrap("pragma failed", e);
        }
    }

    @Override
    public Rows query(String sql, Object... args) {
        String[] text = new String[args == null ? 0 : args.length];
        for (int i = 0; i < text.length; i++) {
            if (args[i] == null) throw new IllegalArgumentException("query arguments are never null");
            text[i] = String.valueOf(args[i]);
        }
        try {
            return new CursorRows(db.rawQuery(sql, text));
        } catch (SQLException | IllegalStateException e) {
            throw wrap("query failed", e);
        }
    }

    @Override
    public Stmt prepare(String sql) {
        try {
            return new Statement(db.compileStatement(sql));
        } catch (SQLException | IllegalStateException e) {
            throw wrap("prepare failed", e);
        }
    }

    @Override
    public void transaction(Runnable body) {
        try {
            db.beginTransaction();
        } catch (SQLException | IllegalStateException e) {
            throw wrap("begin failed", e);
        }
        boolean committed = false;
        try {
            body.run(); // its own SqlDb calls already throw SqlException
            try {
                db.setTransactionSuccessful();
                db.endTransaction(); // commits
            } catch (SQLException | IllegalStateException e) {
                throw wrap("commit failed", e);
            }
            committed = true;
        } finally {
            if (!committed) endQuietly();
        }
    }

    /** Rolls back after the body threw; the body's exception is the one that matters. */
    private void endQuietly() {
        try {
            if (db.inTransaction()) db.endTransaction();
        } catch (SQLException | IllegalStateException ignored) {
            // the connection is gone: nothing left to roll back
        }
    }

    @Override
    public void close() {
        try {
            db.close();
        } catch (SQLException | IllegalStateException e) {
            throw wrap("close failed", e);
        }
    }

    /** A cursor read forward; the framework fills its window lazily, so every call can fail. */
    private static final class CursorRows implements Rows {
        private final Cursor cursor;

        CursorRows(Cursor cursor) {
            this.cursor = cursor;
        }

        @Override
        public boolean next() {
            try {
                return cursor.moveToNext();
            } catch (SQLException | IllegalStateException e) {
                throw wrap("read failed", e);
            }
        }

        @Override
        public String getString(int index) {
            try {
                return cursor.getString(index);
            } catch (SQLException | IllegalStateException e) {
                throw wrap("read failed", e);
            }
        }

        @Override
        public long getLong(int index) {
            try {
                return cursor.getLong(index);
            } catch (SQLException | IllegalStateException e) {
                throw wrap("read failed", e);
            }
        }

        @Override
        public boolean isNull(int index) {
            try {
                return cursor.isNull(index);
            } catch (SQLException | IllegalStateException e) {
                throw wrap("read failed", e);
            }
        }

        @Override
        public void close() {
            cursor.close();
        }
    }

    private static final class Statement implements Stmt {
        private final SQLiteStatement statement;

        Statement(SQLiteStatement statement) {
            this.statement = statement;
        }

        @Override
        public void bind(int index, Object value) {
            if (value == null) statement.bindNull(index);
            else if (value instanceof Number) statement.bindLong(index, ((Number) value).longValue());
            else if (value instanceof String) statement.bindString(index, (String) value);
            else throw new IllegalArgumentException("unsupported bind type " + value.getClass().getSimpleName());
        }

        @Override
        public int execute() {
            try {
                return statement.executeUpdateDelete();
            } catch (SQLException | IllegalStateException e) {
                throw wrap("execute failed", e);
            }
        }

        @Override
        public void clearBindings() {
            statement.clearBindings();
        }

        @Override
        public void close() {
            statement.close();
        }
    }
}
