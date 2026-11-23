package org.tvshell.iptvnator.backend.epg;

import java.net.MalformedURLException;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.Json;

/**
 * The authoritative in-memory state of the EPG store: settings, sources, the FIFO import queue.
 * Routes change it at once and answer from it; the executor persists snapshots of it. Every
 * method runs under the EpgService lock (this object). Side effects that need the executor are
 * collected here ({@link #takeRetired}, {@link #takeImports}, {@link #dirty}).
 */
final class EpgState {

    static final long HOUR_MS = 60L * 60 * 1000;
    static final long FRESH_MS = EpgContract.FRESH_HOURS * HOUR_MS;
    static final long FUTURE_TOLERANCE_MS = 10L * 60 * 1000;
    static final long EXPIRY_MS = 30L * 24 * HOUR_MS;
    static final int MAX_URL_LENGTH = 8192;

    boolean enabled = true;
    long revision;
    long nextGen = 1;
    long nextSeq = 1;
    List<String> retained = new ArrayList<String>();
    final LinkedHashMap<String, EpgSource> sources = new LinkedHashMap<String, EpgSource>();
    final ArrayDeque<String> queue = new ArrayDeque<String>();
    EpgSource running;
    Cancellable runningCancel;
    boolean dirty;
    private final List<Long> retired = new ArrayList<Long>();
    private final List<Long> replaced = new ArrayList<Long>();
    private int imports;

    /** Applies a loaded snapshot; expires sources unrequested for 30 days and not retained. */
    void load(EpgStore.Snapshot s, long now) {
        enabled = s.enabled;
        revision = Math.max(revision, s.revision);
        nextGen = Math.max(nextGen, s.nextGen);
        retained = s.retained;
        sources.clear();
        queue.clear();
        Set<String> kept = new HashSet<String>(retained);
        for (EpgSource source : s.sources) {
            nextSeq = Math.max(nextSeq, source.seq + 1);
            nextGen = Math.max(nextGen, Math.max(source.generation, Math.max(source.activeGen, source.importingGen)) + 1);
            if (source.importingGen > 0) {
                // Killed while importing: the rows are an unpublished generation.
                retired.add(Long.valueOf(source.importingGen));
                source.importingGen = 0;
                dirty = true;
            }
            if (!kept.contains(source.url) && now - source.lastRequestedAt > EXPIRY_MS) {
                if (source.activeGen > 0) retired.add(Long.valueOf(source.activeGen));
                dirty = true;
                continue;
            }
            sources.put(source.url, source);
        }
    }

    EpgStore.Snapshot snapshot() {
        EpgStore.Snapshot s = new EpgStore.Snapshot();
        s.enabled = enabled;
        s.revision = revision;
        s.nextGen = nextGen;
        s.retained = new ArrayList<String>(retained);
        for (EpgSource source : sources.values()) s.sources.add(source.copy());
        return s;
    }

    Set<Long> activeGenerations() {
        Set<Long> gens = new HashSet<Long>();
        for (EpgSource source : sources.values()) if (source.activeGen > 0) gens.add(Long.valueOf(source.activeGen));
        if (running != null && running.importingGen > 0) gens.add(Long.valueOf(running.importingGen));
        return gens;
    }

    /** POST import: sorts every listed URL into accepted, skipped or rejected. */
    Map<String, Object> importUrls(List<String> urls, List<String> overCap, boolean force, long now) {
        List<String> accepted = new ArrayList<String>();
        List<String> skipped = new ArrayList<String>();
        List<String> rejected = new ArrayList<String>(overCap);
        for (String url : urls) {
            if (!validUrl(url)) {
                rejected.add(url);
                continue;
            }
            EpgSource source = sources.get(url);
            if (source != null) {
                source.lastRequestedAt = now;
                dirty = true;
            }
            if (!enabled) {
                skipped.add(url);
            } else if (source != null && source.busy()) {
                accepted.add(url);
            } else if (!force && source != null && fresh(source, now)) {
                skipped.add(url);
            } else {
                accepted.add(url);
                queue(source == null ? newSource(url, now) : source);
            }
        }
        Map<String, Object> answer = Json.object();
        answer.put("accepted", accepted);
        answer.put("skipped", skipped);
        answer.put("rejected", rejected);
        return answer;
    }

    private EpgSource newSource(String url, long now) {
        EpgSource source = new EpgSource(url);
        source.seq = nextSeq++;
        source.lastRequestedAt = now;
        sources.put(url, source);
        return source;
    }

    private void queue(EpgSource source) {
        source.generation = nextGen++;
        source.hasStats = false;
        dirty = true;
        int counted = 0;
        for (EpgSource other : sources.values()) if (other != source && other.counted()) counted++;
        if (source.activeGen == 0 && counted >= EpgContract.SOURCES) {
            source.state = EpgSource.ERROR;
            source.errorCode = EpgContract.TOO_MANY_SOURCES;
            source.errorHost = hostOf(source.url);
            return;
        }
        source.state = EpgSource.QUEUED;
        source.errorCode = null;
        source.errorHost = null;
        queue.add(source.url);
        imports++;
    }

    static boolean fresh(EpgSource source, long now) {
        long at = source.lastSuccessAt;
        return source.activeGen > 0 && at > 0 && at <= now + FUTURE_TOLERANCE_MS && now - at < FRESH_MS;
    }

    /** POST retain: drops every source outside {@code urls}; true when one was dropped. */
    boolean retain(List<String> urls) {
        retained = new ArrayList<String>(urls);
        dirty = true;
        Set<String> keep = new HashSet<String>(urls);
        boolean dropped = false;
        for (EpgSource source : new ArrayList<EpgSource>(sources.values())) {
            if (!keep.contains(source.url)) {
                drop(source);
                dropped = true;
            }
        }
        if (dropped) revision++;
        return dropped;
    }

    /** POST clear: one source, or all when {@code url} is null. */
    void clear(String url) {
        for (EpgSource source : new ArrayList<EpgSource>(sources.values())) {
            if (url == null || source.url.equals(url)) drop(source);
        }
        revision++;
        dirty = true;
    }

    private void drop(EpgSource source) {
        sources.remove(source.url);
        queue.remove(source.url);
        if (running == source) runningCancel.cancel(EpgContract.CANCELLED);
        if (source.activeGen > 0) retired.add(Long.valueOf(source.activeGen));
        dirty = true;
    }

    /** PUT settings: off cancels the running import and empties the queue. */
    void setEnabled(boolean value) {
        enabled = value;
        dirty = true;
        if (value) return;
        if (running != null) runningCancel.cancel(EpgContract.CANCELLED);
        for (String url : queue) {
            EpgSource source = sources.get(url);
            if (source != null) source.state = EpgSource.IDLE;
        }
        queue.clear();
    }

    /** The next queued source, now loading under its generation; null when none. */
    EpgSource startNext(long now, Cancellable cancel) {
        while (!queue.isEmpty()) {
            EpgSource source = sources.get(queue.poll());
            if (source == null || !EpgSource.QUEUED.equals(source.state)) continue;
            source.state = EpgSource.LOADING;
            source.importingGen = source.generation;
            source.lastAttemptAt = now;
            source.hasStats = true;
            source.statsChannels = 0;
            source.statsProgrammes = 0;
            running = source;
            runningCancel = cancel;
            dirty = true;
            return source;
        }
        return null;
    }

    /** The import of {@code source} stored a guide: publish it, retire the previous one. */
    void published(EpgSource source, EpgImporter.Outcome outcome, long now) {
        finishRun(source);
        long gen = source.importingGen;
        source.importingGen = 0;
        if (sources.get(source.url) != source) {
            retired.add(Long.valueOf(gen));
            return;
        }
        if (source.activeGen > 0) replaced.add(Long.valueOf(source.activeGen));
        source.activeGen = gen;
        source.lastSuccessAt = now;
        source.channels = outcome.channels;
        source.programmes = outcome.programmes;
        source.state = EpgSource.IDLE;
        source.errorCode = null;
        source.errorHost = null;
        revision++;
    }

    /** The import failed or was cancelled: the previous guide stays, the new rows go. */
    void failed(EpgSource source, String code) {
        finishRun(source);
        if (source.importingGen > 0) retired.add(Long.valueOf(source.importingGen));
        source.importingGen = 0;
        if (sources.get(source.url) != source) return;
        boolean cancelled = EpgContract.CANCELLED.equals(code);
        source.state = cancelled ? EpgSource.IDLE : EpgSource.ERROR;
        source.errorCode = cancelled ? null : code;
        source.errorHost = cancelled ? null : hostOf(source.url);
    }

    private void finishRun(EpgSource source) {
        if (running == source) {
            running = null;
            runningCancel = null;
        }
        source.hasStats = false;
        dirty = true;
    }

    /** Generations to delete now: never published, or their source was dropped. */
    List<Long> takeRetired() {
        List<Long> out = new ArrayList<Long>(retired);
        retired.clear();
        return out;
    }

    /** Generations a publish replaced: deleted after the read grace period (a reader may be on them). */
    List<Long> takeReplaced() {
        List<Long> out = new ArrayList<Long>(replaced);
        replaced.clear();
        return out;
    }

    int takeImports() {
        int n = imports;
        imports = 0;
        return n;
    }

    /** Active generations in scope order: {@code sourceUrls} order, else the most recent success first. */
    List<Long> scope(List<String> sourceUrls) {
        List<Long> gens = new ArrayList<Long>();
        if (sourceUrls != null && !sourceUrls.isEmpty()) {
            for (String url : sourceUrls) {
                EpgSource source = sources.get(url);
                if (source != null && source.activeGen > 0 && !gens.contains(Long.valueOf(source.activeGen))) {
                    gens.add(Long.valueOf(source.activeGen));
                }
            }
            return gens;
        }
        List<EpgSource> active = new ArrayList<EpgSource>();
        for (EpgSource source : sources.values()) if (source.activeGen > 0) active.add(source);
        Collections.sort(active, new Comparator<EpgSource>() {
            @Override
            public int compare(EpgSource a, EpgSource b) {
                if (a.lastSuccessAt != b.lastSuccessAt) return a.lastSuccessAt > b.lastSuccessAt ? -1 : 1;
                return Long.compare(b.seq, a.seq);
            }
        });
        for (EpgSource source : active) gens.add(Long.valueOf(source.activeGen));
        return gens;
    }

    static boolean validUrl(String url) {
        if (url.length() > MAX_URL_LENGTH) return false;
        try {
            URL parsed = new URL(url);
            String protocol = parsed.getProtocol().toLowerCase(Locale.ROOT);
            return (protocol.equals("http") || protocol.equals("https")) && parsed.getUserInfo() == null
                && parsed.getHost() != null && !parsed.getHost().isEmpty();
        } catch (MalformedURLException e) {
            return false;
        }
    }

    static String hostOf(String url) {
        try {
            String host = new URL(url).getHost();
            return host == null || host.isEmpty() ? null : host.toLowerCase(Locale.ROOT);
        } catch (MalformedURLException e) {
            return null;
        }
    }
}
