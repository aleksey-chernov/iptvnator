package org.tvshell.iptvnator.backend.epg;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Future;

import org.tvshell.iptvnator.backend.DiagnosticRedactor;
import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.Json;

/**
 * The application-scoped EPG store: one per process, shared by every TvShellServer/WebBackend.
 *
 * The constructor only creates the executor; its first task opens the database, migrates it
 * and loads the metadata, and the next one deletes unpublished and orphaned generations. Every
 * database write runs on that single low-priority daemon thread ({@link EpgExecutor}); request
 * threads read. Routes change {@link EpgState} at once and answer from it; the executor persists
 * it, runs the FIFO import queue ({@link EpgImportRun}) and deletes retired generations.
 */
public final class EpgService {

    /** Opens (creates) the database file; runs on the executor. */
    public interface Opener {
        SqlDb open() throws Exception;
    }

    /** Deletes the database files (Context.deleteDatabase); runs on the executor during reset(). */
    public interface Deleter {
        void delete() throws Exception;
    }

    /** Receives log lines (hosts and counts only), already passed through DiagnosticRedactor. */
    public interface Logger {
        void log(String message);
    }

    /** The store is not open (still opening, resetting, or failed): routes answer 503. */
    public static final class Unavailable extends Exception {
        private static final long serialVersionUID = 1L;

        Unavailable() {
            super("EPG storage is not available");
        }
    }

    interface Clock {
        long now();
    }

    /** Timings, shortened by tests. */
    static final class Options {
        long readyWaitMs = 2000;
        long replacedGraceMs = 30_000;
        long stallMs = 5 * 60_000;
        long wallMs = 30 * 60_000;
        long watchdogPeriodMs = 5000;
        long reopenAfterMs = 30_000;
        int readTimeoutMs = 60_000;
    }

    private enum Store { OPENING, READY, FAILED, RESETTING, CLOSED }

    private final Opener opener;
    private final Deleter deleter;
    private final Logger logger;
    private final Clock clock;
    final Options options;
    /** Guarded by itself: every route and task synchronizes on it. */
    final EpgState state = new EpgState();
    private final EpgExecutor executor;
    private final EpgImportRun imports;
    private Store store = Store.OPENING;
    private SqlDb db;
    private long failedAt;
    private boolean persistPending;

    public EpgService(Opener opener, Deleter deleter, HttpFetcher fetcher) {
        this(opener, deleter, fetcher, null, null, new Options());
    }

    public EpgService(Opener opener, Deleter deleter, HttpFetcher fetcher, Logger logger) {
        this(opener, deleter, fetcher, logger, null, new Options());
    }

    EpgService(Opener opener, Deleter deleter, HttpFetcher fetcher, Logger logger, Clock clock, Options options) {
        this.opener = opener;
        this.deleter = deleter;
        this.logger = logger != null ? logger : message -> System.err.println("TvShell EPG: " + message);
        this.clock = clock != null ? clock : System::currentTimeMillis;
        this.options = options;
        executor = new EpgExecutor(state, this.logger);
        imports = new EpgImportRun(new EpgImportRun.Host() {
            @Override
            public SqlDb readyDb() {
                return store == Store.READY && state.enabled ? db : null;
            }

            @Override
            public void afterChange() {
                EpgService.this.afterChange();
            }

            @Override
            public void persistNow() {
                EpgService.this.persistNow();
            }

            @Override
            public void log(String message) {
                EpgService.this.log(message);
            }

            @Override
            public long now() {
                return EpgService.this.clock.now();
            }
        }, state, fetcher, options);
        submitOpen();
    }

    // ----------------------------------------------------------------- routes

    public Map<String, Object> status() throws Unavailable {
        SqlDb current = awaitReady();
        long bytes = EpgStore.databaseBytes(current);
        synchronized (state) {
            return EpgStatusJson.build(state, bytes);
        }
    }

    /** PUT settings; null leaves the setting as it is. */
    public Map<String, Object> setEnabled(Boolean enabled) throws Unavailable {
        awaitReady();
        synchronized (state) {
            if (enabled != null) state.setEnabled(enabled.booleanValue());
            afterChange();
            Map<String, Object> out = Json.object();
            out.put("enabled", Boolean.valueOf(state.enabled));
            return out;
        }
    }

    public Map<String, Object> retain(List<String> urls) throws Unavailable {
        awaitReady();
        synchronized (state) {
            state.retain(urls);
            afterChange();
        }
        return status();
    }

    /** {@code overCap}: URLs past the request cap, answered as rejected. */
    public Map<String, Object> importUrls(List<String> urls, List<String> overCap, boolean force) throws Unavailable {
        awaitReady();
        Map<String, Object> lists;
        synchronized (state) {
            lists = state.importUrls(urls, overCap, force, clock.now());
            afterChange();
        }
        Map<String, Object> out = status();
        out.putAll(lists);
        return out;
    }

    /** One source, or every source when {@code url} is null. */
    public void clear(String url) throws Unavailable {
        awaitReady();
        synchronized (state) {
            state.clear(url);
            afterChange();
        }
    }

    /** The server's clock (a request's nowMs when it has none). */
    long now() {
        return clock.now();
    }

    /** Reads over the active generations of {@code sourceUrls} (null or empty: every source). */
    EpgQueries queries(List<String> sourceUrls) throws Unavailable {
        SqlDb current = awaitReady();
        synchronized (state) {
            return new EpgQueries(current, state.scope(sourceUrls));
        }
    }

    private SqlDb awaitReady() throws Unavailable {
        synchronized (state) {
            long deadline = System.nanoTime() + options.readyWaitMs * 1_000_000L;
            while (store == Store.OPENING || store == Store.RESETTING) {
                long left = (deadline - System.nanoTime()) / 1_000_000L;
                if (left <= 0) throw new Unavailable();
                try {
                    state.wait(left);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new Unavailable();
                }
            }
            if (store == Store.READY) return db;
            if (store == Store.FAILED && clock.now() - failedAt > options.reopenAfterMs) {
                store = Store.OPENING;
                submitOpen();
            }
            throw new Unavailable();
        }
    }

    // ------------------------------------------------------------ lifecycle

    /**
     * Erases the store (Settings, erase data): cancels the import, drops queued work, closes the
     * database, deletes its files through the Deleter and opens a new one. Blocks until done, so
     * call it off the UI thread. Routes answer 503 meanwhile. Revision and generation numbers
     * keep increasing across it.
     */
    public void reset() throws Exception {
        Future<?> done;
        synchronized (state) {
            store = Store.RESETTING;
            executor.newEpoch();
            // A queued save is dropped with the epoch: the next change must queue a new one.
            persistPending = false;
            if (state.runningCancel != null) state.runningCancel.cancel(EpgContract.CANCELLED);
            done = executor.submitAlways(() -> {
                try {
                    closeDb();
                    if (deleter != null) deleter.delete();
                } catch (Throwable e) {
                    log("reset could not delete the database: " + e.getClass().getSimpleName());
                }
                openStore();
            });
        }
        done.get();
    }

    /** Stops the threads and closes the database (tests; the app keeps one for the process). */
    public void close() {
        synchronized (state) {
            store = Store.CLOSED;
            executor.newEpoch();
            persistPending = false;
            if (state.runningCancel != null) state.runningCancel.cancel(EpgContract.CANCELLED);
        }
        executor.submitAlways(this::closeDb);
        imports.shutdown();
        executor.shutdown();
    }

    private void closeDb() {
        SqlDb old;
        synchronized (state) {
            old = db;
            db = null;
        }
        if (old != null) old.close();
    }

    private void submitOpen() {
        executor.submit(this::openStore);
    }

    private void openStore() {
        SqlDb opened = null;
        try {
            opened = opener.open();
            EpgSchema.migrate(opened);
            EpgStore.Snapshot snapshot = EpgStore.load(opened);
            synchronized (state) {
                if (store == Store.CLOSED) {
                    opened.close();
                    return;
                }
                db = opened;
                state.load(snapshot, clock.now());
                store = Store.READY;
                state.notifyAll();
                afterChange();
            }
            executor.submit(this::deleteOrphans);
        } catch (Throwable e) {
            log("EPG store unavailable: " + e.getClass().getSimpleName());
            if (opened != null) {
                try {
                    opened.close();
                } catch (Throwable ignored) {
                    // already failing
                }
            }
            synchronized (state) {
                if (store != Store.CLOSED) store = Store.FAILED;
                failedAt = clock.now();
                state.notifyAll();
            }
        }
    }

    /** Startup cleanup: every stored generation that no source publishes (killed imports, missed deletes). */
    private void deleteOrphans() {
        SqlDb current;
        Set<Long> active;
        synchronized (state) {
            current = db;
            active = state.activeGenerations();
        }
        if (current == null) return;
        Runnable stale = executor.staleCheck();
        for (Long gen : EpgStore.storedGenerations(current)) {
            if (!active.contains(gen)) EpgStore.deleteGeneration(current, gen.longValue(), stale);
        }
    }

    // -------------------------------------------------------------- executor

    /** Under the lock, after a state change: queue imports and deletes, persist. */
    private void afterChange() {
        for (int i = state.takeImports(); i > 0; i--) executor.submit(imports::run);
        for (Long gen : state.takeRetired()) deleteLater(gen.longValue(), 0);
        for (Long gen : state.takeReplaced()) deleteLater(gen.longValue(), options.replacedGraceMs);
        if (state.dirty && !persistPending) {
            persistPending = true;
            executor.submit(this::persistNow);
        }
    }

    private void deleteLater(final long gen, long delayMs) {
        executor.schedule(() -> {
            SqlDb current;
            synchronized (state) {
                current = db;
                if (current == null || state.activeGenerations().contains(Long.valueOf(gen))) return;
            }
            EpgStore.deleteGeneration(current, gen, executor.staleCheck());
        }, delayMs);
    }

    private void persistNow() {
        SqlDb current;
        EpgStore.Snapshot snapshot;
        synchronized (state) {
            persistPending = false;
            current = db;
            if (current == null) return;
            snapshot = state.snapshot();
            state.dirty = false;
        }
        EpgStore.save(current, snapshot);
    }

    private void log(String message) {
        logger.log(DiagnosticRedactor.redact(message));
    }
}
