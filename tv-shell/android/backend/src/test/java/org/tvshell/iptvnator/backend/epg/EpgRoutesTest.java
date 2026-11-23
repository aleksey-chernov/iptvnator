package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.HOUR;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.NOW;

import java.io.File;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.Json;
import org.tvshell.iptvnator.backend.WebBackend;

/** /v1/epg/* through WebBackend: validation, caps, status codes and error envelopes. */
public class EpgRoutesTest {

    /** A SqlDb whose reads can be made to fail, for the 5xx paths. */
    static final class FailingDb implements SqlDb {
        final JdbcSqlDb db;
        volatile boolean failReads;

        FailingDb(JdbcSqlDb db) {
            this.db = db;
        }

        @Override
        public void exec(String sql, Object... args) {
            db.exec(sql, args);
        }

        @Override
        public String pragma(String sql) {
            return db.pragma(sql);
        }

        @Override
        public Rows query(String sql, Object... args) {
            if (failReads && sql.contains("epg_programmes")) throw new SqlException("synthetic disk failure", null);
            return db.query(sql, args);
        }

        @Override
        public Stmt prepare(String sql) {
            return db.prepare(sql);
        }

        @Override
        public void transaction(Runnable body) {
            db.transaction(body);
        }

        @Override
        public void close() {
            db.close();
        }
    }

    static WebBackend.Response call(WebBackend backend, String method, String route, String body) {
        return backend.handle(method, "/v1/epg/" + route, null, body);
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> json(WebBackend.Response response) {
        return (Map<String, Object>) Json.parse(response.bodyText());
    }

    static void assertError(String what, WebBackend.Response response, int status, String code) {
        assertEquals(what + " status", Integer.valueOf(status), Integer.valueOf(response.status));
        Map<String, Object> body = json(response);
        assertEquals(what + " envelope status", Integer.valueOf(status), Integer.valueOf(((Number) body.get("status")).intValue()));
        assertEquals(what + " code", code, body.get("code"));
        String message = (String) body.get("message");
        assertTrue(what + " message without values: " + message, message != null && !message.contains("://") && !message.contains("synthetic"));
    }

    public void testWithoutAnEpgServiceTheRoutesAre404() {
        WebBackend backend = new WebBackend(new HttpFetcher(), "/api");
        assertEquals("no EPG", Integer.valueOf(404), Integer.valueOf(call(backend, "GET", "status", null).status));
        assertEquals("instance probe unchanged", Integer.valueOf(404), Integer.valueOf(backend.handle("GET", "/v1/instance", null, null).status));
    }

    public void testValidationAndEnvelopes() throws Exception {
        try (EpgServiceTest.Fixture f = new EpgServiceTest.Fixture("routes")) {
            String url = f.server.put("/synthetic-guide.xml", EpgServiceTest.guide("Synthetic", 3));
            WebBackend backend = new WebBackend(new HttpFetcher(), "/api", f.start());
            WebBackend.Response status = call(backend, "GET", "status", null);
            assertEquals("status", Integer.valueOf(200), Integer.valueOf(status.status));
            assertEquals("no-store", "no-store", status.headers.get("Cache-Control"));
            assertTrue("json", status.contentType.startsWith("application/json"));
            assertError("unknown route", call(backend, "GET", "nope", null), 404, "not_found");
            assertError("wrong method", call(backend, "GET", "current", null), 405, "method_not_allowed");
            assertError("bad json", call(backend, "POST", "current", "{bad"), 400, "invalid_json");
            assertError("empty body", call(backend, "POST", "current", ""), 400, "invalid_json");
            assertError("not an object", call(backend, "POST", "current", "[\"x\"]"), 400, "invalid_body");
            assertError("missing list", call(backend, "POST", "current", "{}"), 400, "invalid_body");
            assertError("list of numbers", call(backend, "POST", "current", "{\"channelIds\":[1]}"), 400, "invalid_body");
            assertError("urls as a string", call(backend, "POST", "import", "{\"urls\":\"" + url + "\"}"), 400, "invalid_body");
            assertError("force not boolean", call(backend, "POST", "import", "{\"urls\":[],\"force\":\"yes\"}"), 400, "invalid_body");
            assertError("window bounds", call(backend, "POST", "window", "{\"channelIds\":[],\"fromMs\":\"0\",\"toMs\":1}"), 400, "invalid_body");
            assertError("blank clear url", call(backend, "POST", "clear", "{\"url\":\"  \"}"), 400, "invalid_body");
            assertError("settings type", call(backend, "PUT", "settings", "{\"enabled\":1}"), 400, "invalid_body");
            StringBuilder big = new StringBuilder("{\"channelIds\":[");
            while (big.length() <= EpgContract.BODY_BYTES) big.append("\"Synthetic channel key\",");
            big.append("\"x\"]}");
            assertError("over 256 KiB", call(backend, "POST", "coverage", big.toString()), 413, "body_too_large");
            EpgRoutes.Answer refused = EpgRoutes.bodyTooLarge();
            assertEquals("the server's 413 before reading the body is the same envelope",
                call(backend, "POST", "coverage", big.toString()).bodyText(), Json.write(refused.body));
            WebBackend.Response accepted = call(backend, "POST", "import", "{\"urls\":[\"" + url + "\"]}");
            assertEquals("import is 202", Integer.valueOf(202), Integer.valueOf(accepted.status));
            EpgTestSupport.awaitIdle(f.service, 20_000);
            assertEquals("settings read", "{\"enabled\":true}", call(backend, "PUT", "settings", "{}").bodyText());
        }
    }

    @SuppressWarnings("unchecked")
    public void testCapsLimitsAndEmptyAnswers() throws Exception {
        try (EpgServiceTest.Fixture f = new EpgServiceTest.Fixture("caps")) {
            String url = f.server.put("/synthetic-guide.xml", EpgServiceTest.guide("Synthetic", 3));
            WebBackend backend = new WebBackend(new HttpFetcher(), "/api", f.start());
            f.importAndWait(url, false);
            StringBuilder keys = new StringBuilder("[\"synthetic.0\"");
            for (int i = 0; i < 2100; i++) keys.append(",\"Synthetic key ").append(i).append('"');
            keys.append(",\"synthetic.0\",\" \"]");
            String window = ",\"fromMs\":" + (NOW - HOUR) + ",\"toMs\":" + (NOW + HOUR);
            assertEquals("current: 500 keys", Integer.valueOf(500),
                Integer.valueOf(json(call(backend, "POST", "current", "{\"channelIds\":" + keys + ",\"nowMs\":" + NOW + "}")).size()));
            assertEquals("metadata: 500 keys", Integer.valueOf(500), Integer.valueOf(json(call(backend, "POST", "metadata", "{\"channelIds\":" + keys + "}")).size()));
            assertEquals("window: 100 keys", Integer.valueOf(100),
                Integer.valueOf(json(call(backend, "POST", "window", "{\"channelIds\":" + keys + window + "}")).size()));
            List<Object> covered = (List<Object>) Json.parse(call(backend, "POST", "coverage", "{\"channelIds\":" + keys + window + "}").bodyText());
            assertEquals("coverage", "[\"synthetic.0\"]", Json.write(covered));
            assertEquals("invalid window: {}", "{}", call(backend, "POST", "window", "{\"channelIds\":[\"synthetic.0\"],\"fromMs\":5,\"toMs\":5}").bodyText());
            assertEquals("invalid window: []", "[]", call(backend, "POST", "coverage", "{\"channelIds\":[\"synthetic.0\"],\"fromMs\":6,\"toMs\":5}").bodyText());
            assertEquals("empty term", "[]", call(backend, "POST", "search", "{\"term\":\"  \"}").bodyText());
            assertEquals("limit floor 1", Integer.valueOf(1),
                Integer.valueOf(((List<Object>) Json.parse(call(backend, "POST", "search", "{\"term\":\"Synthetic\",\"limit\":0}").bodyText())).size()));
            assertEquals("limit cap 50", Integer.valueOf(3),
                Integer.valueOf(((List<Object>) Json.parse(call(backend, "POST", "search", "{\"term\":\"Synthetic\",\"limit\":1000}").bodyText())).size()));
            assertEquals("blank channelId", "[]", call(backend, "POST", "channel-programs", "{\"channelId\":\" \"}").bodyText());
            String huge = "{\"channelIds\":[\"synthetic.0\"],\"nowMs\":1e300}";
            assertEquals("nowMs out of range: the server clock", Integer.valueOf(200), Integer.valueOf(call(backend, "POST", "current", huge).status));
            StringBuilder urls = new StringBuilder("[");
            for (int i = 0; i < 21; i++) urls.append(i == 0 ? "" : ",").append("\"http://synthetic.example/guide-").append(i).append(".xml\"");
            f.service.setEnabled(Boolean.FALSE);
            Map<String, Object> answer = json(call(backend, "POST", "import", "{\"urls\":" + urls + "]}"));
            assertEquals("21st URL rejected", "[\"http://synthetic.example/guide-20.xml\"]", Json.write(answer.get("rejected")));
            assertEquals("the rest skipped while disabled", Integer.valueOf(20), Integer.valueOf(((List<Object>) answer.get("skipped")).size()));
            assertEquals("clear all", "{\"success\":true}", call(backend, "POST", "clear", "{}").bodyText());
        }
    }

    public void testStorageUnavailableIs503AndAReadFailureIs500() throws Exception {
        final CountDownLatch release = new CountDownLatch(1);
        final File file = new File(EpgTestSupport.tempDir("unready"), "epg.db");
        final FailingDb[] opened = new FailingDb[1];
        EpgService.Options options = EpgTestSupport.fastOptions();
        options.readyWaitMs = 100;
        EpgService service = new EpgService(new EpgService.Opener() {
            @Override
            public SqlDb open() throws Exception {
                release.await(10, TimeUnit.SECONDS);
                opened[0] = new FailingDb(new JdbcSqlDb(file));
                return opened[0];
            }
        }, null, new HttpFetcher(), new EpgTestSupport.Log(), new EpgTestSupport.Clock(), options);
        WebBackend backend = new WebBackend(new HttpFetcher(), "/api", service);
        assertError("not ready", call(backend, "POST", "coverage", "{\"channelIds\":[\"x\"],\"fromMs\":0,\"toMs\":1}"), 503, EpgContract.STORAGE);
        release.countDown();
        options.readyWaitMs = 10_000;
        assertEquals("ready", Integer.valueOf(200), Integer.valueOf(call(backend, "GET", "status", null).status));
        try (EpgTestSupport.GuideServer server = new EpgTestSupport.GuideServer()) {
            String url = server.put("/synthetic-guide.xml", EpgServiceTest.guide("Synthetic", 2));
            service.importUrls(EpgTestSupport.list(url), EpgTestSupport.list(), false);
            EpgTestSupport.awaitIdle(service, 20_000);
        }
        String request = "{\"channelIds\":[\"synthetic.0\"],\"fromMs\":" + (NOW - HOUR) + ",\"toMs\":" + (NOW + HOUR) + "}";
        assertEquals("covered", "[\"synthetic.0\"]", call(backend, "POST", "coverage", request).bodyText());
        opened[0].failReads = true;
        assertError("coverage never [] on a storage error", call(backend, "POST", "coverage", request), 500, EpgContract.STORAGE);
        service.close();
    }
}
