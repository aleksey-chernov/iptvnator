package org.tvshell.iptvnator.backend;

import java.io.Closeable;
import java.io.IOException;

/**
 * A cancellation handle that another thread triggers. A blocking socket read ignores
 * Thread.interrupt, so cancelling closes whatever resource is attached (a provider
 * connection, a body stream) and the blocked read fails at once. The first reason wins.
 */
public final class Cancellable {

    /** Thrown where work notices the cancellation; an IOException so stream code passes it on. */
    public static final class CancelledException extends IOException {
        private static final long serialVersionUID = 1L;

        public CancelledException() {
            super("Cancelled");
        }
    }

    private String reason;
    private Closeable resource;

    /**
     * Cancels with {@code why} (kept for the caller to map to an outcome) and closes the resource
     * on a short-lived thread of its own: closing can wait for a read in progress (the JDK's
     * HttpURLConnection locks its stream; okhttp on Android aborts at once), and the caller may
     * hold a lock a route needs.
     */
    public void cancel(String why) {
        final Closeable toClose;
        synchronized (this) {
            if (reason == null) reason = why == null ? "cancelled" : why;
            toClose = resource;
            resource = null;
        }
        if (toClose == null) return;
        Thread closer = new Thread(new Runnable() {
            @Override
            public void run() {
                closeQuietly(toClose);
            }
        }, "tvshell-cancel");
        closer.setDaemon(true);
        closer.start();
    }

    public synchronized boolean isCancelled() {
        return reason != null;
    }

    /** The first cancellation reason, or null. */
    public synchronized String reason() {
        return reason;
    }

    /** Registers what {@link #cancel} closes; closes it at once when already cancelled. */
    public void attach(Closeable closeable) throws CancelledException {
        synchronized (this) {
            if (reason == null) {
                resource = closeable;
                return;
            }
        }
        closeQuietly(closeable);
        throw new CancelledException();
    }

    /** Forgets {@code closeable} (compared with equals) when it is still the attached resource. */
    public synchronized void detach(Closeable closeable) {
        if (resource != null && resource.equals(closeable)) resource = null;
    }

    public void throwIfCancelled() throws CancelledException {
        if (isCancelled()) throw new CancelledException();
    }

    private static void closeQuietly(Closeable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (Throwable ignored) {
            // the resource is being abandoned; an Error must not escape this thread either
        }
    }
}
