package org.tvshell.iptvnator.backend.epg;

/**
 * Constants of the embedded EPG HTTP contract, mirrored from
 * libs/shared/interfaces/src/lib/embedded-epg.contract.ts (EMBEDDED_EPG_ROUTES,
 * EMBEDDED_EPG_LIMITS, EMBEDDED_EPG_ERROR_CODES). Keep both in step.
 */
public final class EpgContract {

    public static final String PREFIX = "/v1/epg/";

    public static final int IMPORT_URLS = 20;
    public static final int SOURCES = 20;
    public static final int RETAIN_URLS = 100;
    public static final int CURRENT_KEYS = 500;
    public static final int METADATA_KEYS = 500;
    public static final int WINDOW_KEYS = 100;
    public static final int COVERAGE_KEYS = 2000;
    public static final int CHANNEL_PROGRAMS = 500;
    public static final int CHANNEL_PROGRAMS_PAST = 250;
    public static final int SEARCH_LIMIT = 50;
    public static final int BODY_BYTES = 256 * 1024;
    public static final int FRESH_HOURS = 12;
    public static final int SQL_PARAMS = SqlDb.MAX_PARAMS;

    public static final String HTTP_STATUS = "epg_http_status";
    public static final String NETWORK = "epg_network";
    public static final String TIMEOUT = "epg_timeout";
    public static final String TOO_LARGE = "epg_too_large";
    public static final String PARSE_FAILED = "epg_parse_failed";
    public static final String EMPTY = "epg_empty";
    public static final String TOO_MANY_SOURCES = "epg_too_many_sources";
    public static final String INVALID_URL = "epg_invalid_url";
    public static final String STORAGE = "epg_storage";

    /** Not an error code: an import stopped by clear, retain, settings or reset. */
    static final String CANCELLED = "cancelled";

    private EpgContract() {
    }
}
