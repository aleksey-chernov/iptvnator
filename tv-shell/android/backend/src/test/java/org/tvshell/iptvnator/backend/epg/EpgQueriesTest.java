package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.HOUR;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.MINUTE;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.NOW;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.list;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/** Matching ladder, scope, the read routes' selection rules, statement shapes and plans. */
public class EpgQueriesTest {

    private static List<Long> gens(long... values) {
        List<Long> out = new ArrayList<Long>();
        for (long v : values) out.add(Long.valueOf(v));
        return out;
    }

    @SuppressWarnings("unchecked")
    private static String title(Object program) {
        return program == null ? null : (String) ((Map<String, Object>) program).get("title");
    }

    private static JdbcSqlDb ladderDb() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("ladder");
        EpgTestSupport.Guide guide = new EpgTestSupport.Guide()
            .channel("synthetic.news", "Synthetic News", "http://synthetic.example/news.png")
            .channel("Synthetic.Sport", "Synthetic Sport Live")
            .channel("ch-3", "Synthetic Movies HD")
            .channel("ch-4", "Синтетический Канал")
            .channel("ch-5", "synthetic.news");
        for (String id : new String[] { "synthetic.news", "Synthetic.Sport", "ch-3", "ch-4", "ch-5" }) {
            guide.programme(id, NOW - HOUR, NOW + HOUR, "Synthetic " + id);
        }
        EpgTestSupport.store(db, 1, guide.bytes(), NOW);
        return db;
    }

    public void testLadderExactIdThenFoldedIdThenNames() throws Exception {
        JdbcSqlDb db = ladderDb();
        EpgQueries queries = new EpgQueries(db, gens(1));
        Map<String, Object> current = queries.current(list("synthetic.news", "SYNTHETIC.SPORT", "Synthetic Movies HD",
            "synthetic movies hd", "СИНТЕТИЧЕСКИЙ КАНАЛ", "Synthetic Unknown"), NOW);
        assertEquals("exact id beats another channel's display-name", "Synthetic synthetic.news", title(current.get("synthetic.news")));
        assertEquals("folded id", "Synthetic Synthetic.Sport", title(current.get("SYNTHETIC.SPORT")));
        assertEquals("exact display-name", "Synthetic ch-3", title(current.get("Synthetic Movies HD")));
        assertEquals("folded display-name", "Synthetic ch-3", title(current.get("synthetic movies hd")));
        assertEquals("folded non-ASCII display-name", "Synthetic ch-4", title(current.get("СИНТЕТИЧЕСКИЙ КАНАЛ")));
        assertTrue("unmatched key present with null", current.containsKey("Synthetic Unknown") && current.get("Synthetic Unknown") == null);
        Map<String, Object> metadata = queries.metadata(list("synthetic movies hd", "synthetic.news", "Synthetic Unknown"));
        assertEquals("metadata", "{\"synthetic movies hd\":{\"id\":\"ch-3\",\"displayName\":\"Synthetic Movies HD\",\"iconUrl\":null},"
            + "\"synthetic.news\":{\"id\":\"synthetic.news\",\"displayName\":\"Synthetic News\",\"iconUrl\":\"http://synthetic.example/news.png\"},"
            + "\"Synthetic Unknown\":null}", org.tvshell.iptvnator.backend.Json.write(metadata));
        db.close();
    }

    public void testScopeOrderDecidesTiesAndRestrictsSources() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("scope");
        EpgTestSupport.store(db, 1, new EpgTestSupport.Guide().channel("synthetic.news", "Synthetic News")
            .programme("synthetic.news", NOW - HOUR, NOW + HOUR, "From A").bytes(), NOW);
        EpgTestSupport.store(db, 2, new EpgTestSupport.Guide().channel("synthetic.news", "Synthetic News")
            .channel("synthetic.only.b", "Synthetic Only B")
            .programme("synthetic.news", NOW - HOUR, NOW + HOUR, "From B")
            .programme("synthetic.only.b", NOW - HOUR, NOW + HOUR, "Only B").bytes(), NOW);
        assertEquals("first generation in scope wins", "From B", title(new EpgQueries(db, gens(2, 1)).current(list("synthetic.news"), NOW).get("synthetic.news")));
        assertEquals("order matters", "From A", title(new EpgQueries(db, gens(1, 2)).current(list("synthetic.news"), NOW).get("synthetic.news")));
        assertEquals("out of scope", null, new EpgQueries(db, gens(1)).current(list("synthetic.only.b"), NOW).get("synthetic.only.b"));
        assertEquals("nothing in scope", null, new EpgQueries(db, gens()).current(list("synthetic.news"), NOW).get("synthetic.news"));
        db.close();
    }

    public void testCurrentPicksTheEarliestStartAndIncludesBothBounds() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("current");
        EpgTestSupport.store(db, 1, new EpgTestSupport.Guide().channel("synthetic.a", "Synthetic A").channel("synthetic.b", "Synthetic B")
            .channel("synthetic.c", "Synthetic C")
            .programme("synthetic.a", NOW - 10 * MINUTE, NOW + HOUR, "Later start")
            .programme("synthetic.a", NOW - 30 * MINUTE, NOW + 5 * MINUTE, "Earliest start")
            .programme("synthetic.b", NOW, NOW + HOUR, "Starts now")
            .programme("synthetic.c", NOW - HOUR, NOW, "Ends now").bytes(), NOW);
        EpgQueries queries = new EpgQueries(db, gens(1));
        Map<String, Object> current = queries.current(list("synthetic.a", "synthetic.b", "synthetic.c"), NOW);
        assertEquals("earliest start on overlap", "Earliest start", title(current.get("synthetic.a")));
        assertEquals("start <= now", "Starts now", title(current.get("synthetic.b")));
        assertEquals("now <= stop", "Ends now", title(current.get("synthetic.c")));
        assertEquals("nothing airing", null, queries.current(list("synthetic.c"), NOW + MINUTE).get("synthetic.c"));
        db.close();
    }

    @SuppressWarnings("unchecked")
    public void testWindowOverlapOrderAndDedupe() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("window");
        EpgTestSupport.store(db, 1, new EpgTestSupport.Guide().channel("synthetic.a", "Synthetic A")
            .programme("synthetic.a", NOW + 2 * HOUR, NOW + 3 * HOUR, "Third")
            .programme("synthetic.a", NOW - HOUR, NOW, "Ends at from")
            .programme("synthetic.a", NOW, NOW + HOUR, "First")
            .programme("synthetic.a", NOW, NOW + 2 * HOUR, "First")
            .programme("synthetic.a", NOW + HOUR, NOW + 2 * HOUR, "Second")
            .programme("synthetic.a", NOW + 4 * HOUR, NOW + 5 * HOUR, "Starts at to").bytes(), NOW);
        Map<String, Object> window = new EpgQueries(db, gens(1)).window(list("synthetic.a", "Synthetic Unknown"), NOW, NOW + 4 * HOUR);
        List<Object> rows = (List<Object>) window.get("synthetic.a");
        assertEquals("rows", Integer.valueOf(3), Integer.valueOf(rows.size()));
        assertEquals("ascending", "First", title(rows.get(0)));
        assertEquals("first of a start|title kept", "2026-01-01T13:00:00.000Z", ((Map<String, Object>) rows.get(0)).get("stop"));
        assertEquals("third", "Third", title(rows.get(2)));
        assertEquals("unmatched key is []", Integer.valueOf(0), Integer.valueOf(((List<Object>) window.get("Synthetic Unknown")).size()));
        db.close();
    }

    public void testCoverageOf2000KeysAcross3SourcesStaysUnder999Parameters() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("coverage");
        List<String> keys = new ArrayList<String>();
        for (int g = 1; g <= 3; g++) {
            EpgTestSupport.Guide guide = new EpgTestSupport.Guide();
            for (int i = 0; i < 700; i++) {
                String id = "synthetic." + g + "." + i;
                guide.channel(id, "Synthetic Channel " + g + " " + i);
                if (i % 2 == 0) guide.programme(id, NOW, NOW + HOUR, "Synthetic " + i);
            }
            EpgTestSupport.store(db, g, guide.bytes(), NOW);
        }
        for (int i = 0; i < 2000; i++) {
            int g = i % 3 + 1;
            int n = i / 3;
            keys.add(i % 4 == 0 ? "synthetic channel " + g + " " + n : "synthetic." + g + "." + n);
        }
        db.maxParams.set(0);
        List<String> covered = new EpgQueries(db, gens(1, 2, 3)).coverage(keys, NOW - HOUR, NOW + 2 * HOUR);
        int expected = 0;
        for (int i = 0; i < 2000; i++) if ((i / 3) % 2 == 0) expected++;
        assertEquals("covered keys", Integer.valueOf(expected), Integer.valueOf(covered.size()));
        assertTrue("no statement above 900 parameters: " + db.maxParams.get(), db.maxParams.get() <= SqlDb.MAX_PARAMS);
        db.close();
    }

    private static void scheduleCase(JdbcSqlDb db, long gen, int past, int upcoming, int expectPast, int expectUpcoming) throws Exception {
        EpgTestSupport.Guide guide = new EpgTestSupport.Guide().channel("synthetic.s", "Synthetic Schedule");
        long first = NOW - past * 2 * MINUTE;
        for (int i = 0; i < past + upcoming; i++) {
            guide.programme("synthetic.s", first + i * 2 * MINUTE, first + (i + 1) * 2 * MINUTE - (i < past ? MINUTE : 0), "Synthetic Slot " + i);
        }
        guide.programme("synthetic.s", first, first + MINUTE, "Synthetic Slot 0");
        EpgTestSupport.store(db, gen, guide.bytes(), NOW);
        List<Object> rows = new EpgQueries(db, gens(gen)).channelPrograms("synthetic.s", NOW);
        assertEquals(past + "/" + upcoming + " total", Integer.valueOf(expectPast + expectUpcoming), Integer.valueOf(rows.size()));
        assertEquals(past + "/" + upcoming + " first kept past slot", "Synthetic Slot " + (past - expectPast), title(rows.get(0)));
        assertEquals(past + "/" + upcoming + " last kept upcoming slot", "Synthetic Slot " + (past + expectUpcoming - 1), title(rows.get(rows.size() - 1)));
    }

    public void testChannelProgramsKeepsTheDesktopSplit() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("schedule");
        scheduleCase(db, 1, 400, 200, 300, 200);
        scheduleCase(db, 2, 400, 350, 250, 250);
        scheduleCase(db, 3, 10, 600, 10, 490);
        assertEquals("unmatched", Integer.valueOf(0), Integer.valueOf(new EpgQueries(db, gens(1)).channelPrograms("Synthetic Unknown", NOW).size()));
        db.close();
    }

    @SuppressWarnings("unchecked")
    public void testSearchEscapesWildcardsAndFoldsAsciiOnly() throws Exception {
        JdbcSqlDb db = EpgTestSupport.migratedDb("search");
        EpgTestSupport.store(db, 1, new EpgTestSupport.Guide().channel("synthetic.a", "Synthetic A")
            .programme("synthetic.a", NOW + 2 * HOUR, NOW + 3 * HOUR, "Synthetic 100% Live")
            .programme("synthetic.a", NOW, NOW + HOUR, "Synthetic 100 Percent")
            .programme("synthetic.a", NOW + HOUR, NOW + 2 * HOUR, "Synthetic a_b and C:\\path")
            .programme("synthetic.a", NOW + 3 * HOUR, NOW + 4 * HOUR, "Synthetic axb", "Described as Синтетический")
            .raw("<programme start=\"" + EpgTestSupport.xmltv(NOW) + "\" stop=\"" + EpgTestSupport.xmltv(NOW + HOUR)
                + "\" channel=\"synthetic.undeclared\"><title>Synthetic orphan</title></programme>").bytes(), NOW);
        EpgQueries queries = new EpgQueries(db, gens(1));
        assertEquals("% is literal", Integer.valueOf(1), Integer.valueOf(queries.search("100%", 50).size()));
        assertEquals("_ is literal", Integer.valueOf(1), Integer.valueOf(queries.search("a_b", 50).size()));
        assertEquals("backslash is literal", Integer.valueOf(1), Integer.valueOf(queries.search("C:\\path", 50).size()));
        assertEquals("ASCII case-insensitive", Integer.valueOf(4), Integer.valueOf(queries.search("SYNTHETIC", 50).size()));
        assertEquals("desc searched", Integer.valueOf(1), Integer.valueOf(queries.search("Синтетический", 50).size()));
        assertEquals("non-ASCII case-sensitive", Integer.valueOf(0), Integer.valueOf(queries.search("синтетический", 50).size()));
        List<Object> hits = queries.search("synthetic", 2);
        assertEquals("limit", Integer.valueOf(2), Integer.valueOf(hits.size()));
        assertEquals("by start", "Synthetic 100 Percent", title(hits.get(0)));
        assertEquals("channelName", "Synthetic A", ((Map<String, Object>) hits.get(0)).get("channelName"));
        assertEquals("nothing in scope", Integer.valueOf(0), Integer.valueOf(new EpgQueries(db, gens()).search("synthetic", 50).size()));
        db.close();
    }

    private static String plan(JdbcSqlDb db, String sql, Object... args) {
        StringBuilder out = new StringBuilder();
        try (SqlDb.Rows rows = db.query("EXPLAIN QUERY PLAN " + sql, args)) {
            while (rows.next()) out.append(rows.getString(3)).append('\n');
        }
        return out.toString();
    }

    public void testCurrentAndWindowStatementsUseTheCoveringIndex() throws Exception {
        JdbcSqlDb db = ladderDb();
        String current = plan(db, EpgQueries.currentSql(2), Long.valueOf(1), "synthetic.news", "ch-3", Long.valueOf(NOW), Long.valueOf(NOW));
        assertTrue("current: " + current, current.contains("USING COVERING INDEX epg_programmes_lookup"));
        String window = plan(db, EpgQueries.windowSql(2), Long.valueOf(1), "synthetic.news", "ch-3", Long.valueOf(NOW), Long.valueOf(NOW));
        assertTrue("window: " + window, window.contains("USING COVERING INDEX epg_programmes_lookup"));
        String coverage = plan(db, EpgQueries.coverageSql(2), Long.valueOf(1), "synthetic.news", "ch-3", Long.valueOf(NOW), Long.valueOf(NOW));
        assertTrue("coverage: " + coverage, coverage.contains("USING COVERING INDEX epg_programmes_lookup"));
        db.close();
    }
}
