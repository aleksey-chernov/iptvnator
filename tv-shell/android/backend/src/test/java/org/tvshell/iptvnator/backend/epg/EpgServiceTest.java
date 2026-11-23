package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.HOUR;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.MINUTE;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.NOW;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.list;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.TestMain;

/** Import queue, freshness, ownership, generations, startup cleanup, concurrency, reset. */
public class EpgServiceTest {

    private static final List<String> NONE = new ArrayList<String>();

    /** One service on a temp file, a guide server and the collected log. */
    static final class Fixture implements AutoCloseable {
        final File file;
        final EpgTestSupport.GuideServer server;
        final EpgTestSupport.Clock clock = new EpgTestSupport.Clock();
        final EpgTestSupport.Log log = new EpgTestSupport.Log();
        final EpgService.Options options = EpgTestSupport.fastOptions();
        final Faults faults = new Faults();
        EpgService service;

        Fixture(String name) throws IOException {
            file = new File(EpgTestSupport.tempDir(name), "epg.db");
            server = new EpgTestSupport.GuideServer();
        }

        EpgService start() {
            service = EpgTestSupport.service(new EpgService.Opener() {
                @Override
                public SqlDb open() {
                    return new FaultyDb(new JdbcSqlDb(file), faults);
                }
            }, file, new HttpFetcher(), clock, log, options);
            return service;
        }

        Map<String, Object> importAndWait(String url, boolean force) throws Exception {
            service.importUrls(list(url), NONE, force);
            return EpgTestSupport.awaitIdle(service, 20_000);
        }

        Set<Long> storedGenerations() {
            JdbcSqlDb reader = new JdbcSqlDb(file);
            try {
                return new TreeSet<Long>(EpgStore.storedGenerations(reader));
            } finally {
                reader.close();
            }
        }

        @Override
        public void close() {
            if (service != null) service.close();
            server.close();
            log.assertNoUrls();
        }
    }

    /** Faults a test arms on the fixture's database. */
    static final class Faults {
        /** Saves of the source list that carry an importing generation (the pre-import persist) left to fail. */
        final AtomicInteger failImportingSaves = new AtomicInteger();
        /** While set, every transaction waits for it to open. */
        final AtomicReference<CountDownLatch> gate = new AtomicReference<CountDownLatch>();
        final CountDownLatch held = new CountDownLatch(1);
    }

    /** A SqlDb that delegates to JdbcSqlDb and injects {@link Faults}. */
    static final class FaultyDb implements SqlDb {
        private final SqlDb db;
        private final Faults faults;

        FaultyDb(SqlDb db, Faults faults) {
            this.db = db;
            this.faults = faults;
        }

        @Override
        public void exec(String sql, Object... args) {
            if (sql.startsWith("INSERT INTO epg_sources") && args.length > 3 && args[3] != null
                && faults.failImportingSaves.getAndDecrement() > 0) {
                throw new SqlException("synthetic disk full", null);
            }
            db.exec(sql, args);
        }

        @Override
        public String pragma(String sql) {
            return db.pragma(sql);
        }

        @Override
        public Rows query(String sql, Object... args) {
            return db.query(sql, args);
        }

        @Override
        public Stmt prepare(String sql) {
            return db.prepare(sql);
        }

        @Override
        public void transaction(Runnable body) {
            CountDownLatch gate = faults.gate.get();
            if (gate != null) {
                faults.held.countDown();
                try {
                    gate.await(20, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            db.transaction(body);
        }

        @Override
        public void close() {
            db.close();
        }
    }

    static byte[] guide(String title, int channels) {
        EpgTestSupport.Guide guide = new EpgTestSupport.Guide();
        for (int i = 0; i < channels; i++) guide.channel("synthetic." + i, "Synthetic Channel " + i);
        for (int i = 0; i < channels; i++) guide.programme("synthetic." + i, NOW - HOUR, NOW + HOUR, title + " " + i);
        return guide.bytes();
    }

    @SuppressWarnings("unchecked")
    static List<String> strings(Map<String, Object> answer, String field) {
        return (List<String>) answer.get(field);
    }

    static Object field(Map<String, Object> status, String url, String name) {
        Map<String, Object> source = EpgTestSupport.source(status, url);
        return source == null ? null : source.get(name);
    }

    @SuppressWarnings("unchecked")
    static String currentTitle(EpgService service, String key) throws Exception {
        Object program = service.queries(null).current(list(key), NOW).get(key);
        return program == null ? null : (String) ((Map<String, Object>) program).get("title");
    }

    public void testImportPublishesAndStatusReportsIt() throws Exception {
        try (Fixture f = new Fixture("publish")) {
            String url = f.server.put("/synthetic-guide.xml.gz", EpgTestSupport.gzip(guide("Synthetic", 3)));
            f.start();
            Map<String, Object> answer = f.service.importUrls(list(url), NONE, false);
            assertEquals("accepted", list(url), strings(answer, "accepted"));
            Map<String, Object> status = EpgTestSupport.awaitIdle(f.service, 20_000);
            assertEquals("idle", "idle", field(status, url, "state"));
            assertEquals("generation", Long.valueOf(1), field(status, url, "generation"));
            assertEquals("lastSuccessAt", XmltvTime.iso(NOW), field(status, url, "lastSuccessAt"));
            assertEquals("channels", Integer.valueOf(3), field(status, url, "channels"));
            assertEquals("programmes", Integer.valueOf(3), field(status, url, "programmes"));
            assertEquals("revision", Long.valueOf(1), status.get("revision"));
            assertTrue("database size", ((Number) ((Map<?, ?>) status.get("totals")).get("databaseBytes")).longValue() > 0);
            assertEquals("totals", Long.valueOf(3), ((Map<?, ?>) status.get("totals")).get("programmes"));
            assertEquals("readable", "Synthetic 1", currentTitle(f.service, "Synthetic Channel 1"));
        }
    }

    public void testCoalescingFreshnessAndForce() throws Exception {
        try (Fixture f = new Fixture("fresh")) {
            final CountDownLatch release = new CountDownLatch(1);
            final byte[] body = guide("Synthetic", 2);
            EpgTestSupport.GuideServer.Route slow = new EpgTestSupport.GuideServer.Route();
            slow.body = new EpgTestSupport.GuideServer.Body() {
                @Override
                public void write(OutputStream out) throws IOException {
                    try {
                        release.await(10, TimeUnit.SECONDS);
                    } catch (InterruptedException e) {
                        throw new IOException(e);
                    }
                    out.write(body);
                }
            };
            String url = f.server.put("/synthetic-slow.xml", slow);
            f.start();
            f.service.importUrls(list(url), NONE, false);
            awaitState(f.service, url, "loading");
            Map<String, Object> again = f.service.importUrls(list(url, url + "?other"), NONE, true);
            assertEquals("coalesced, and a second source queued", list(url, url + "?other"), strings(again, "accepted"));
            assertEquals("no new generation while queued or running", Long.valueOf(1), field(again, url, "generation"));
            assertEquals("queue position", Integer.valueOf(1), field(again, url + "?other", "queuePosition"));
            release.countDown();
            EpgTestSupport.awaitIdle(f.service, 20_000);
            assertEquals("one download for the coalesced URL", Integer.valueOf(2), Integer.valueOf(f.server.requests.get()));
            assertEquals("fresh: skipped", list(url), strings(f.service.importUrls(list(url), NONE, false), "skipped"));
            Map<String, Object> forced = f.service.importUrls(list(url), NONE, true);
            assertEquals("force", list(url), strings(forced, "accepted"));
            assertEquals("new generation", Long.valueOf(3), field(forced, url, "generation"));
            EpgTestSupport.awaitIdle(f.service, 20_000);
            long success = NOW;
            f.clock.now.set(success + 13 * HOUR);
            assertEquals("stale after 12 h", list(url), strings(f.service.importUrls(list(url), NONE, false), "accepted"));
            EpgTestSupport.awaitIdle(f.service, 20_000);
            success = f.clock.now();
            f.clock.now.set(success - 5 * MINUTE);
            assertEquals("a little ahead is fresh", list(url), strings(f.service.importUrls(list(url), NONE, false), "skipped"));
            f.clock.now.set(success - 11 * MINUTE);
            assertEquals("a lastSuccessAt in the future is stale", list(url), strings(f.service.importUrls(list(url), NONE, false), "accepted"));
            EpgTestSupport.awaitIdle(f.service, 20_000);
        }
    }

    public void testRejectedUrlsAndDisabledSkips() throws Exception {
        try (Fixture f = new Fixture("reject")) {
            String url = f.server.put("/synthetic-guide.xml", guide("Synthetic", 1));
            f.start();
            List<String> bad = list("ftp://synthetic.example/guide.xml", "http://user:secret@synthetic.example/guide.xml", "not a url", "http://");
            Map<String, Object> answer = f.service.importUrls(bad, list("http://synthetic.example/over-cap.xml"), false);
            assertEquals("rejected", Integer.valueOf(5), Integer.valueOf(strings(answer, "rejected").size()));
            assertEquals("no source", Integer.valueOf(0), Integer.valueOf(((List<?>) answer.get("sources")).size()));
            f.service.setEnabled(Boolean.FALSE);
            Map<String, Object> skipped = f.service.importUrls(list(url), NONE, true);
            assertEquals("disabled: skipped", list(url), strings(skipped, "skipped"));
            assertEquals("enabled false", Boolean.FALSE, skipped.get("enabled"));
            f.service.setEnabled(Boolean.TRUE);
            f.importAndWait(url, false);
            assertEquals("imported once enabled", Integer.valueOf(1), Integer.valueOf(f.server.requests.get()));
        }
    }

    public void testRetainDropsUnownedSourcesAndTheirRows() throws Exception {
        try (Fixture f = new Fixture("retain")) {
            String a = f.server.put("/synthetic-a.xml", guide("Synthetic A", 2));
            String b = f.server.put("/synthetic-b.xml", guide("Synthetic B", 2));
            f.start();
            f.importAndWait(a, false);
            Map<String, Object> status = f.importAndWait(b, false);
            assertEquals("revision after two publishes", Long.valueOf(2), status.get("revision"));
            Map<String, Object> retained = f.service.retain(list(a));
            assertEquals("b dropped", null, EpgTestSupport.source(retained, b));
            assertEquals("revision moved", Long.valueOf(3), retained.get("revision"));
            assertEquals("same set: no move", Long.valueOf(3), f.service.retain(list(a)).get("revision"));
            assertEquals("a still answers", "Synthetic A 0", currentTitle(f.service, "Synthetic Channel 0"));
            awaitGenerations(f, "b's rows deleted", 1);
        }
    }

    static void awaitState(EpgService service, String url, String state) throws Exception {
        long deadline = System.currentTimeMillis() + 5000;
        while (!state.equals(field(service.status(), url, "state"))) {
            assertTrue("state " + state, System.currentTimeMillis() < deadline);
            Thread.sleep(5);
        }
    }

    private static void awaitGenerations(Fixture f, String what, long... expected) throws Exception {
        Set<Long> want = new TreeSet<Long>();
        for (long g : expected) want.add(Long.valueOf(g));
        long deadline = System.currentTimeMillis() + 10_000;
        while (!want.equals(f.storedGenerations())) {
            if (System.currentTimeMillis() > deadline) throw new TestMain.AssertionFailed(what + ": " + f.storedGenerations());
            Thread.sleep(20);
        }
    }

    public void testGenerationNeverDecreasesAcrossClearAndRestart() throws Exception {
        try (Fixture f = new Fixture("generation")) {
            String url = f.server.put("/synthetic-guide.xml", guide("Synthetic", 1));
            f.start();
            assertEquals("first", Long.valueOf(1), field(f.importAndWait(url, false), url, "generation"));
            f.service.clear(null);
            Map<String, Object> cleared = f.service.status();
            assertEquals("cleared", Integer.valueOf(0), Integer.valueOf(((List<?>) cleared.get("sources")).size()));
            assertEquals("nothing answers", null, currentTitle(f.service, "Synthetic Channel 0"));
            assertEquals("after clear", Long.valueOf(2), field(f.importAndWait(url, false), url, "generation"));
            f.service.close();
            f.start();
            assertEquals("after a restart", Long.valueOf(3), field(f.importAndWait(url, true), url, "generation"));
            awaitGenerations(f, "only the published generation remains", 3);
        }
    }

    public void testStartupDeletesUnpublishedGenerationsAndExpiresUnrequestedSources() throws Exception {
        try (Fixture f = new Fixture("startup")) {
            JdbcSqlDb db = new JdbcSqlDb(f.file);
            EpgSchema.migrate(db);
            EpgTestSupport.store(db, 3, guide("Synthetic active", 2), NOW);
            EpgTestSupport.store(db, 5, guide("Synthetic killed import", 2), NOW);
            EpgTestSupport.store(db, 7, guide("Synthetic orphan", 2), NOW);
            EpgTestSupport.store(db, 8, guide("Synthetic expired", 2), NOW);
            long old = NOW - 31L * 24 * HOUR;
            db.exec("INSERT INTO epg_sources(url, seq, active_gen, importing_gen, generation, last_requested_at, last_success_at,"
                + " channels, programmes) VALUES ('http://synthetic.example/a.xml', 1, 3, 5, 5, ?, ?, 2, 2)", Long.valueOf(NOW), Long.valueOf(NOW));
            db.exec("INSERT INTO epg_sources(url, seq, active_gen, generation, last_requested_at, last_success_at, channels, programmes)"
                + " VALUES ('http://synthetic.example/old.xml', 2, 8, 8, ?, ?, 2, 2)", Long.valueOf(old), Long.valueOf(old));
            db.exec("INSERT INTO epg_sources(url, seq, generation, last_requested_at) VALUES ('http://synthetic.example/kept.xml', 3, 9, ?)",
                Long.valueOf(old));
            db.exec("INSERT INTO epg_settings(key, value) VALUES ('retained', '[\"http://synthetic.example/kept.xml\"]')");
            db.close();
            f.start();
            Map<String, Object> status = f.service.status();
            assertEquals("importing_gen cleared", "idle", field(status, "http://synthetic.example/a.xml", "state"));
            assertEquals("unrequested for 30 days: expired", null, EpgTestSupport.source(status, "http://synthetic.example/old.xml"));
            assertTrue("retained: kept", EpgTestSupport.source(status, "http://synthetic.example/kept.xml") != null);
            assertEquals("still active", "Synthetic active 0", currentTitle(f.service, "Synthetic Channel 0"));
            awaitGenerations(f, "only the active generation remains", 3);
            String url = f.server.put("/synthetic-next.xml", guide("Synthetic", 1));
            assertEquals("generation continues past every stored one", Long.valueOf(10), field(f.importAndWait(url, false), url, "generation"));
        }
    }

    public void testFailuresKeepThePreviousGuide() throws Exception {
        try (Fixture f = new Fixture("failure")) {
            String url = f.server.put("/synthetic-guide.xml", guide("Synthetic", 2));
            f.start();
            f.importAndWait(url, false);
            EpgTestSupport.GuideServer.Route broken = new EpgTestSupport.GuideServer.Route();
            broken.status = 500;
            broken.bytes = new byte[0];
            f.server.put("/synthetic-guide.xml", broken);
            Map<String, Object> status = f.importAndWait(url, true);
            assertEquals("error", "error", field(status, url, "state"));
            assertEquals("code", EpgContract.HTTP_STATUS, field(status, url, "errorCode"));
            assertEquals("host only", "127.0.0.1", field(status, url, "errorHost"));
            assertEquals("previous guide stays", "Synthetic 1", currentTitle(f.service, "Synthetic Channel 1"));
            f.server.put("/synthetic-guide.xml", "<tv><channel id=\"x\"></tv>".getBytes(EpgTestSupport.UTF8));
            assertEquals("parse", EpgContract.PARSE_FAILED, field(f.importAndWait(url, true), url, "errorCode"));
            EpgTestSupport.Guide stale = new EpgTestSupport.Guide().channel("synthetic.0", "Synthetic Channel 0");
            for (int i = 0; i < 100; i++) stale.programme("synthetic.0", NOW - (400 + i) * 24 * HOUR, NOW - (400 + i) * 24 * HOUR + HOUR, "Old");
            stale.programme("synthetic.0", NOW, NOW + HOUR, "Only one current");
            f.server.put("/synthetic-guide.xml", stale.bytes());
            assertEquals("under 5 % kept: a clock not synced", EpgContract.EMPTY, field(f.importAndWait(url, true), url, "errorCode"));
            assertEquals("still the first guide", "Synthetic 1", currentTitle(f.service, "Synthetic Channel 1"));
            awaitGenerations(f, "failed generations deleted", 1);
        }
    }

    public void testSourceCap() throws Exception {
        try (Fixture f = new Fixture("cap")) {
            byte[] body = guide("Synthetic", 1);
            f.start();
            List<String> urls = new ArrayList<String>();
            for (int i = 0; i < EpgContract.SOURCES; i++) urls.add(f.server.put("/synthetic-" + i + ".xml", body));
            f.service.importUrls(urls, NONE, false);
            EpgTestSupport.awaitIdle(f.service, 30_000);
            String extra = f.server.put("/synthetic-extra.xml", body);
            Map<String, Object> answer = f.service.importUrls(list(extra), NONE, false);
            assertEquals("21st source", EpgContract.TOO_MANY_SOURCES, field(answer, extra, "errorCode"));
            assertEquals("state", "error", field(answer, extra, "state"));
            assertTrue("with a new generation", ((Number) field(answer, extra, "generation")).longValue() > EpgContract.SOURCES);
            f.service.retain(urls.subList(1, urls.size()));
            f.service.retain(urls.subList(1, urls.size()));
            Map<String, Object> retry = f.service.importUrls(list(extra), NONE, false);
            assertEquals("room again: queued", list(extra), strings(retry, "accepted"));
            assertTrue("no longer an error", !"error".equals(field(retry, extra, "state")));
            EpgTestSupport.awaitIdle(f.service, 20_000);
        }
    }

    /** Serves a guide slowly, in many pieces, so an import spans many batches. */
    static EpgTestSupport.GuideServer.Route slowGuide(final String title, final int channels, final int programmesPerChannel) {
        EpgTestSupport.GuideServer.Route route = new EpgTestSupport.GuideServer.Route();
        route.body = new EpgTestSupport.GuideServer.Body() {
            @Override
            public void write(OutputStream out) throws IOException {
                StringBuilder head = new StringBuilder("<?xml version=\"1.0\"?><tv>");
                for (int i = 0; i < channels; i++) head.append("<channel id=\"synthetic.").append(i).append("\"><display-name>Synthetic Channel ")
                    .append(i).append("</display-name></channel>");
                out.write(head.toString().getBytes(EpgTestSupport.UTF8));
                for (int p = 0; p < programmesPerChannel; p++) {
                    StringBuilder part = new StringBuilder();
                    long start = NOW - HOUR + (p == 0 ? 0 : HOUR + p * MINUTE);
                    for (int i = 0; i < channels; i++) {
                        part.append("<programme start=\"").append(EpgTestSupport.xmltv(start)).append("\" stop=\"")
                            .append(EpgTestSupport.xmltv(start + (p == 0 ? 2 * HOUR : MINUTE))).append("\" channel=\"synthetic.").append(i)
                            .append("\"><title>").append(title).append("</title></programme>");
                    }
                    out.write(part.toString().getBytes(EpgTestSupport.UTF8));
                    out.flush();
                    try {
                        Thread.sleep(2);
                    } catch (InterruptedException e) {
                        throw new IOException(e);
                    }
                }
                out.write("</tv>".getBytes(EpgTestSupport.UTF8));
            }
        };
        return route;
    }

    public void testReadersDuringAnImportSeeOneWholeGenerationAndNeverWait() throws Exception {
        try (Fixture f = new Fixture("readers")) {
            final int channels = 200;
            String url = f.server.put("/synthetic-guide.xml", slowGuide("Synthetic v1", channels, 1));
            f.start();
            f.importAndWait(url, false);
            f.server.put("/synthetic-guide.xml", slowGuide("Synthetic v2", channels, 150));
            final List<String> keys = new ArrayList<String>();
            for (int i = 0; i < channels; i++) keys.add("Synthetic Channel " + i);
            final AtomicReference<String> problem = new AtomicReference<String>();
            final AtomicLong slowest = new AtomicLong();
            final AtomicInteger readsWhileLoading = new AtomicInteger();
            final CountDownLatch stop = new CountDownLatch(1);
            final EpgService service = f.service;
            Thread reader = new Thread(new Runnable() {
                @Override
                @SuppressWarnings("unchecked")
                public void run() {
                    try {
                        while (stop.getCount() > 0) {
                            boolean loading = "loading".equals(field(service.status(), keysUrl(service), "state"));
                            long started = System.nanoTime();
                            Map<String, Object> current = service.queries(null).current(keys, NOW);
                            slowest.set(Math.max(slowest.get(), System.nanoTime() - started));
                            Set<String> titles = new TreeSet<String>();
                            for (Object program : current.values()) {
                                titles.add(program == null ? "null" : (String) ((Map<String, Object>) program).get("title"));
                            }
                            if (titles.size() != 1 || titles.contains("null")) problem.compareAndSet(null, titles.toString());
                            if (loading) readsWhileLoading.incrementAndGet();
                        }
                    } catch (Exception e) {
                        problem.compareAndSet(null, e.toString());
                    }
                }
            });
            reader.start();
            f.importAndWait(url, true);
            stop.countDown();
            reader.join(10_000);
            assertEquals("never a partial generation", null, problem.get());
            assertTrue("reads ran during the import: " + readsWhileLoading.get(), readsWhileLoading.get() > 5);
            assertTrue("no read waited a batch: " + slowest.get() / 1_000_000 + " ms", slowest.get() < 1_000_000_000L);
            assertEquals("the new guide", "Synthetic v2", currentTitle(f.service, "Synthetic Channel 7"));
            awaitGenerations(f, "the replaced generation goes after the grace period", 2);
        }
    }

    @SuppressWarnings("unchecked")
    static String keysUrl(EpgService service) throws Exception {
        List<Object> sources = (List<Object>) service.status().get("sources");
        return sources.isEmpty() ? "" : (String) ((Map<String, Object>) sources.get(0)).get("url");
    }

    /** Sends one space every 50 ms, forever: the download never stalls and never ends. */
    private static EpgTestSupport.GuideServer.Route trickle(final CountDownLatch release) {
        EpgTestSupport.GuideServer.Route route = new EpgTestSupport.GuideServer.Route();
        route.body = new EpgTestSupport.GuideServer.Body() {
            @Override
            public void write(OutputStream out) throws IOException {
                out.write("<tv>".getBytes(EpgTestSupport.UTF8));
                try {
                    while (!release.await(50, TimeUnit.MILLISECONDS)) {
                        out.write(' ');
                        out.flush();
                    }
                } catch (InterruptedException e) {
                    throw new IOException(e);
                }
            }
        };
        return route;
    }

    public void testWatchdogRule() {
        EpgService.Options options = new EpgService.Options();
        long ms = 1_000_000L;
        assertTrue("fresh progress", !EpgImportRun.overdue(1000 * ms, 999 * ms, 0, options));
        assertTrue("5 min without a byte", EpgImportRun.overdue(options.stallMs * ms + 2 * ms, ms, 0, options));
        assertTrue("30 min in all", EpgImportRun.overdue(options.wallMs * ms + ms, options.wallMs * ms, 0, options));
    }

    public void testWatchdogEndsAnEndlessDownloadAndClearCancels() throws Exception {
        try (Fixture f = new Fixture("watchdog")) {
            CountDownLatch release = new CountDownLatch(1);
            String url = f.server.put("/synthetic-endless.xml", trickle(release));
            f.options.wallMs = 400;
            f.start();
            long started = System.nanoTime();
            Map<String, Object> status = f.importAndWait(url, false);
            assertEquals("timeout", EpgContract.TIMEOUT, field(status, url, "errorCode"));
            assertTrue("stopped by the watchdog, not a read timeout", System.nanoTime() - started < 3_000_000_000L);
            f.options.wallMs = 60_000;
            f.service.importUrls(list(url), NONE, true);
            awaitState(f.service, url, "loading");
            started = System.nanoTime();
            f.service.clear(url);
            assertEquals("cleared at once", Integer.valueOf(0), Integer.valueOf(((List<?>) f.service.status().get("sources")).size()));
            String next = f.server.put("/synthetic-next.xml", guide("Synthetic", 1));
            f.importAndWait(next, false);
            assertTrue("the cancelled import released the queue quickly", System.nanoTime() - started < 4_000_000_000L);
            release.countDown();
        }
    }

    public void testResetErasesAndKeepsCountersMoving() throws Exception {
        try (Fixture f = new Fixture("reset")) {
            String url = f.server.put("/synthetic-guide.xml", guide("Synthetic", 2));
            f.start();
            f.importAndWait(url, false);
            f.service.reset();
            Map<String, Object> status = f.service.status();
            assertEquals("no sources", Integer.valueOf(0), Integer.valueOf(((List<?>) status.get("sources")).size()));
            assertTrue("revision kept moving", ((Number) status.get("revision")).longValue() >= 1);
            assertEquals("no rows", null, currentTitle(f.service, "Synthetic Channel 0"));
            assertEquals("generation continues", Long.valueOf(2), field(f.importAndWait(url, false), url, "generation"));
        }
    }

    public void testAFailedPreImportSaveEndsInAnErrorAndFreesTheQueue() throws Exception {
        try (Fixture f = new Fixture("persist-failure")) {
            String url = f.server.put("/synthetic-guide.xml", guide("Synthetic", 2));
            f.start();
            f.faults.failImportingSaves.set(1);
            f.service.importUrls(list(url), NONE, false);
            Map<String, Object> status = EpgTestSupport.awaitIdle(f.service, 5_000);
            assertEquals("error, not stuck loading", "error", field(status, url, "state"));
            assertEquals("storage", EpgContract.STORAGE, field(status, url, "errorCode"));
            assertEquals("the next import runs", "idle", field(f.importAndWait(url, true), url, "state"));
            assertEquals("and publishes", "Synthetic 1", currentTitle(f.service, "Synthetic Channel 1"));
        }
    }

    public void testAChangeAfterAResetIsSavedEvenWhenTheResetDroppedAQueuedSave() throws Exception {
        try (final Fixture f = new Fixture("reset-persist")) {
            f.start();
            f.service.status();
            CountDownLatch gate = new CountDownLatch(1);
            f.faults.gate.set(gate);
            f.service.setEnabled(Boolean.FALSE);
            assertTrue("a save holds the executor", f.faults.held.await(10, TimeUnit.SECONDS));
            f.service.setEnabled(Boolean.TRUE);
            final AtomicReference<Throwable> failure = new AtomicReference<Throwable>();
            Thread reset = new Thread(new Runnable() {
                @Override
                public void run() {
                    try {
                        f.service.reset();
                    } catch (Throwable e) {
                        failure.set(e);
                    }
                }
            }, "synthetic-reset");
            reset.start();
            long deadline = System.nanoTime() + 10_000_000_000L;
            while (reset.getState() != Thread.State.WAITING && System.nanoTime() < deadline) Thread.sleep(5);
            f.faults.gate.set(null);
            gate.countDown();
            reset.join(10_000);
            assertTrue("reset done: " + failure.get(), !reset.isAlive() && failure.get() == null);
            f.service.setEnabled(Boolean.FALSE);
            JdbcSqlDb reader = new JdbcSqlDb(f.file);
            try {
                String saved = null;
                for (long end = System.nanoTime() + 3_000_000_000L; !"false".equals(saved) && System.nanoTime() < end; Thread.sleep(20)) {
                    try (SqlDb.Rows rows = reader.query("SELECT value FROM epg_settings WHERE key = 'enabled'")) {
                        saved = rows.next() ? rows.getString(0) : null;
                    }
                }
                assertEquals("the setting changed after the reset is saved", "false", saved);
            } finally {
                reader.close();
            }
        }
    }

    public void testStorageNotReadyAnswersUnavailable() throws Exception {
        final CountDownLatch release = new CountDownLatch(1);
        final File file = new File(EpgTestSupport.tempDir("unavailable"), "epg.db");
        EpgService.Options options = EpgTestSupport.fastOptions();
        options.readyWaitMs = 200;
        EpgService slow = new EpgService(new EpgService.Opener() {
            @Override
            public SqlDb open() throws Exception {
                release.await(10, TimeUnit.SECONDS);
                return new JdbcSqlDb(file);
            }
        }, null, new HttpFetcher(), new EpgTestSupport.Log(), new EpgTestSupport.Clock(), options);
        long started = System.nanoTime();
        try {
            slow.status();
            throw new TestMain.AssertionFailed("not ready");
        } catch (EpgService.Unavailable expected) {
            assertTrue("bounded wait", System.nanoTime() - started < 2_000_000_000L);
        }
        release.countDown();
        options.readyWaitMs = 10_000;
        assertTrue("then ready", slow.status() != null);
        options.readyWaitMs = 200;
        slow.close();
        EpgService broken = new EpgService(new EpgService.Opener() {
            @Override
            public SqlDb open() throws Exception {
                throw new IllegalStateException("synthetic storage failure");
            }
        }, null, new HttpFetcher(), new EpgTestSupport.Log(), new EpgTestSupport.Clock(), options);
        try {
            broken.status();
            throw new TestMain.AssertionFailed("failed store");
        } catch (EpgService.Unavailable expected) {
            // 503 epg_storage
        }
        broken.close();
    }
}
