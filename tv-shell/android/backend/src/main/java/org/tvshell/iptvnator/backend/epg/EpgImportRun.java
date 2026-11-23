package org.tvshell.iptvnator.backend.epg;

import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.DiagnosticRedactor;
import org.tvshell.iptvnator.backend.HttpFetcher;

/**
 * One turn of the import queue on the executor thread: take the next queued source, persist its
 * importing generation, import under a watchdog, then publish or fail it in the state. The
 * watchdog runs on its own thread because the import thread may be blocked in a socket read.
 */
final class EpgImportRun {

    /** What a run needs from EpgService. */
    interface Host {
        /** Under the lock: the database when the store is ready and EPG enabled, else null. */
        SqlDb readyDb();

        /** Under the lock, after a state change. */
        void afterChange();

        void persistNow();

        void log(String message);

        long now();
    }

    private final Host host;
    private final EpgState state;
    private final HttpFetcher fetcher;
    private final EpgService.Options options;
    private final ScheduledThreadPoolExecutor watchdog = new ScheduledThreadPoolExecutor(1, EpgExecutor.threads("tvshell-epg-watchdog"));
    private volatile long lastProgressNanos;

    EpgImportRun(Host host, EpgState state, HttpFetcher fetcher, EpgService.Options options) {
        this.host = host;
        this.state = state;
        this.fetcher = fetcher;
        this.options = options;
    }

    /** The watchdog's rule (nanoTime values): no bytes for stallMs, or longer than wallMs in all. */
    static boolean overdue(long nowNanos, long lastProgressNanos, long startedNanos, EpgService.Options options) {
        return nowNanos - lastProgressNanos > options.stallMs * 1_000_000L || nowNanos - startedNanos > options.wallMs * 1_000_000L;
    }

    void run() {
        final Cancellable cancel = new Cancellable();
        final EpgSource source;
        SqlDb db;
        long gen;
        synchronized (state) {
            db = host.readyDb();
            source = db == null ? null : state.startNext(host.now(), cancel);
            if (source == null) return;
            gen = source.importingGen;
        }
        lastProgressNanos = System.nanoTime();
        final long started = lastProgressNanos;
        ScheduledFuture<?> dog = watchdog.scheduleWithFixedDelay(new Runnable() {
            @Override
            public void run() {
                if (overdue(System.nanoTime(), lastProgressNanos, started, options)) cancel.cancel(EpgContract.TIMEOUT);
            }
        }, options.watchdogPeriodMs, options.watchdogPeriodMs, TimeUnit.MILLISECONDS);
        EpgImporter.Outcome outcome = null;
        String failure = null;
        String detail = "";
        try {
            // Inside the try: a failed save (storage full) must still end the run, or the source stays loading.
            host.persistNow();
            outcome = new EpgImporter(db, fetcher, options.readTimeoutMs).run(source.url, gen, host.now(), cancel, progress(source));
        } catch (EpgImporter.Failure e) {
            failure = e.code;
            detail = " (" + e.getMessage() + ")";
        } catch (OutOfMemoryError e) {
            failure = EpgContract.TOO_LARGE;
        } catch (Throwable e) {
            failure = EpgContract.STORAGE;
            detail = " (" + DiagnosticRedactor.stackTrace(e) + ")";
        } finally {
            dog.cancel(false);
        }
        long elapsed = (System.nanoTime() - started) / 1_000_000L;
        synchronized (state) {
            if (outcome != null) state.published(source, outcome, host.now());
            else state.failed(source, failure);
            host.afterChange();
        }
        String host0 = EpgState.hostOf(source.url);
        host.log(outcome != null
            ? "EPG import from " + host0 + ": " + outcome.channels + " channels, " + outcome.programmes + " of "
                + outcome.parsed + " programmes in " + elapsed + " ms"
            : "EPG import from " + host0 + " ended: " + failure + detail + " after " + elapsed + " ms");
        host.persistNow();
    }

    private EpgImporter.Progress progress(final EpgSource source) {
        return new EpgImporter.Progress() {
            @Override
            public void bytesRead() {
                lastProgressNanos = System.nanoTime();
            }

            @Override
            public void stats(int totalChannels, int totalPrograms) {
                synchronized (state) {
                    source.statsChannels = totalChannels;
                    source.statsProgrammes = totalPrograms;
                }
            }
        };
    }

    void shutdown() {
        watchdog.shutdownNow();
    }
}
