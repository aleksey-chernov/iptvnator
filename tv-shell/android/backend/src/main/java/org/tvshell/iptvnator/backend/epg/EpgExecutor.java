package org.tvshell.iptvnator.backend.epg;

import java.util.concurrent.Future;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;

import org.tvshell.iptvnator.backend.DiagnosticRedactor;

/**
 * The EPG store's single write thread (daemon, lowest priority: it must not compete with
 * playback). Tasks carry the epoch they were queued in; a reset starts a new epoch, so work
 * queued for the old database is skipped. Every task catches Throwable.
 */
final class EpgExecutor {

    /** Thrown by a {@link #staleCheck} once a newer epoch started; ends the task quietly. */
    static final class StaleTask extends RuntimeException {
        private static final long serialVersionUID = 1L;
    }

    private final Object lock;
    private final EpgService.Logger logger;
    private final ScheduledThreadPoolExecutor executor = new ScheduledThreadPoolExecutor(1, threads("tvshell-epg"));
    /** Guarded by {@link #lock}. */
    private long epoch;

    EpgExecutor(Object lock, EpgService.Logger logger) {
        this.lock = lock;
        this.logger = logger;
        executor.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
    }

    static ThreadFactory threads(final String name) {
        return new ThreadFactory() {
            @Override
            public Thread newThread(Runnable task) {
                Thread thread = new Thread(task, name);
                thread.setDaemon(true);
                thread.setPriority(Thread.MIN_PRIORITY);
                return thread;
            }
        };
    }

    /** Under the lock: everything queued so far is skipped. */
    void newEpoch() {
        epoch++;
    }

    private long currentEpoch() {
        synchronized (lock) {
            return epoch;
        }
    }

    void submit(Runnable task) {
        executor.execute(guarded(currentEpoch(), task));
    }

    void schedule(Runnable task, long delayMs) {
        if (delayMs <= 0) submit(task);
        else executor.schedule(guarded(currentEpoch(), task), delayMs, TimeUnit.MILLISECONDS);
    }

    /** Runs whatever the epoch (reset and close themselves). */
    Future<?> submitAlways(Runnable task) {
        return executor.submit(guarded(-1, task));
    }

    /** Throws {@link StaleTask} when a newer epoch started since this check was made. */
    Runnable staleCheck() {
        final long taskEpoch = currentEpoch();
        return new Runnable() {
            @Override
            public void run() {
                if (taskEpoch != currentEpoch()) throw new StaleTask();
            }
        };
    }

    void shutdown() {
        executor.shutdown();
        try {
            executor.awaitTermination(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private Runnable guarded(final long taskEpoch, final Runnable task) {
        return new Runnable() {
            @Override
            public void run() {
                if (taskEpoch >= 0 && taskEpoch != currentEpoch()) return;
                try {
                    task.run();
                } catch (StaleTask ignored) {
                    // a reset started: the new store's cleanup takes over
                } catch (Throwable e) {
                    logger.log(DiagnosticRedactor.redact("EPG task failed: " + DiagnosticRedactor.stackTrace(e)));
                }
            }
        };
    }
}
