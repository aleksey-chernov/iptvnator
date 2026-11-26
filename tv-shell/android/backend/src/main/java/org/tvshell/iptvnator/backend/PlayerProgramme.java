package org.tvshell.iptvnator.backend;

import java.util.Map;

/**
 * What is on the live channel the built-in player opens, for its channel banner: the optional
 * {@code programme} of a {@code playNative} request,
 * {@code {now: {title, startMs, stopMs}, next: {title, startMs}}}, with the instants the app
 * shows (milliseconds since the epoch). Either part may be absent; an invalid part is dropped.
 * Titles are provider data: shown on screen, never logged.
 */
public final class PlayerProgramme {
    /** Matches the web side and the channel title: one line of at most 200 characters. */
    static final int TITLE_LIMIT = 200;
    /** Later than any real programme (year 2286); also keeps every sum below overflow. */
    private static final long MAX_MS = 10_000_000_000_000L;

    public final String nowTitle;
    public final long nowStart;
    public final long nowStop;
    public final String nextTitle;
    public final long nextStart;

    private PlayerProgramme(String nowTitle, long nowStart, long nowStop, String nextTitle, long nextStart) {
        this.nowTitle = nowTitle;
        this.nowStart = nowStart;
        this.nowStop = nowStop;
        this.nextTitle = nextTitle;
        this.nextStart = nextStart;
    }

    /**
     * The valid parts of a programme, or {@code null} when none is: "now" needs a title and
     * {@code 0 < start < stop}, "next" a title and a start after now's start.
     */
    public static PlayerProgramme of(String nowTitle, long nowStart, long nowStop, String nextTitle, long nextStart) {
        String now = title(nowTitle);
        boolean hasNow = !now.isEmpty() && inRange(nowStart) && inRange(nowStop) && nowStart < nowStop;
        String next = title(nextTitle);
        boolean hasNext = !next.isEmpty() && inRange(nextStart) && (!hasNow || nextStart > nowStart);
        if (!hasNow && !hasNext) return null;
        return new PlayerProgramme(hasNow ? now : null, hasNow ? nowStart : 0, hasNow ? nowStop : 0,
            hasNext ? next : null, hasNext ? nextStart : 0);
    }

    /** From the request's {@code programme} value (parsed JSON); {@code null} without one. */
    public static PlayerProgramme fromPayload(Object raw) {
        if (!(raw instanceof Map<?, ?>)) return null;
        Map<?, ?> programme = (Map<?, ?>) raw;
        Map<?, ?> now = programme.get("now") instanceof Map<?, ?> ? (Map<?, ?>) programme.get("now") : null;
        Map<?, ?> next = programme.get("next") instanceof Map<?, ?> ? (Map<?, ?>) programme.get("next") : null;
        return of(now == null ? null : text(now.get("title")), now == null ? 0 : millis(now.get("startMs")),
            now == null ? 0 : millis(now.get("stopMs")), next == null ? null : text(next.get("title")),
            next == null ? 0 : millis(next.get("startMs")));
    }

    /** The "now" line at {@code nowMs}: not once that programme has ended. */
    public boolean showsNow(long nowMs) {
        return nowTitle != null && nowMs < nowStop;
    }

    /** The "next" line at {@code nowMs}: not once that programme has started. */
    public boolean showsNext(long nowMs) {
        return nextTitle != null && nowMs < nextStart;
    }

    /** How far "now" has aired at {@code nowMs}, 0 to 1000. */
    public int progressPerMille(long nowMs) {
        if (nowTitle == null) return 0;
        long elapsed = Math.max(0, Math.min(nowStop - nowStart, nowMs - nowStart));
        return (int) (elapsed * 1000 / (nowStop - nowStart));
    }

    private static boolean inRange(long ms) {
        return ms > 0 && ms < MAX_MS;
    }

    private static long millis(Object value) {
        if (!(value instanceof Number)) return 0;
        double ms = ((Number) value).doubleValue();
        return Double.isFinite(ms) && ms > 0 && ms < MAX_MS ? Math.round(ms) : 0;
    }

    private static String text(Object value) {
        return value instanceof String ? (String) value : null;
    }

    /** One line of printable text, cut without splitting a surrogate pair. */
    static String title(String value) {
        if (value == null) return "";
        String line = value.replaceAll("[\\p{Cntrl}\\s]+", " ").trim();
        if (line.length() <= TITLE_LIMIT) return line;
        int end = Character.isHighSurrogate(line.charAt(TITLE_LIMIT - 1)) ? TITLE_LIMIT - 1 : TITLE_LIMIT;
        return line.substring(0, end).trim();
    }
}
