package org.tvshell.iptvnator.backend.epg;

import java.util.List;
import java.util.Map;

import org.tvshell.iptvnator.backend.Json;

/** Two-space indented JSON for the committed contract vectors (scalars written by Json.write). */
final class JsonPretty {

    private JsonPretty() {
    }

    static String write(Object value) {
        StringBuilder sb = new StringBuilder();
        write(value, sb, "");
        return sb.append('\n').toString();
    }

    @SuppressWarnings("unchecked")
    private static boolean flat(Object value) {
        Iterable<Object> items;
        if (value instanceof Map) items = ((Map<String, Object>) value).values();
        else if (value instanceof List) items = (List<Object>) value;
        else return false;
        for (Object item : items) {
            if (item instanceof Map || item instanceof List) return false;
        }
        return true;
    }

    /** Objects and arrays of scalars (a programme, an error, a key list) stay on one line. */
    @SuppressWarnings("unchecked")
    private static void write(Object value, StringBuilder sb, String indent) {
        String inner = indent + "  ";
        if (flat(value) && indent.length() > 0) {
            sb.append(Json.write(value));
        } else if (value instanceof Map && !((Map<String, Object>) value).isEmpty()) {
            sb.append("{\n");
            boolean first = true;
            for (Map.Entry<String, Object> e : ((Map<String, Object>) value).entrySet()) {
                if (!first) sb.append(",\n");
                first = false;
                sb.append(inner).append(Json.write(e.getKey())).append(": ");
                write(e.getValue(), sb, inner);
            }
            sb.append('\n').append(indent).append('}');
        } else if (value instanceof List && !((List<Object>) value).isEmpty()) {
            sb.append("[\n");
            boolean first = true;
            for (Object item : (List<Object>) value) {
                if (!first) sb.append(",\n");
                first = false;
                sb.append(inner);
                write(item, sb, inner);
            }
            sb.append('\n').append(indent).append(']');
        } else {
            sb.append(Json.write(value));
        }
    }
}
