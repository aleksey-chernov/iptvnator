package org.tvshell.iptvnator.backend.epg;

/**
 * Text accumulated from SAX chunks up to a number of code points, so one huge text node
 * cannot grow the heap: leading XML whitespace (space, tab, CR, LF) is skipped, characters
 * past the limit are dropped as they arrive, trailing XML whitespace is trimmed at the end.
 */
final class BoundedText {

    private final StringBuilder text = new StringBuilder(256);
    private int limit;
    private int codePoints;
    private boolean leading;
    private boolean full;
    private boolean pendingHigh;

    void start(int maxCodePoints) {
        text.setLength(0);
        limit = maxCodePoints;
        codePoints = 0;
        leading = true;
        full = false;
        pendingHigh = false;
    }

    void append(char[] ch, int start, int length) {
        if (full) return;
        for (int i = start; i < start + length; i++) {
            char c = ch[i];
            if (leading) {
                if (isXmlSpace(c)) continue;
                leading = false;
            }
            if (pendingHigh && Character.isLowSurrogate(c)) {
                // Completes a code point already counted.
                text.append(c);
                pendingHigh = false;
                continue;
            }
            if (codePoints >= limit) {
                full = true;
                return;
            }
            text.append(c);
            codePoints++;
            pendingHigh = Character.isHighSurrogate(c);
        }
    }

    /** The text, trailing whitespace trimmed; null when empty. The buffer is reused (at most 2 x limit chars). */
    String finish() {
        int end = text.length();
        while (end > 0 && isXmlSpace(text.charAt(end - 1))) end--;
        return end == 0 ? null : text.substring(0, end);
    }

    /** {@code value} cut to {@code maxCodePoints} (attributes: no trimming). */
    static String cut(String value, int maxCodePoints) {
        if (value.length() <= maxCodePoints) return value;
        int end = value.offsetByCodePoints(0, Math.min(maxCodePoints, value.codePointCount(0, value.length())));
        return value.substring(0, end);
    }

    static boolean isXmlSpace(char c) {
        return c == ' ' || c == '\t' || c == '\n' || c == '\r';
    }
}
