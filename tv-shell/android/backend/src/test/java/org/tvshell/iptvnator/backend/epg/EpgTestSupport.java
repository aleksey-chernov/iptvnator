package org.tvshell.iptvnator.backend.epg;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.zip.GZIPOutputStream;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.Json;
import org.tvshell.iptvnator.backend.TestMain;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;

/** Shared fixtures for the EPG suites: synthetic guides, a loopback guide server, services on temp files. */
final class EpgTestSupport {

    static final Charset UTF8 = Charset.forName("UTF-8");
    /** 2026-01-01T12:00:00.000Z, the fixed "now" of the EPG tests and contract vectors. */
    static final long NOW = 1767268800000L;
    static final long MINUTE = 60_000L;
    static final long HOUR = 60 * MINUTE;

    private EpgTestSupport() {
    }

    private static final List<File> TEMP_DIRS = Collections.synchronizedList(new ArrayList<File>());

    static {
        // deleteOnExit cannot remove a directory with files in it; a 150 MB guide's database would pile up.
        Runtime.getRuntime().addShutdownHook(new Thread(new Runnable() {
            @Override
            public void run() {
                synchronized (TEMP_DIRS) {
                    for (File dir : TEMP_DIRS) deleteTree(dir);
                }
            }
        }));
    }

    static void deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        if (!file.delete() && file.exists()) System.err.println("could not delete a test file: " + file.getName());
    }

    /** A fresh directory, deleted with its content when the JVM exits. */
    static File tempDir(String name) throws IOException {
        File dir = File.createTempFile("synthetic-epg-" + name, "");
        if (!dir.delete() || !dir.mkdirs()) throw new IOException("temp dir");
        TEMP_DIRS.add(dir);
        return dir;
    }

    static JdbcSqlDb migratedDb(String name) throws IOException {
        JdbcSqlDb db = new JdbcSqlDb(new File(tempDir(name), "epg.db"));
        EpgSchema.migrate(db);
        return db;
    }

    /** XMLTV time with an explicit +0000 offset. */
    static String xmltv(long ms) {
        String iso = XmltvTime.iso(ms);
        return iso.substring(0, 4) + iso.substring(5, 7) + iso.substring(8, 10) + iso.substring(11, 13) + iso.substring(14, 16)
            + iso.substring(17, 19) + " +0000";
    }

    static String escape(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;");
    }

    /** A synthetic XMLTV document builder. */
    static final class Guide {
        private final StringBuilder sb = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<tv generator-info-name=\"Synthetic\">\n");

        Guide channel(String id, String name) {
            return channel(id, name, null);
        }

        Guide channel(String id, String name, String icon) {
            sb.append("  <channel id=\"").append(escape(id)).append("\">");
            if (name != null) sb.append("<display-name>").append(escape(name)).append("</display-name>");
            if (icon != null) sb.append("<icon src=\"").append(escape(icon)).append("\"/>");
            sb.append("</channel>\n");
            return this;
        }

        Guide programme(String channel, long start, long stop, String title) {
            return programme(channel, start, stop, title, null);
        }

        Guide programme(String channel, long start, long stop, String title, String desc) {
            sb.append("  <programme start=\"").append(xmltv(start)).append("\" stop=\"").append(xmltv(stop))
                .append("\" channel=\"").append(escape(channel)).append("\">");
            if (title != null) sb.append("<title>").append(escape(title)).append("</title>");
            if (desc != null) sb.append("<desc>").append(escape(desc)).append("</desc>");
            sb.append("</programme>\n");
            return this;
        }

        Guide raw(String xml) {
            sb.append(xml);
            return this;
        }

        String build() {
            return sb.toString() + "</tv>\n";
        }

        byte[] bytes() {
            return build().getBytes(UTF8);
        }
    }

    /** Stores a guide under {@code gen} without HTTP (query tests); retention around {@code now}. */
    static void store(SqlDb db, long gen, byte[] xml, long now) throws Exception {
        GuideBatch batch = new GuideBatch(db, gen, new Cancellable(), new GuideBatch.Listener() {
            @Override
            public void flushed() {
            }
        });
        XmltvHandler handler = new XmltvHandler(batch, now - EpgImporter.RETAIN_PAST_MS, now + EpgImporter.RETAIN_FUTURE_MS);
        handler.parse(new ByteArrayInputStream(xml));
        batch.flush();
        batch.close();
    }

    static byte[] gzip(byte[] body) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (GZIPOutputStream gzip = new GZIPOutputStream(out)) {
            gzip.write(body);
        }
        return out.toByteArray();
    }

    /** A loopback HTTP server answering registered paths; unknown paths are 404. */
    static final class GuideServer implements AutoCloseable {
        interface Body {
            void write(OutputStream out) throws IOException;
        }

        static final class Route {
            int status = 200;
            String contentEncoding;
            byte[] bytes;
            Body body;
        }

        private final HttpServer server;
        private final ExecutorService pool = Executors.newCachedThreadPool();
        private final Map<String, Route> routes = new ConcurrentHashMap<String, Route>();
        final AtomicInteger requests = new AtomicInteger();

        GuideServer() throws IOException {
            server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
            server.setExecutor(pool);
            server.createContext("/", new HttpHandler() {
                @Override
                public void handle(HttpExchange exchange) throws IOException {
                    requests.incrementAndGet();
                    Route route = routes.get(exchange.getRequestURI().getPath());
                    try {
                        if (route == null) {
                            exchange.sendResponseHeaders(404, -1);
                            return;
                        }
                        if (route.contentEncoding != null) exchange.getResponseHeaders().set("Content-Encoding", route.contentEncoding);
                        exchange.getResponseHeaders().set("Content-Type", "application/octet-stream");
                        exchange.sendResponseHeaders(route.status, route.bytes != null ? route.bytes.length : 0);
                        try (OutputStream out = exchange.getResponseBody()) {
                            if (route.bytes != null) out.write(route.bytes);
                            else if (route.body != null) route.body.write(out);
                        }
                    } catch (IOException e) {
                        // the client went away (cancelled import)
                    } finally {
                        exchange.close();
                    }
                }
            });
            server.start();
        }

        String url(String path) {
            return "http://127.0.0.1:" + server.getAddress().getPort() + path;
        }

        String put(String path, byte[] bytes) {
            Route route = new Route();
            route.bytes = bytes;
            routes.put(path, route);
            return url(path);
        }

        String put(String path, Route route) {
            routes.put(path, route);
            return url(path);
        }

        @Override
        public void close() {
            server.stop(0);
            pool.shutdownNow();
        }
    }

    /** A settable clock. */
    static final class Clock implements EpgService.Clock {
        final AtomicLong now = new AtomicLong(NOW);

        @Override
        public long now() {
            return now.get();
        }
    }

    /** Collected log lines, checked for URLs. */
    static final class Log implements EpgService.Logger {
        final List<String> lines = Collections.synchronizedList(new ArrayList<String>());

        @Override
        public void log(String message) {
            lines.add(message);
            if (System.getenv("EPG_TEST_LOG") != null) System.out.println("    log: " + message);
        }

        void assertNoUrls() {
            synchronized (lines) {
                for (String line : lines) {
                    TestMain.assertTrue("a log line carries a URL: " + line, !line.contains("://") && !line.contains("/synthetic"));
                }
            }
        }
    }

    static EpgService.Options fastOptions() {
        EpgService.Options options = new EpgService.Options();
        options.readyWaitMs = 10_000;
        options.replacedGraceMs = 200;
        options.watchdogPeriodMs = 50;
        options.readTimeoutMs = 5000;
        return options;
    }

    static EpgService service(final File file, HttpFetcher fetcher, Clock clock, Log log, EpgService.Options options) {
        return service(new EpgService.Opener() {
            @Override
            public SqlDb open() {
                return new JdbcSqlDb(file);
            }
        }, file, fetcher, clock, log, options);
    }

    /** A service whose database {@code opener} opens on {@code file} (wrapped, for fault injection). */
    static EpgService service(EpgService.Opener opener, final File file, HttpFetcher fetcher, Clock clock, Log log,
        EpgService.Options options) {
        return new EpgService(opener, new EpgService.Deleter() {
            @Override
            public void delete() {
                for (String suffix : new String[] { "", "-wal", "-shm", "-journal" }) {
                    File f = new File(file.getPath() + suffix);
                    if (f.exists() && !f.delete()) throw new IllegalStateException("delete failed");
                }
            }
        }, fetcher, log, clock, options);
    }

    /** Waits until no source is queued or loading. */
    @SuppressWarnings("unchecked")
    static Map<String, Object> awaitIdle(EpgService service, long timeoutMs) throws Exception {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (true) {
            Map<String, Object> status = service.status();
            boolean busy = false;
            for (Object source : (List<Object>) status.get("sources")) {
                Object state = ((Map<String, Object>) source).get("state");
                if ("queued".equals(state) || "loading".equals(state)) busy = true;
            }
            if (!busy) return status;
            if (System.currentTimeMillis() > deadline) throw new TestMain.AssertionFailed("import did not settle: " + Json.write(status));
            Thread.sleep(10);
        }
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> source(Map<String, Object> status, String url) {
        for (Object source : (List<Object>) status.get("sources")) {
            if (url.equals(((Map<String, Object>) source).get("url"))) return (Map<String, Object>) source;
        }
        return null;
    }

    static List<String> list(String... items) {
        List<String> out = new ArrayList<String>();
        Collections.addAll(out, items);
        return out;
    }
}
