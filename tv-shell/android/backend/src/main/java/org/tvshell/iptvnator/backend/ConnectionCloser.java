package org.tvshell.iptvnator.backend;

import java.io.Closeable;
import java.net.HttpURLConnection;

/**
 * What a {@link Cancellable} closes for HttpFetcher: disconnecting aborts a read in progress
 * (okhttp on Android). Equal for the same connection, so {@link Cancellable#detach} finds what
 * was attached.
 */
final class ConnectionCloser implements Closeable {
    private final HttpURLConnection connection;

    ConnectionCloser(HttpURLConnection connection) {
        this.connection = connection;
    }

    @Override
    public void close() {
        connection.disconnect();
    }

    @Override
    public boolean equals(Object other) {
        return other instanceof ConnectionCloser && ((ConnectionCloser) other).connection == connection;
    }

    @Override
    public int hashCode() {
        return System.identityHashCode(connection);
    }
}
