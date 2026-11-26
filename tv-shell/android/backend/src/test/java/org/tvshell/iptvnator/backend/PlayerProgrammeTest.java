package org.tvshell.iptvnator.backend;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

/** The built-in player banner's now/next, as the web side sends it (native-player-programme.ts). */
public class PlayerProgrammeTest {
    private static final long START = 1_782_043_200_000L; // 2026-06-21T12:00:00Z
    private static final long HOUR = 3_600_000L;

    private static PlayerProgramme parse(String json) {
        return PlayerProgramme.fromPayload(Json.parse(json));
    }

    public void testNowAndNext() {
        PlayerProgramme p = parse("{\"now\":{\"title\":\"Synthetic Now\",\"startMs\":" + START + ",\"stopMs\":"
            + (START + HOUR) + "},\"next\":{\"title\":\"Synthetic Next\",\"startMs\":" + (START + HOUR) + "}}");
        assertEquals("now title", "Synthetic Now", p.nowTitle);
        assertEquals("now start", START, p.nowStart);
        assertEquals("now stop", START + HOUR, p.nowStop);
        assertEquals("next title", "Synthetic Next", p.nextTitle);
        assertEquals("next start", START + HOUR, p.nextStart);
        assertEquals("a quarter aired", 250, p.progressPerMille(START + HOUR / 4));
        assertEquals("before the start", 0, p.progressPerMille(START - HOUR));
        assertEquals("after the stop", 1000, p.progressPerMille(START + 2 * HOUR));
        assertTrue("now shows while it airs", p.showsNow(START + HOUR - 1));
        assertTrue("next shows before it starts", p.showsNext(START + HOUR - 1));
        assertTrue("an ended now is not shown", !p.showsNow(START + HOUR));
        assertTrue("a started next is not shown", !p.showsNext(START + HOUR));
    }

    public void testEitherPartAlone() {
        PlayerProgramme now = parse("{\"now\":{\"title\":\"Synthetic Now\",\"startMs\":" + START + ",\"stopMs\":"
            + (START + HOUR) + "}}");
        assertEquals("now only", "Synthetic Now", now.nowTitle);
        assertTrue("no next", now.nextTitle == null && !now.showsNext(START));
        PlayerProgramme next = parse("{\"next\":{\"title\":\"Synthetic Next\",\"startMs\":" + START + "}}");
        assertTrue("no now", next.nowTitle == null && !next.showsNow(0) && next.progressPerMille(START) == 0);
        assertEquals("next only", "Synthetic Next", next.nextTitle);
    }

    public void testInvalidPartsAreDropped() {
        assertTrue("absent", PlayerProgramme.fromPayload(null) == null);
        assertTrue("not an object", parse("[1]") == null && parse("\"x\"") == null);
        assertTrue("empty", parse("{}") == null);
        assertTrue("blank title", parse("{\"now\":{\"title\":\"  \",\"startMs\":1,\"stopMs\":2}}") == null);
        assertTrue("stop before start", parse("{\"now\":{\"title\":\"A\",\"startMs\":5,\"stopMs\":5}}") == null);
        assertTrue("text times", parse("{\"now\":{\"title\":\"A\",\"startMs\":\"1\",\"stopMs\":\"2\"}}") == null);
        assertTrue("negative", parse("{\"next\":{\"title\":\"A\",\"startMs\":-1}}") == null);
        assertTrue("far future", parse("{\"next\":{\"title\":\"A\",\"startMs\":1e300}}") == null);
        assertTrue("title not text", parse("{\"next\":{\"title\":7,\"startMs\":1}}") == null);
        PlayerProgramme early = parse("{\"now\":{\"title\":\"A\",\"startMs\":" + START + ",\"stopMs\":" + (START + HOUR)
            + "},\"next\":{\"title\":\"B\",\"startMs\":" + (START - HOUR) + "}}");
        assertTrue("a next before now is dropped", early.nowTitle != null && early.nextTitle == null);
    }

    public void testTitlesAreOneBoundedLine() {
        StringBuilder longTitle = new StringBuilder("Synthetic\\n\\u0007Line\\t");
        for (int i = 0; i < 300; i++) longTitle.append('x');
        PlayerProgramme p = parse("{\"next\":{\"title\":\"" + longTitle + "\",\"startMs\":" + START + "}}");
        assertTrue("control characters become spaces: " + p.nextTitle, p.nextTitle.startsWith("Synthetic Line xxx"));
        assertEquals("bounded", PlayerProgramme.TITLE_LIMIT, p.nextTitle.length());
        StringBuilder emoji = new StringBuilder();
        for (int i = 0; i < PlayerProgramme.TITLE_LIMIT - 1; i++) emoji.append('a');
        emoji.append("📺");
        assertEquals("no half surrogate", PlayerProgramme.TITLE_LIMIT - 1, PlayerProgramme.title(emoji.toString()).length());
    }
}
