package org.tvshell.iptvnator.backend.epg;

/**
 * One guide source: its persisted row in {@code epg_sources} plus the transient import state.
 * Times are epoch ms, 0 meaning "never"; generations are 0 when absent. Guarded by EpgState.
 */
final class EpgSource {
    static final String IDLE = "idle";
    static final String QUEUED = "queued";
    static final String LOADING = "loading";
    static final String ERROR = "error";

    final String url;
    long seq;
    long activeGen;
    long importingGen;
    long generation;
    long lastRequestedAt;
    long lastAttemptAt;
    long lastSuccessAt;
    int channels;
    int programmes;
    String errorCode;
    String errorHost;

    String state = IDLE;
    boolean hasStats;
    int statsChannels;
    int statsProgrammes;

    EpgSource(String url) {
        this.url = url;
    }

    boolean busy() {
        return QUEUED.equals(state) || LOADING.equals(state);
    }

    /** Counts toward the source cap: every source but a placeholder refused for the cap. */
    boolean counted() {
        return activeGen > 0 || !EpgContract.TOO_MANY_SOURCES.equals(errorCode);
    }

    EpgSource copy() {
        EpgSource c = new EpgSource(url);
        c.seq = seq;
        c.activeGen = activeGen;
        c.importingGen = importingGen;
        c.generation = generation;
        c.lastRequestedAt = lastRequestedAt;
        c.lastAttemptAt = lastAttemptAt;
        c.lastSuccessAt = lastSuccessAt;
        c.channels = channels;
        c.programmes = programmes;
        c.errorCode = errorCode;
        c.errorHost = errorHost;
        c.state = state;
        c.hasStats = hasStats;
        c.statsChannels = statsChannels;
        c.statsProgrammes = statsProgrammes;
        return c;
    }
}
