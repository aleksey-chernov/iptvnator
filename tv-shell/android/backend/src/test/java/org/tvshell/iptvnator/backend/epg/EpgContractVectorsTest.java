package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.HOUR;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.MINUTE;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.NOW;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.Json;
import org.tvshell.iptvnator.backend.ProviderException;

/**
 * The EPG contract vectors in tv-shell/tests/fixtures/epg-contract (see its README.md): the Java
 * backend replays them here, the Node reference server replays the same files. {@link #main}
 * regenerates them from this implementation; review the diff before committing it.
 */
public class EpgContractVectorsTest {

    static final String A = "http://synthetic.example/epg/guide.xml";
    static final String B = "http://synthetic.example/epg/guide-b.xml";
    static final long A_IMPORTED = NOW - 2 * HOUR;
    static final long B_IMPORTED = NOW - HOUR;

    static File fixtureDir() {
        String configured = System.getProperty("epg.contract.dir");
        if (configured != null) return new File(configured);
        for (File dir = new File(System.getProperty("user.dir")).getAbsoluteFile(); dir != null; dir = dir.getParentFile()) {
            File candidate = new File(dir, "tv-shell/tests/fixtures/epg-contract");
            if (candidate.isDirectory()) return candidate;
            candidate = new File(dir, "tests/fixtures/epg-contract");
            if (candidate.isDirectory()) return candidate;
        }
        throw new IllegalStateException("tv-shell/tests/fixtures/epg-contract not found");
    }

    // ------------------------------------------------------------------ guides

    static String guideA() {
        long n = NOW;
        EpgTestSupport.Guide g = new EpgTestSupport.Guide()
            .channel("synthetic.news", "Synthetic News", "http://synthetic.example/logos/news.png")
            .channel("synthetic-movies-hd", "Synthetic Movies HD")
            .channel("Synthetic.Sport", "Synthetic Sport")
            .channel("synthetic.kids", "Синтетический Детский")
            .channel("synthetic.overlap", "Synthetic Overlap")
            .channel("synthetic.search", "Synthetic Search")
            .channel("synthetic.schedule", "Synthetic Schedule")
            .channel("synthetic.schedule2", "Synthetic Schedule Two");
        g.raw("  <programme start=\"" + EpgTestSupport.xmltv(n - 30 * MINUTE) + "\" stop=\"" + EpgTestSupport.xmltv(n + 30 * MINUTE)
            + "\" channel=\"synthetic.news\"><title lang=\"en\">Synthetic Morning News</title><title lang=\"fr\">Synthetic second title (ignored)</title>"
            + "<desc>Synthetic headlines &amp; weather</desc><category>News</category><icon src=\"http://synthetic.example/art/news.jpg\"/>"
            + "<episode-num system=\"onscreen\">S01E02</episode-num><rating system=\"synthetic\"><value>PG</value></rating></programme>\n");
        g.programme("synthetic.news", n + 30 * MINUTE, n + 90 * MINUTE, "Synthetic Midday Report");
        g.raw("  <programme start=\"" + EpgTestSupport.xmltv(n + 90 * MINUTE) + "\" stop=\"" + EpgTestSupport.xmltv(n + 120 * MINUTE)
            + "\" channel=\"synthetic.news\"><desc>A programme without a title</desc></programme>\n");
        g.programme("synthetic.news", n - 72 * HOUR, n - 71 * HOUR, "Synthetic Archive (outside retention)");
        g.programme("synthetic.news", n + 20 * 24 * HOUR, n + 20 * 24 * HOUR + HOUR, "Synthetic Far Future (outside retention)");
        g.raw("  <programme start=\"202601011200\" stop=\"20260101130000 +0000\" channel=\"synthetic.news\"><title>Synthetic invalid time</title></programme>\n");
        g.raw("  <programme start=\"" + EpgTestSupport.xmltv(n) + "\" stop=\"" + EpgTestSupport.xmltv(n + HOUR)
            + "\" channel=\"synthetic.undeclared\"><title>Synthetic undeclared channel</title></programme>\n");
        g.programme("synthetic-movies-hd", n - HOUR, n + HOUR, "Synthetic Feature Film");
        g.programme("synthetic-movies-hd", n + HOUR, n + 3 * HOUR, "Synthetic Double Bill");
        g.programme("Synthetic.Sport", n - 15 * MINUTE, n + 45 * MINUTE, "Synthetic Match Live");
        g.programme("synthetic.kids", n - 45 * MINUTE, n + 15 * MINUTE, "Синтетический мультфильм");
        g.programme("synthetic.overlap", n - HOUR, n + HOUR, "Synthetic Long Show");
        g.programme("synthetic.overlap", n - 30 * MINUTE, n + 30 * MINUTE, "Synthetic Short Show");
        g.programme("synthetic.overlap", n + HOUR, n + 2 * HOUR, "Synthetic Late Show");
        g.programme("synthetic.overlap", n + HOUR, n + 90 * MINUTE, "Synthetic Late Show");
        String[] titles = { "Synthetic 100% Live", "Synthetic 100 Percent", "Synthetic a_b Special", "Synthetic axb Special",
            "Synthetic C:\\path Show" };
        for (int i = 0; i < titles.length; i++) g.programme("synthetic.search", n + (2 + i) * HOUR, n + (3 + i) * HOUR, titles[i]);
        long first = n - 800 * MINUTE;
        for (int i = 0; i < 600; i++) g.programme("synthetic.schedule", first + i * 2 * MINUTE, first + (i + 1) * 2 * MINUTE, "Synthetic Slot " + i);
        for (int i = 0; i < 750; i++) g.programme("synthetic.schedule2", first + i * 2 * MINUTE, first + (i + 1) * 2 * MINUTE, "Synthetic Slot " + i);
        return g.build();
    }

    /** Stands for {@link #INVALID_UTF8} in guide B's text. */
    private static final String INVALID_MARK = "@INVALID@";
    /**
     * Bytes that are not UTF-8: Latin-1 letters, a cut 3-byte sequence and an encoded surrogate.
     * Each maximal invalid subpart reads as one U+FFFD (desktop, Node's Buffer.toString, Java).
     */
    private static final byte[] INVALID_UTF8 = { 'C', 'a', 'f', (byte) 0xE9, ' ', 'C', 'r', (byte) 0xE8, 'm', 'e', ' ', (byte) 0xE2,
        (byte) 0x82, ' ', (byte) 0xED, (byte) 0xA0, (byte) 0x80 };

    /** Guide B as bytes: UTF-8 except for {@link #INVALID_UTF8} in one channel name and one title. */
    static byte[] guideB() throws IOException {
        String xml = new EpgTestSupport.Guide()
            .channel("synthetic.news", "Synthetic News")
            .channel("synthetic.b-only", "Synthetic B Only")
            .channel("synthetic.invalid-utf8", "Synthetic " + INVALID_MARK)
            .programme("synthetic.news", NOW - 30 * MINUTE, NOW + 30 * MINUTE, "Synthetic News from B")
            .programme("synthetic.b-only", NOW - HOUR, NOW + HOUR, "Synthetic B Exclusive")
            .programme("synthetic.invalid-utf8", NOW + HOUR, NOW + 2 * HOUR, "Synthetic Show " + INVALID_MARK)
            .build();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        String[] parts = xml.split(INVALID_MARK, -1);
        for (int i = 0; i < parts.length; i++) {
            if (i > 0) out.write(INVALID_UTF8);
            out.write(parts[i].getBytes(EpgTestSupport.UTF8));
        }
        return out.toByteArray();
    }

    // ------------------------------------------------------------------- cases

    static final class Case {
        final String name;
        final String method;
        final String route;
        final Object body;

        Case(String name, String method, String route, Object body) {
            this.name = name;
            this.method = method;
            this.route = route;
            this.body = body;
        }
    }

    private static Map<String, Object> body(Object... keyValues) {
        Map<String, Object> out = Json.object();
        for (int i = 0; i + 1 < keyValues.length; i += 2) out.put((String) keyValues[i], keyValues[i + 1]);
        return out;
    }

    private static List<Object> items(Object... values) {
        return new ArrayList<Object>(Arrays.asList(values));
    }

    private static List<Object> padded(int unknown, Object... tail) {
        List<Object> out = new ArrayList<Object>();
        for (int i = 0; i < unknown; i++) out.add("Synthetic Unknown " + i);
        out.addAll(Arrays.asList(tail));
        return out;
    }

    static List<Case> cases() {
        Long now = Long.valueOf(NOW);
        Long from = Long.valueOf(NOW - HOUR);
        Long to = Long.valueOf(NOW + 2 * HOUR);
        List<Object> keys = items("synthetic.news", "synthetic movies hd", "SYNTHETIC.SPORT", "синтетический детский", "Synthetic Unknown",
            "synthetic.overlap", "  synthetic.news  ", "", "synthetic.b-only");
        List<Case> c = new ArrayList<Case>();
        c.add(new Case("current-ladder-and-ties", "POST", "current", body("channelIds", keys, "nowMs", now)));
        c.add(new Case("current-scoped", "POST", "current", body("channelIds", keys, "sourceUrls", items(A), "nowMs", now)));
        c.add(new Case("current-unknown-source", "POST", "current", body("channelIds", items("synthetic.news"),
            "sourceUrls", items("http://synthetic.example/epg/missing.xml"), "nowMs", now)));
        c.add(new Case("current-stop-boundary", "POST", "current", body("channelIds", items("synthetic.news", "Synthetic.Sport"),
            "sourceUrls", items(A), "nowMs", Long.valueOf(NOW + 30 * MINUTE))));
        c.add(new Case("current-over-cap", "POST", "current", body("channelIds", padded(500, "synthetic.news"), "nowMs", now)));
        c.add(new Case("metadata", "POST", "metadata", body("channelIds", keys)));
        c.add(new Case("metadata-scoped", "POST", "metadata", body("channelIds", items("synthetic.news", "synthetic.b-only"),
            "sourceUrls", items(B, A))));
        c.add(new Case("channel-programs-encoding", "POST", "channel-programs", body("channelId", "synthetic.news",
            "sourceUrls", items(A), "nowMs", now)));
        c.add(new Case("channel-programs-split-few-upcoming", "POST", "channel-programs", body("channelId", "Synthetic Schedule", "nowMs", now)));
        c.add(new Case("channel-programs-split-250-250", "POST", "channel-programs", body("channelId", "synthetic.schedule2", "nowMs", now)));
        c.add(new Case("channel-programs-unmatched", "POST", "channel-programs", body("channelId", "Synthetic Unknown", "nowMs", now)));
        c.add(new Case("window", "POST", "window", body("channelIds", items("synthetic.overlap", "synthetic movies hd", "Synthetic Unknown"),
            "fromMs", from, "toMs", to)));
        c.add(new Case("window-over-cap", "POST", "window", body("channelIds", padded(100, "synthetic.overlap"), "fromMs", from, "toMs", to)));
        c.add(new Case("window-invalid", "POST", "window", body("channelIds", items("synthetic.overlap"), "fromMs", to, "toMs", from)));
        c.add(new Case("coverage", "POST", "coverage", body("channelIds", keys, "fromMs", Long.valueOf(NOW + 2 * HOUR),
            "toMs", Long.valueOf(NOW + 4 * HOUR))));
        c.add(new Case("coverage-over-cap", "POST", "coverage", body("channelIds", padded(2000, "synthetic.news"), "fromMs", from, "toMs", to)));
        c.add(new Case("coverage-invalid", "POST", "coverage", body("channelIds", keys, "fromMs", now, "toMs", now)));
        c.add(new Case("search-percent", "POST", "search", body("term", "100%")));
        c.add(new Case("search-underscore", "POST", "search", body("term", "a_b")));
        c.add(new Case("search-backslash", "POST", "search", body("term", "C:\\path")));
        c.add(new Case("search-ascii-case", "POST", "search", body("term", "SYNTHETIC 100", "limit", Integer.valueOf(1))));
        c.add(new Case("search-non-ascii-case", "POST", "search", body("term", "синтетический")));
        c.add(new Case("search-non-ascii-exact", "POST", "search", body("term", "Синтетический")));
        c.add(new Case("search-desc-and-limit", "POST", "search", body("term", "synthetic", "limit", Integer.valueOf(3))));
        c.add(new Case("search-empty", "POST", "search", body("term", "  ")));
        c.add(new Case("error-invalid-json", "POST", "current", "{\"channelIds\":"));
        c.add(new Case("error-not-an-object", "POST", "metadata", items("synthetic.news")));
        c.add(new Case("error-missing-channel-ids", "POST", "window", body("fromMs", from, "toMs", to)));
        c.add(new Case("error-bad-number", "POST", "coverage", body("channelIds", items("synthetic.news"), "fromMs", "soon", "toMs", to)));
        c.add(new Case("error-missing-term", "POST", "search", body("limit", Integer.valueOf(5))));
        c.add(new Case("metadata-invalid-utf8", "POST", "metadata", body("channelIds", items("synthetic.invalid-utf8"))));
        c.add(new Case("channel-programs-invalid-utf8", "POST", "channel-programs", body("channelId", "synthetic.invalid-utf8",
            "nowMs", now)));
        return c;
    }

    // ------------------------------------------------------------------ replay

    /** Serves the fixture guides for their synthetic URLs (no network). */
    static final class FileFetcher extends HttpFetcher {
        private final File dir;

        FileFetcher(File dir) {
            this.dir = dir;
        }

        @Override
        public void stream(String url, Map<String, String> headers, int timeoutMs, long cap, Cancellable cancel, BodyConsumer consumer)
            throws ProviderException, ConsumerException {
            String file = url.equals(A) ? "guide.xml" : url.equals(B) ? "guide-b.xml" : null;
            if (file == null) throw new ProviderException(404, "Not Found");
            try (InputStream in = new FileInputStream(new File(dir, file))) {
                consumer.accept(in, "application/xml");
            } catch (Exception e) {
                throw new ConsumerException(e);
            }
        }
    }

    /** A service holding both fixture guides, imported at their manifest times. */
    static EpgService load(File fixtures, EpgTestSupport.Clock clock) throws Exception {
        EpgService service = EpgTestSupport.service(new File(EpgTestSupport.tempDir("vectors"), "epg.db"), new FileFetcher(fixtures),
            clock, new EpgTestSupport.Log(), EpgTestSupport.fastOptions());
        List<String> none = new ArrayList<String>();
        clock.now.set(A_IMPORTED);
        service.importUrls(EpgTestSupport.list(A), none, false);
        EpgTestSupport.awaitIdle(service, 20_000);
        clock.now.set(B_IMPORTED);
        service.importUrls(EpgTestSupport.list(B), none, false);
        Map<String, Object> status = EpgTestSupport.awaitIdle(service, 20_000);
        assertEquals("A imported", "idle", EpgServiceTest.field(status, A, "state"));
        assertEquals("B imported", "idle", EpgServiceTest.field(status, B, "state"));
        clock.now.set(NOW);
        return service;
    }

    static Map<String, Object> run(EpgRoutes routes, Case c) {
        String text = c.body instanceof String ? (String) c.body : Json.write(c.body);
        EpgRoutes.Answer answer = routes.handle(c.method, EpgContract.PREFIX + c.route, text);
        Map<String, Object> out = Json.object();
        out.put("name", c.name);
        out.put("method", c.method);
        out.put("route", EpgContract.PREFIX + c.route);
        out.put("body", c.body);
        out.put("status", Integer.valueOf(answer.status));
        out.put("response", answer.body);
        return out;
    }

    /** Key order and number spelling do not matter; array order does. */
    @SuppressWarnings("unchecked")
    static Object canonical(Object value) {
        if (value instanceof Map) {
            Map<String, Object> sorted = new TreeMap<String, Object>();
            for (Map.Entry<String, Object> e : ((Map<String, Object>) value).entrySet()) sorted.put(e.getKey(), canonical(e.getValue()));
            return sorted;
        }
        if (value instanceof List) {
            List<Object> out = new ArrayList<Object>();
            for (Object item : (List<Object>) value) out.add(canonical(item));
            return out;
        }
        if (value instanceof Number) return Double.valueOf(((Number) value).doubleValue());
        return value;
    }

    static String read(File file) throws IOException {
        return new String(readBytes(file), EpgTestSupport.UTF8);
    }

    static byte[] readBytes(File file) throws IOException {
        try (InputStream in = new FileInputStream(file)) {
            return GuideStreamsTest.readAll(in);
        }
    }

    public void testVectorsReplayAgainstTheJavaBackend() throws Exception {
        File dir = fixtureDir();
        assertEquals("guide.xml is the generated one", guideA(), read(new File(dir, "guide.xml")));
        assertTrue("guide-b.xml is the generated one", Arrays.equals(guideB(), readBytes(new File(dir, "guide-b.xml"))));
        EpgService service = load(dir, new EpgTestSupport.Clock());
        try {
            EpgRoutes routes = new EpgRoutes(service);
            List<Case> cases = cases();
            File[] files = new File(dir, "cases").listFiles();
            assertEquals("one file per case", Integer.valueOf(cases.size()), Integer.valueOf(files == null ? 0 : files.length));
            for (int i = 0; i < cases.size(); i++) {
                File file = new File(dir, "cases/" + fileName(i, cases.get(i)));
                assertTrue("case file " + file.getName(), file.isFile());
                Object expected = canonical(Json.parse(read(file)));
                Object actual = canonical(Json.parse(Json.write(run(routes, cases.get(i)))));
                assertEquals("vector " + file.getName(), Json.write(expected), Json.write(actual));
            }
        } finally {
            service.close();
        }
    }

    static String fileName(int index, Case c) {
        return (index + 1 < 10 ? "0" : "") + (index + 1) + "-" + c.name + ".json";
    }

    /** Regenerates the vectors: {@code java ... EpgContractVectorsTest [dir]}. */
    public static void main(String[] args) throws Exception {
        File dir = args.length > 0 ? new File(args[0]) : fixtureDir();
        File casesDir = new File(dir, "cases");
        if (!casesDir.isDirectory() && !casesDir.mkdirs()) throw new IOException("cannot create " + casesDir);
        File[] old = casesDir.listFiles();
        if (old != null) for (File f : old) if (!f.delete()) throw new IOException("cannot delete " + f);
        write(new File(dir, "guide.xml"), guideA());
        write(new File(dir, "guide-b.xml"), guideB());
        Map<String, Object> manifest = Json.object();
        manifest.put("nowMs", Long.valueOf(NOW));
        List<Object> sources = new ArrayList<Object>();
        sources.add(body("url", A, "file", "guide.xml", "importedAtMs", Long.valueOf(A_IMPORTED)));
        sources.add(body("url", B, "file", "guide-b.xml", "importedAtMs", Long.valueOf(B_IMPORTED)));
        manifest.put("sources", sources);
        write(new File(dir, "manifest.json"), JsonPretty.write(manifest));
        EpgService service = load(dir, new EpgTestSupport.Clock());
        try {
            EpgRoutes routes = new EpgRoutes(service);
            List<Case> cases = cases();
            for (int i = 0; i < cases.size(); i++) {
                write(new File(casesDir, fileName(i, cases.get(i))), JsonPretty.write(run(routes, cases.get(i))));
            }
        } finally {
            service.close();
        }
        System.out.println("wrote " + cases().size() + " vectors to " + dir);
        System.exit(0);
    }

    static void write(File file, String text) throws IOException {
        write(file, text.getBytes(EpgTestSupport.UTF8));
    }

    static void write(File file, byte[] bytes) throws IOException {
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
    }
}
