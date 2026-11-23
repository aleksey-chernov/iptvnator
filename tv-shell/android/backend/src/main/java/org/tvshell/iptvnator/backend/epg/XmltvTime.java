package org.tvshell.iptvnator.backend.epg;

/**
 * XMLTV times by arithmetic (no java.time on API 25). {@code YYYYMMDDhhmmss}, optionally
 * followed by whitespace and a {@code ±hhmm} offset; no offset means UTC. Anything else, or a
 * field out of range (month 1-12, day within the month, hour 0-23, minute and second 0-59,
 * offset hours 0-23 and minutes 0-59), is invalid.
 */
final class XmltvTime {

    /** Returned for an invalid time. */
    static final long INVALID = Long.MIN_VALUE;

    private static final long MINUTE_MS = 60_000L;
    private static final long HOUR_MS = 60 * MINUTE_MS;
    private static final long DAY_MS = 24 * HOUR_MS;

    private XmltvTime() {
    }

    static long parse(String raw) {
        if (raw == null) return INVALID;
        String s = raw.trim();
        if (s.length() < 14) return INVALID;
        for (int i = 0; i < 14; i++) if (!isDigit(s.charAt(i))) return INVALID;
        int year = number(s, 0, 4);
        int month = number(s, 4, 2);
        int day = number(s, 6, 2);
        int hour = number(s, 8, 2);
        int minute = number(s, 10, 2);
        int second = number(s, 12, 2);
        if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return INVALID;
        if (hour > 23 || minute > 59 || second > 59) return INVALID;
        long offsetMs = 0;
        int at = 14;
        while (at < s.length() && Character.isWhitespace(s.charAt(at))) at++;
        if (at < s.length()) {
            if (s.length() - at != 5) return INVALID;
            char sign = s.charAt(at);
            if (sign != '+' && sign != '-') return INVALID;
            for (int i = at + 1; i < at + 5; i++) if (!isDigit(s.charAt(i))) return INVALID;
            int offsetHours = number(s, at + 1, 2);
            int offsetMinutes = number(s, at + 3, 2);
            if (offsetHours > 23 || offsetMinutes > 59) return INVALID;
            offsetMs = (sign == '-' ? -1 : 1) * (offsetHours * HOUR_MS + offsetMinutes * MINUTE_MS);
        }
        long local = daysFromCivil(year, month, day) * DAY_MS + hour * HOUR_MS + minute * MINUTE_MS + second * 1000L;
        return local - offsetMs;
    }

    /** {@code yyyy-MM-ddTHH:mm:ss.SSSZ}, as JavaScript's toISOString for years 0-9999. */
    static String iso(long ms) {
        long days = Math.floorDiv(ms, DAY_MS);
        long inDay = ms - days * DAY_MS;
        long z = days + 719468;
        long era = (z >= 0 ? z : z - 146096) / 146097;
        long doe = z - era * 146097;
        long yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
        long doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        long mp = (5 * doy + 2) / 153;
        long day = doy - (153 * mp + 2) / 5 + 1;
        long month = mp < 10 ? mp + 3 : mp - 9;
        long year = yoe + era * 400 + (month <= 2 ? 1 : 0);
        StringBuilder sb = new StringBuilder(24);
        pad(sb, year, 4).append('-');
        pad(sb, month, 2).append('-');
        pad(sb, day, 2).append('T');
        pad(sb, inDay / HOUR_MS, 2).append(':');
        pad(sb, inDay / MINUTE_MS % 60, 2).append(':');
        pad(sb, inDay / 1000 % 60, 2).append('.');
        pad(sb, inDay % 1000, 3).append('Z');
        return sb.toString();
    }

    static long daysFromCivil(long year, int month, int day) {
        long y = month <= 2 ? year - 1 : year;
        long era = (y >= 0 ? y : y - 399) / 400;
        long yoe = y - era * 400;
        long doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
        long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097 + doe - 719468;
    }

    private static int daysInMonth(int year, int month) {
        if (month == 2) return (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 ? 29 : 28;
        return month == 4 || month == 6 || month == 9 || month == 11 ? 30 : 31;
    }

    private static StringBuilder pad(StringBuilder sb, long value, int width) {
        String digits = Long.toString(value);
        for (int i = digits.length(); i < width; i++) sb.append('0');
        return sb.append(digits);
    }

    private static boolean isDigit(char c) {
        return c >= '0' && c <= '9';
    }

    private static int number(String s, int from, int length) {
        int value = 0;
        for (int i = from; i < from + length; i++) value = value * 10 + (s.charAt(i) - '0');
        return value;
    }
}
