package org.tvshell.iptvnator.backend.epg;

import java.io.File;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.locks.ReentrantLock;

import org.sqlite.SQLiteConfig;

/**
 * {@link SqlDb} on sqlite-jdbc for JVM tests, made as strict as Android's framework SQLite:
 * a statement with more than 999 placeholders throws, a new file starts with the Android
 * build defaults (auto_vacuum FULL, secure_delete ON) and WAL is enabled at open as
 * ENABLE_WRITE_AHEAD_LOGGING does; one write connection behind a lock, confined to the first
 * thread that writes; one read connection per thread; query arguments bound as text.
 */
public final class JdbcSqlDb implements SqlDb {

    static final int SQLITE_MAX_VARIABLE_NUMBER = 999;

    private final String url;
    private final Connection writer;
    private final ReentrantLock writeLock = new ReentrantLock();
    private final ThreadLocal<Connection> readers = new ThreadLocal<Connection>();
    private final List<Connection> allReaders = new ArrayList<Connection>();
    private volatile Thread writerThread;
    private volatile Thread transactionThread;
    private volatile boolean closed;
    /** Highest placeholder count seen in one statement. */
    final AtomicInteger maxParams = new AtomicInteger();
    final AtomicInteger statements = new AtomicInteger();

    public JdbcSqlDb(File file) {
        url = "jdbc:sqlite:" + file.getAbsolutePath();
        try {
            SQLiteConfig config = new SQLiteConfig();
            config.setTransactionMode(SQLiteConfig.TransactionMode.EXCLUSIVE);
            writer = DriverManager.getConnection(url, config.toProperties());
            try (Statement s = writer.createStatement()) {
                s.execute("PRAGMA auto_vacuum = FULL");
                s.execute("PRAGMA secure_delete = ON");
                s.execute("PRAGMA journal_mode = WAL");
                // Android's WAL connections use synchronous NORMAL (SQLiteGlobal.getWALSyncMode).
                s.execute("PRAGMA synchronous = NORMAL");
                s.execute("PRAGMA busy_timeout = 5000");
            }
        } catch (SQLException e) {
            throw new SqlException("open failed", e);
        }
    }

    private static int placeholders(String sql) {
        int count = 0;
        for (int i = 0; i < sql.length(); i++) if (sql.charAt(i) == '?') count++;
        return count;
    }

    private void check(String sql) {
        if (closed) throw new SqlException("database closed", null);
        int count = placeholders(sql);
        statements.incrementAndGet();
        while (true) {
            int max = maxParams.get();
            if (count <= max || maxParams.compareAndSet(max, count)) break;
        }
        if (count > SQLITE_MAX_VARIABLE_NUMBER) throw new SqlException("too many SQL variables", null);
    }

    private void lockWriter() {
        Thread me = Thread.currentThread();
        if (writerThread == null) writerThread = me;
        if (writerThread != me) throw new IllegalStateException("writes are confined to one thread");
        writeLock.lock();
    }

    private static void bind(PreparedStatement ps, int index, Object value) throws SQLException {
        if (value == null) ps.setNull(index, java.sql.Types.NULL);
        else if (value instanceof Long || value instanceof Integer) ps.setLong(index, ((Number) value).longValue());
        else if (value instanceof String) ps.setString(index, (String) value);
        else throw new IllegalArgumentException("unsupported bind type " + value.getClass());
    }

    @Override
    public void exec(String sql, Object... args) {
        check(sql);
        lockWriter();
        try (PreparedStatement ps = writer.prepareStatement(sql)) {
            for (int i = 0; i < args.length; i++) bind(ps, i + 1, args[i]);
            ps.execute();
        } catch (SQLException e) {
            throw new SqlException("exec failed", e);
        } finally {
            writeLock.unlock();
        }
    }

    @Override
    public String pragma(String sql) {
        check(sql);
        lockWriter();
        try (Statement s = writer.createStatement()) {
            if (!s.execute(sql)) return null;
            try (ResultSet rs = s.getResultSet()) {
                return rs.next() ? rs.getString(1) : null;
            }
        } catch (SQLException e) {
            throw new SqlException("pragma failed", e);
        } finally {
            writeLock.unlock();
        }
    }

    private Connection reader() throws SQLException {
        Connection connection = readers.get();
        if (connection == null) {
            connection = DriverManager.getConnection(url);
            try (Statement s = connection.createStatement()) {
                s.execute("PRAGMA busy_timeout = 5000");
            }
            readers.set(connection);
            synchronized (allReaders) {
                allReaders.add(connection);
            }
        }
        return connection;
    }

    @Override
    public Rows query(String sql, Object... args) {
        check(sql);
        if (transactionThread == Thread.currentThread()) throw new IllegalStateException("no reads inside a transaction");
        try {
            final PreparedStatement ps = reader().prepareStatement(sql);
            try {
                for (int i = 0; i < args.length; i++) {
                    if (args[i] == null) throw new IllegalArgumentException("query arguments are never null");
                    ps.setString(i + 1, String.valueOf(args[i]));
                }
                return new JdbcRows(ps, ps.executeQuery());
            } catch (SQLException | RuntimeException e) {
                ps.close();
                throw e;
            }
        } catch (SQLException e) {
            throw new SqlException("query failed", e);
        }
    }

    private static final class JdbcRows implements Rows {
        private final PreparedStatement ps;
        private final ResultSet rs;

        JdbcRows(PreparedStatement ps, ResultSet rs) {
            this.ps = ps;
            this.rs = rs;
        }

        @Override
        public boolean next() {
            try {
                return rs.next();
            } catch (SQLException e) {
                throw new SqlException("read failed", e);
            }
        }

        @Override
        public String getString(int index) {
            try {
                return rs.getString(index + 1);
            } catch (SQLException e) {
                throw new SqlException("read failed", e);
            }
        }

        @Override
        public long getLong(int index) {
            try {
                return rs.getLong(index + 1);
            } catch (SQLException e) {
                throw new SqlException("read failed", e);
            }
        }

        @Override
        public boolean isNull(int index) {
            try {
                return rs.getObject(index + 1) == null;
            } catch (SQLException e) {
                throw new SqlException("read failed", e);
            }
        }

        @Override
        public void close() {
            try {
                rs.close();
                ps.close();
            } catch (SQLException ignored) {
                // closing
            }
        }
    }

    @Override
    public Stmt prepare(final String sql) {
        check(sql);
        lockWriter();
        try {
            final PreparedStatement ps = writer.prepareStatement(sql);
            return new Stmt() {
                @Override
                public void bind(int index, Object value) {
                    try {
                        JdbcSqlDb.bind(ps, index, value);
                    } catch (SQLException e) {
                        throw new SqlException("bind failed", e);
                    }
                }

                @Override
                public int execute() {
                    lockWriter();
                    try {
                        statements.incrementAndGet();
                        return ps.executeUpdate();
                    } catch (SQLException e) {
                        throw new SqlException("execute failed", e);
                    } finally {
                        writeLock.unlock();
                    }
                }

                @Override
                public void clearBindings() {
                    try {
                        ps.clearParameters();
                    } catch (SQLException e) {
                        throw new SqlException("clear failed", e);
                    }
                }

                @Override
                public void close() {
                    try {
                        ps.close();
                    } catch (SQLException ignored) {
                        // closing
                    }
                }
            };
        } catch (SQLException e) {
            throw new SqlException("prepare failed", e);
        } finally {
            writeLock.unlock();
        }
    }

    @Override
    public void transaction(Runnable body) {
        lockWriter();
        try {
            if (transactionThread != null) throw new IllegalStateException("nested transaction");
            writer.setAutoCommit(false);
            transactionThread = Thread.currentThread();
            boolean done = false;
            try {
                body.run();
                writer.commit();
                done = true;
            } finally {
                transactionThread = null;
                if (!done) writer.rollback();
                writer.setAutoCommit(true);
            }
        } catch (SQLException e) {
            throw new SqlException("transaction failed", e);
        } finally {
            writeLock.unlock();
        }
    }

    @Override
    public void close() {
        closed = true;
        writeLock.lock();
        try {
            writer.close();
            synchronized (allReaders) {
                for (Connection reader : allReaders) reader.close();
                allReaders.clear();
            }
        } catch (SQLException e) {
            throw new SqlException("close failed", e);
        } finally {
            writeLock.unlock();
        }
    }
}
