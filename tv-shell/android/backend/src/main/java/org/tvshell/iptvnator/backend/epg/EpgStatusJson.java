package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.tvshell.iptvnator.backend.Json;

/** EmbeddedEpgStatus from the in-memory state (no programme counting: stored per-source totals). */
final class EpgStatusJson {

    private EpgStatusJson() {
    }

    /** Called under the EpgService lock. */
    static Map<String, Object> build(EpgState state, long databaseBytes) {
        Map<String, Object> out = Json.object();
        out.put("revision", Long.valueOf(state.revision));
        out.put("enabled", Boolean.valueOf(state.enabled));
        List<Object> sources = new ArrayList<Object>();
        long programmes = 0;
        List<String> queue = new ArrayList<String>(state.queue);
        for (EpgSource source : state.sources.values()) {
            sources.add(source(source, queue));
            if (source.activeGen > 0) programmes += source.programmes;
        }
        out.put("sources", sources);
        Map<String, Object> totals = Json.object();
        totals.put("programmes", Long.valueOf(programmes));
        totals.put("databaseBytes", Long.valueOf(databaseBytes));
        out.put("totals", totals);
        return out;
    }

    private static Map<String, Object> source(EpgSource source, List<String> queue) {
        Map<String, Object> out = Json.object();
        out.put("url", source.url);
        out.put("state", source.state);
        out.put("generation", Long.valueOf(source.generation));
        if (EpgSource.QUEUED.equals(source.state)) {
            int position = queue.indexOf(source.url);
            if (position >= 0) out.put("queuePosition", Integer.valueOf(position + 1));
        }
        if (EpgSource.LOADING.equals(source.state) && source.hasStats) {
            Map<String, Object> stats = Json.object();
            stats.put("totalChannels", Integer.valueOf(source.statsChannels));
            stats.put("totalPrograms", Integer.valueOf(source.statsProgrammes));
            out.put("stats", stats);
        }
        if (source.lastAttemptAt != 0) out.put("lastAttemptAt", XmltvTime.iso(source.lastAttemptAt));
        if (source.lastSuccessAt != 0) {
            out.put("lastSuccessAt", XmltvTime.iso(source.lastSuccessAt));
            out.put("channels", Integer.valueOf(source.channels));
            out.put("programmes", Integer.valueOf(source.programmes));
        }
        if (source.errorCode != null) out.put("errorCode", source.errorCode);
        if (source.errorHost != null) out.put("errorHost", source.errorHost);
        return out;
    }
}
