package org.tvshell.iptvnator.backend.epg;

import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.tvshell.iptvnator.backend.DiagnosticRedactor;
import org.tvshell.iptvnator.backend.Json;

/**
 * {@code /v1/epg/*}: the embedded EPG HTTP contract (embedded-epg.contract.ts). Validation,
 * caps and answers; WebBackend serialises the {@link Answer}. Errors are
 * {@code {message, status, code}} and never carry a URL or a value from the request.
 */
public final class EpgRoutes {

    private static final Charset UTF8 = Charset.forName("UTF-8");

    /** Status plus a JSON-ready body (maps, lists, strings, numbers, booleans, null). */
    public static final class Answer {
        public final int status;
        public final Object body;

        Answer(int status, Object body) {
            this.status = status;
            this.body = body;
        }
    }

    private static final Map<String, String> METHODS = new LinkedHashMap<String, String>();

    static {
        METHODS.put("status", "GET");
        METHODS.put("settings", "PUT");
        for (String route : new String[] { "retain", "import", "clear", "current", "metadata", "channel-programs", "window",
            "coverage", "search" }) {
            METHODS.put(route, "POST");
        }
    }

    private final EpgService service;

    public EpgRoutes(EpgService service) {
        this.service = service;
    }

    public Answer handle(String method, String path, String body) {
        String route = path.startsWith(EpgContract.PREFIX) ? path.substring(EpgContract.PREFIX.length()) : "";
        String expected = METHODS.get(route);
        if (expected == null) return error(404, "Not found", "not_found");
        if (!expected.equals(method)) return error(405, "Method not allowed", "method_not_allowed");
        if (body != null && body.length() > EpgContract.BODY_BYTES / 4 && body.getBytes(UTF8).length > EpgContract.BODY_BYTES) {
            return bodyTooLarge();
        }
        try {
            Map<String, Object> request = "GET".equals(method) ? new LinkedHashMap<String, Object>() : EpgRequest.object(body);
            return route(route, request);
        } catch (EpgRequest.Invalid e) {
            return error(400, e.getMessage(), e.code);
        } catch (EpgService.Unavailable e) {
            return error(503, "EPG storage is not available", EpgContract.STORAGE);
        } catch (RuntimeException e) {
            System.err.println("TvShell EPG: " + DiagnosticRedactor.redact(route + " failed: " + e.getClass().getSimpleName()));
            return error(500, "EPG storage failed", EpgContract.STORAGE);
        }
    }

    private Answer route(String route, Map<String, Object> request) throws EpgRequest.Invalid, EpgService.Unavailable {
        switch (route) {
            case "status":
                return ok(service.status());
            case "settings":
                return ok(service.setEnabled(EpgRequest.bool(request, "enabled")));
            case "retain":
                return ok(service.retain(EpgRequest.head(EpgRequest.strings(request, "urls", true), EpgContract.RETAIN_URLS)));
            case "import":
                return importUrls(request);
            case "clear":
                return clear(request);
            case "current": {
                List<String> keys = keys(request, EpgContract.CURRENT_KEYS);
                return ok(service.queries(sources(request)).current(keys, now(request)));
            }
            case "metadata":
                return ok(service.queries(sources(request)).metadata(keys(request, EpgContract.METADATA_KEYS)));
            case "channel-programs": {
                String key = EpgRequest.string(request, "channelId", true);
                long now = now(request);
                if (key.isEmpty()) return ok(new ArrayList<Object>());
                return ok(service.queries(sources(request)).channelPrograms(key, now));
            }
            case "window":
            case "coverage":
                return window(route, request);
            default:
                return search(request);
        }
    }

    private Answer importUrls(Map<String, Object> request) throws EpgRequest.Invalid, EpgService.Unavailable {
        List<String> urls = EpgRequest.strings(request, "urls", true);
        Boolean force = EpgRequest.bool(request, "force");
        List<String> head = EpgRequest.head(urls, EpgContract.IMPORT_URLS);
        List<String> overCap = new ArrayList<String>(urls.subList(head.size(), urls.size()));
        return new Answer(202, service.importUrls(head, overCap, force != null && force.booleanValue()));
    }

    private Answer clear(Map<String, Object> request) throws EpgRequest.Invalid, EpgService.Unavailable {
        String url = EpgRequest.string(request, "url", false);
        if (url != null && url.isEmpty()) throw new EpgRequest.Invalid("invalid_body", "url must not be blank");
        service.clear(url);
        Map<String, Object> out = Json.object();
        out.put("success", Boolean.TRUE);
        return ok(out);
    }

    private Answer window(String route, Map<String, Object> request) throws EpgRequest.Invalid, EpgService.Unavailable {
        boolean coverage = route.equals("coverage");
        List<String> keys = keys(request, coverage ? EpgContract.COVERAGE_KEYS : EpgContract.WINDOW_KEYS);
        long from = EpgRequest.number(request, "fromMs", true).longValue();
        long to = EpgRequest.number(request, "toMs", true).longValue();
        List<String> sources = sources(request);
        boolean valid = from < to && from != Long.MIN_VALUE && to != Long.MAX_VALUE && from != Long.MAX_VALUE && to != Long.MIN_VALUE;
        if (!valid) return ok(coverage ? new ArrayList<Object>() : Json.object());
        EpgQueries queries = service.queries(sources);
        return ok(coverage ? queries.coverage(keys, from, to) : queries.window(keys, from, to));
    }

    private Answer search(Map<String, Object> request) throws EpgRequest.Invalid, EpgService.Unavailable {
        String term = EpgRequest.string(request, "term", true);
        Long limit = EpgRequest.number(request, "limit", false);
        int n = limit == null ? EpgContract.SEARCH_LIMIT : (int) Math.max(1, Math.min(EpgContract.SEARCH_LIMIT, limit.longValue()));
        if (term.isEmpty()) return ok(new ArrayList<Object>());
        return ok(service.queries(null).search(term, n));
    }

    private static List<String> keys(Map<String, Object> request, int cap) throws EpgRequest.Invalid {
        return EpgRequest.head(EpgRequest.strings(request, "channelIds", true), cap);
    }

    private static List<String> sources(Map<String, Object> request) throws EpgRequest.Invalid {
        List<String> urls = EpgRequest.strings(request, "sourceUrls", false);
        return urls == null ? null : EpgRequest.head(urls, EpgContract.SOURCES);
    }

    private long now(Map<String, Object> request) throws EpgRequest.Invalid {
        Long now = EpgRequest.number(request, "nowMs", false);
        if (now == null || now.longValue() == Long.MAX_VALUE || now.longValue() == Long.MIN_VALUE) return service.now();
        return now.longValue();
    }

    private static Answer ok(Object body) {
        return new Answer(200, body);
    }

    /** The 413 answer; also sent by the HTTP server for a declared length over the cap, before reading the body. */
    public static Answer bodyTooLarge() {
        return error(413, "Request body is too large", "body_too_large");
    }

    static Answer error(int status, String message, String code) {
        Map<String, Object> body = Json.object();
        body.put("message", message);
        body.put("status", Integer.valueOf(status));
        body.put("code", code);
        return new Answer(status, body);
    }
}
