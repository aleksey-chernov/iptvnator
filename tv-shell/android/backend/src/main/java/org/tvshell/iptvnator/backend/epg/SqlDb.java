package org.tvshell.iptvnator.backend.epg;

/**
 * The few SQLite operations the EPG store needs, so the same store runs on Android's
 * framework SQLite (AndroidSqlDb, app module) and on sqlite-jdbc in JVM tests (JdbcSqlDb).
 *
 * Contract, which both implementations keep:
 * <ul>
 *   <li>WAL journal. Writes ({@link #exec}, {@link #prepare}, {@link #pragma}, {@link #transaction})
 *       run on one thread only, the EpgService executor, on the single write connection.</li>
 *   <li>{@link #query} runs on any thread as one autocommit statement on a read connection: it
 *       sees committed data only and never runs inside {@link #transaction}. Its arguments are
 *       bound as text (Android's rawQuery), never null; column affinity converts them.</li>
 *   <li>At most 900 bound parameters per statement (Android's SQLite stops at 999).</li>
 *   <li>SQL limited to SQLite 3.9: no UPSERT, window functions, JSON1, FTS5, RETURNING,
 *       generated columns or row values.</li>
 * </ul>
 * Failures are {@link SqlException}s.
 */
public interface SqlDb {

    /** Highest bound-parameter count the store uses in one statement. */
    int MAX_PARAMS = 900;

    /** A storage failure (SQLite error, closed database). */
    final class SqlException extends RuntimeException {
        private static final long serialVersionUID = 1L;

        public SqlException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    /** A forward-only result. */
    interface Rows extends AutoCloseable {
        boolean next();

        /** Column {@code index} (0-based) as text, or null. */
        String getString(int index);

        /** Column {@code index} as a long (0 for null). */
        long getLong(int index);

        boolean isNull(int index);

        @Override
        void close();
    }

    /** A prepared write statement on the write connection. */
    interface Stmt extends AutoCloseable {
        /** Binds a String, Long/Integer or null to parameter {@code index} (1-based). */
        void bind(int index, Object value);

        /** Executes with the current bindings; the number of rows changed. */
        int execute();

        void clearBindings();

        @Override
        void close();
    }

    /** A write without a result (DDL, INSERT, UPDATE, DELETE, VACUUM); args typed like {@link Stmt#bind}. */
    void exec(String sql, Object... args);

    /** A pragma on the write connection: the first column of its first row, or null. */
    String pragma(String sql);

    /** A read on this thread's read connection; args bound as text. */
    Rows query(String sql, Object... args);

    Stmt prepare(String sql);

    /** Runs {@code body} in one exclusive transaction: committed when it returns, rolled back when it throws. */
    void transaction(Runnable body);

    /** Closes every connection; called on the executor thread. */
    void close();
}
