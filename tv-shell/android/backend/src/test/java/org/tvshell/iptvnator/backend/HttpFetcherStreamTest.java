package org.tvshell.iptvnator.backend;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.util.zip.GZIPOutputStream;

/** HttpFetcher.stream on real sockets: bodies above MAX_BODY_BYTES, gzip, cancellation, completeness. */
public class HttpFetcherStreamTest {

    /** Serves one synthetic body: plain with a Content-Length, gzip until close, or headers then a stall. */
    static final class StreamingServer implements AutoCloseable {
        final ServerSocket listener;
        final Thread thread;

        StreamingServer(final String mode, final long bytes) throws IOException {
            listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
            thread = new Thread(new Runnable() {
                @Override
                public void run() {
                    try (Socket socket = listener.accept()) {
                        BufferedReader request = new BufferedReader(new InputStreamReader(socket.getInputStream(), "US-ASCII"));
                        String line;
                        while ((line = request.readLine()) != null && !line.isEmpty()) {
                            // consume the request headers
                        }
                        OutputStream out = socket.getOutputStream();
                        String headers = mode.equals("gzip") ? "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Encoding: gzip\r\n\r\n"
                            : "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " + bytes + "\r\n\r\n";
                        out.write(headers.getBytes("US-ASCII"));
                        if (mode.equals("trickle")) {
                            // A byte every 50 ms, never the end. (A fully stalled read cannot be
                            // aborted on the JDK, whose HttpURLConnection locks the stream while it
                            // reads; okhttp on Android aborts it. The read timeout bounds both.)
                            for (int i = 0; i < 400; i++) {
                                out.write(' ');
                                out.flush();
                                Thread.sleep(50);
                            }
                            return;
                        }
                        OutputStream body = mode.equals("gzip") ? new GZIPOutputStream(out, 64 * 1024) : out;
                        byte[] chunk = new byte[64 * 1024];
                        for (int i = 0; i < chunk.length; i++) chunk[i] = (byte) ('a' + i % 26);
                        long sent = 0;
                        long limit = mode.equals("truncated") ? bytes / 2 : bytes;
                        while (sent < limit) {
                            int n = (int) Math.min(chunk.length, limit - sent);
                            body.write(chunk, 0, n);
                            sent += n;
                        }
                        body.close();
                    } catch (IOException | InterruptedException ignored) {
                        // the client disconnected
                    }
                }
            }, "synthetic-streaming-server");
            thread.setDaemon(true);
            thread.start();
        }

        String url() {
            return "http://127.0.0.1:" + listener.getLocalPort() + "/synthetic-guide.xml";
        }

        @Override
        public void close() throws Exception {
            listener.close();
            thread.join(5000);
        }
    }

    static final class Counter implements HttpFetcher.BodyConsumer {
        long bytes;
        String contentType;

        @Override
        public void accept(InputStream body, String type) throws IOException {
            contentType = type;
            byte[] buffer = new byte[64 * 1024];
            int n;
            while ((n = body.read(buffer)) != -1) bytes += n;
        }
    }

    public void testPlainBodyAboveTheGetCapStreams() throws Exception {
        long size = HttpFetcher.MAX_BODY_BYTES + 1024 * 1024;
        try (StreamingServer server = new StreamingServer("plain", size)) {
            Counter counter = new Counter();
            new HttpFetcher().stream(server.url(), null, 5000, Long.MAX_VALUE, null, counter);
            assertEquals("every byte", Long.valueOf(size), Long.valueOf(counter.bytes));
        }
        try (StreamingServer server = new StreamingServer("plain", size)) {
            new HttpFetcher().get(server.url(), null, 5000);
            throw new TestMain.AssertionFailed("get() keeps its cap");
        } catch (ProviderException expected) {
            assertEquals("get cap", "ERR_RESPONSE_TOO_LARGE", expected.code);
        }
    }

    public void testGzipBodyDecodedAboveTheGetCapStreams() throws Exception {
        long size = HttpFetcher.MAX_BODY_BYTES + 1024 * 1024;
        try (StreamingServer server = new StreamingServer("gzip", size)) {
            Counter counter = new Counter();
            new HttpFetcher().stream(server.url(), null, 5000, Long.MAX_VALUE, null, counter);
            assertEquals("decoded bytes", Long.valueOf(size), Long.valueOf(counter.bytes));
        }
    }

    public void testWireCapAndTruncationFail() throws Exception {
        try (StreamingServer server = new StreamingServer("plain", 1024 * 1024)) {
            new HttpFetcher().stream(server.url(), null, 5000, 1000, null, new Counter());
            throw new TestMain.AssertionFailed("stream cap");
        } catch (ProviderException expected) {
            assertEquals("cap", "ERR_RESPONSE_TOO_LARGE", expected.code);
        }
        try (StreamingServer server = new StreamingServer("truncated", 1024 * 1024)) {
            new HttpFetcher().stream(server.url(), null, 5000, Long.MAX_VALUE, null, new Counter());
            throw new TestMain.AssertionFailed("truncated body");
        } catch (ProviderException expected) {
            assertTrue("transport error", !expected.hasHttpStatus());
        }
    }

    public void testCancelDisconnectsFromAnotherThread() throws Exception {
        try (StreamingServer server = new StreamingServer("trickle", 1_000_000)) {
            final Cancellable cancel = new Cancellable();
            Thread canceller = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Thread.sleep(300);
                    } catch (InterruptedException ignored) {
                        return;
                    }
                    cancel.cancel("timeout");
                }
            });
            canceller.start();
            long started = System.nanoTime();
            try {
                new HttpFetcher().stream(server.url(), null, 30_000, Long.MAX_VALUE, cancel, new Counter());
                throw new TestMain.AssertionFailed("a cancelled stream must fail");
            } catch (ProviderException expected) {
                long ms = (System.nanoTime() - started) / 1_000_000L;
                assertTrue("returned long before the 30 s read timeout: " + ms + " ms", ms < 5000);
                assertTrue("reason", "timeout".equals(cancel.reason()));
            }
            canceller.join();
        }
    }

    public void testConsumerFailuresAreKeptApart() throws Exception {
        try (StreamingServer server = new StreamingServer("plain", 1024)) {
            new HttpFetcher().stream(server.url(), null, 5000, Long.MAX_VALUE, null, new HttpFetcher.BodyConsumer() {
                @Override
                public void accept(InputStream body, String contentType) {
                    throw new IllegalArgumentException("synthetic parse failure");
                }
            });
            throw new TestMain.AssertionFailed("consumer failure");
        } catch (HttpFetcher.ConsumerException expected) {
            assertTrue("cause kept", expected.getCause() instanceof IllegalArgumentException);
        }
    }
}
