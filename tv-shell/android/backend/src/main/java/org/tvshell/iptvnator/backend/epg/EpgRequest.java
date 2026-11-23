package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.tvshell.iptvnator.backend.Json;

/**
 * Request body validation for the EPG routes. A body is a JSON object; lists are arrays of
 * strings, trimmed, deduplicated (first kept) with blanks dropped; numbers are finite and
 * floored to integer milliseconds. A wrong type is a 400 whose message names the field only.
 */
final class EpgRequest {

    /** Largest |epoch ms| JavaScript dates accept; a nowMs beyond it means "the server's clock". */
    static final double MAX_TIME_MS = 8.64e15;

    static final class Invalid extends Exception {
        private static final long serialVersionUID = 1L;
        final String code;

        Invalid(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private EpgRequest() {
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> object(String body) throws Invalid {
        Object parsed;
        try {
            parsed = Json.parse(body == null ? "" : body);
        } catch (RuntimeException e) {
            throw new Invalid("invalid_json", "Request body is not valid JSON");
        }
        if (!(parsed instanceof Map)) throw new Invalid("invalid_body", "Request body must be a JSON object");
        return (Map<String, Object>) parsed;
    }

    /** The cleaned list, or null when the field is absent or null and not required. */
    static List<String> strings(Map<String, Object> body, String field, boolean required) throws Invalid {
        Object value = body.get(field);
        if (value == null) {
            if (required) throw new Invalid("invalid_body", field + " must be an array of strings");
            return null;
        }
        if (!(value instanceof List)) throw new Invalid("invalid_body", field + " must be an array of strings");
        Set<String> out = new LinkedHashSet<String>();
        for (Object item : (List<?>) value) {
            if (!(item instanceof String)) throw new Invalid("invalid_body", field + " must be an array of strings");
            String trimmed = ((String) item).trim();
            if (!trimmed.isEmpty()) out.add(trimmed);
        }
        return new ArrayList<String>(out);
    }

    static <T> List<T> head(List<T> items, int cap) {
        return items.size() <= cap ? items : new ArrayList<T>(items.subList(0, cap));
    }

    static String string(Map<String, Object> body, String field, boolean required) throws Invalid {
        Object value = body.get(field);
        if (value == null && !required) return null;
        if (!(value instanceof String)) throw new Invalid("invalid_body", field + " must be a string");
        return ((String) value).trim();
    }

    static Boolean bool(Map<String, Object> body, String field) throws Invalid {
        Object value = body.get(field);
        if (value == null) return null;
        if (!(value instanceof Boolean)) throw new Invalid("invalid_body", field + " must be a boolean");
        return (Boolean) value;
    }

    /** A finite number floored to a long, or null when absent. */
    static Long number(Map<String, Object> body, String field, boolean required) throws Invalid {
        Object value = body.get(field);
        if (value == null && !required) return null;
        if (!(value instanceof Number)) throw new Invalid("invalid_body", field + " must be a number");
        double d = ((Number) value).doubleValue();
        if (Double.isNaN(d) || Double.isInfinite(d)) throw new Invalid("invalid_body", field + " must be a number");
        if (Math.abs(d) > MAX_TIME_MS) return Long.valueOf(d > 0 ? Long.MAX_VALUE : Long.MIN_VALUE);
        return Long.valueOf((long) Math.floor(d));
    }
}
