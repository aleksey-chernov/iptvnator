package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

import javax.xml.parsers.ParserConfigurationException;
import javax.xml.parsers.SAXParser;
import javax.xml.parsers.SAXParserFactory;
import javax.xml.validation.Schema;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.TestMain;
import org.xml.sax.SAXException;
import org.xml.sax.SAXNotRecognizedException;
import org.xml.sax.SAXNotSupportedException;
import org.xml.sax.XMLReader;

/** XMLTV times, the bounded SAX handler and the Android-safe parser setup. */
public class XmltvTest {

    static final class Collected implements XmltvHandler.Sink {
        final List<String[]> channels = new ArrayList<String[]>();
        final List<XmltvHandler.Programme> programmes = new ArrayList<XmltvHandler.Programme>();

        @Override
        public void channel(String id, String displayName, String iconUrl) {
            channels.add(new String[] { id, displayName, iconUrl });
        }

        @Override
        public void programme(XmltvHandler.Programme programme) {
            programmes.add(programme);
        }
    }

    static Collected parse(String xml, long keepFrom, long keepUntil) throws Exception {
        Collected sink = new Collected();
        new XmltvHandler(sink, keepFrom, keepUntil).parse(new ByteArrayInputStream(xml.getBytes(EpgTestSupport.UTF8)));
        return sink;
    }

    static Collected parse(String xml) throws Exception {
        return parse(xml, Long.MIN_VALUE, Long.MAX_VALUE);
    }

    public void testTimesParseByArithmetic() {
        assertEquals("UTC offset", Long.valueOf(EpgTestSupport.NOW), Long.valueOf(XmltvTime.parse("20260101120000 +0000")));
        assertEquals("no offset is UTC", Long.valueOf(EpgTestSupport.NOW), Long.valueOf(XmltvTime.parse("20260101120000")));
        assertEquals("positive offset", Long.valueOf(EpgTestSupport.NOW - 2 * EpgTestSupport.HOUR),
            Long.valueOf(XmltvTime.parse("20260101120000 +0200")));
        assertEquals("negative offset, no space", Long.valueOf(EpgTestSupport.NOW + 5 * EpgTestSupport.HOUR + 30 * EpgTestSupport.MINUTE),
            Long.valueOf(XmltvTime.parse("20260101120000-0530")));
        assertEquals("leap day", "2024-02-29T23:59:59.000Z", XmltvTime.iso(XmltvTime.parse("20240229235959")));
        assertEquals("epoch", "1970-01-01T00:00:00.000Z", XmltvTime.iso(0));
        assertEquals("before epoch", "1969-12-31T23:59:59.999Z", XmltvTime.iso(-1));
        assertEquals("milliseconds", "2026-01-01T12:00:00.123Z", XmltvTime.iso(EpgTestSupport.NOW + 123));
        String[] invalid = { null, "", "202601011200", "20260101120000 +000", "20261301120000", "20250229120000",
            "20260101240000", "20260101126000", "20260101120060", "20260101120000 0000", "20260101120000 +2400",
            "20260101120000 +0060", "2026010112000x", "20260101120000 +0000 x" };
        for (String raw : invalid) assertEquals("invalid " + raw, Long.valueOf(XmltvTime.INVALID), Long.valueOf(XmltvTime.parse(raw)));
        for (long ms = -86_400_000L * 400; ms < 86_400_000L * 400 * 40; ms += 86_400_000L * 37 + 12_345) {
            assertEquals("round trip", Long.valueOf(Math.floorDiv(ms, 1000L) * 1000), Long.valueOf(XmltvTime.parse(EpgTestSupport.xmltv(ms))));
        }
    }

    public void testFirstValuesAndDeclaredChannelsOnly() throws Exception {
        String xml = "<?xml version=\"1.0\"?><tv>"
            + "<programme start=\"20260101100000 +0000\" stop=\"20260101110000 +0000\" channel=\"synthetic.one\"><title>Too early</title></programme>"
            + "<channel id=\"synthetic.one\"><display-name>  Synthetic One </display-name><display-name>Second</display-name>"
            + "<icon src=\"http://synthetic.example/one.png\"/><icon src=\"http://synthetic.example/two.png\"/></channel>"
            + "<channel id=\"synthetic.two\"/><channel id=\"synthetic.one\"><display-name>Duplicate</display-name></channel><channel/>"
            + "<programme start=\"20260101100000 +0000\" stop=\"20260101110000 +0000\" channel=\"synthetic.one\">"
            + "<title> Synthetic News </title><title>Second title</title><desc>About &amp; around</desc><category>News</category>"
            + "<icon src=\"http://synthetic.example/p.png\"/><episode-num system=\"onscreen\">S1E2</episode-num>"
            + "<star-rating><value>3/5</value></star-rating><rating system=\"synthetic\"><value>PG</value></rating>"
            + "<credits><actor>Synthetic Actor</actor></credits></programme>"
            + "<programme start=\"20260101110000 +0000\" stop=\"20260101120000 +0000\" channel=\"synthetic.two\"><title>   </title></programme>"
            + "<programme start=\"20260101110000\" stop=\"bad\" channel=\"synthetic.two\"><title>Bad time</title></programme>"
            + "<programme start=\"20260101120000\" stop=\"20260101110000\" channel=\"synthetic.two\"><title>Backwards</title></programme>"
            + "<programme start=\"20260101110000\" stop=\"20260101120000\" channel=\"synthetic.missing\"><title>Orphan</title></programme>"
            + "</tv>";
        Collected sink = parse(xml);
        assertEquals("channels (first id wins, empty id dropped)", Integer.valueOf(2), Integer.valueOf(sink.channels.size()));
        assertEquals("first display-name, trimmed", "Synthetic One", sink.channels.get(0)[1]);
        assertEquals("first icon", "http://synthetic.example/one.png", sink.channels.get(0)[2]);
        assertEquals("no display-name: the id", "synthetic.two", sink.channels.get(1)[1]);
        assertEquals("kept programmes", Integer.valueOf(2), Integer.valueOf(sink.programmes.size()));
        XmltvHandler.Programme p = sink.programmes.get(0);
        assertEquals("title", "Synthetic News", p.title);
        assertEquals("desc", "About & around", p.desc);
        assertEquals("category", "News", p.category);
        assertEquals("icon", "http://synthetic.example/p.png", p.iconUrl);
        assertEquals("episode-num", "S1E2", p.episodeNum);
        assertEquals("rating/value, not star-rating", "PG", p.rating);
        assertEquals("blank title is absent", null, sink.programmes.get(1).title);
    }

    public void testRetentionWindowAndCounters() throws Exception {
        long now = EpgTestSupport.NOW;
        EpgTestSupport.Guide guide = new EpgTestSupport.Guide().channel("synthetic.one", "Synthetic One");
        guide.programme("synthetic.one", now - 48 * EpgTestSupport.HOUR, now - 47 * EpgTestSupport.HOUR, "Old");
        guide.programme("synthetic.one", now - 25 * EpgTestSupport.HOUR, now - 24 * EpgTestSupport.HOUR, "Edge past");
        guide.programme("synthetic.one", now, now + EpgTestSupport.HOUR, "Now");
        guide.programme("synthetic.one", now + 14 * 24 * EpgTestSupport.HOUR, now + 15 * 24 * EpgTestSupport.HOUR, "Edge future");
        guide.programme("synthetic.one", now + 15 * 24 * EpgTestSupport.HOUR, now + 16 * 24 * EpgTestSupport.HOUR, "Far");
        Collected sink = new Collected();
        XmltvHandler handler = new XmltvHandler(sink, now - EpgImporter.RETAIN_PAST_MS, now + EpgImporter.RETAIN_FUTURE_MS);
        handler.parse(new ByteArrayInputStream(guide.bytes()));
        assertEquals("kept", Integer.valueOf(3), Integer.valueOf(sink.programmes.size()));
        assertEquals("parsed", Integer.valueOf(5), Integer.valueOf(handler.programmesParsed));
        assertEquals("valid", Integer.valueOf(5), Integer.valueOf(handler.programmesValid));
        assertEquals("kept counter", Integer.valueOf(3), Integer.valueOf(handler.programmesKept));
    }

    public void testTextIsBoundedWhileReading() throws Exception {
        StringBuilder desc = new StringBuilder("   ");
        for (int i = 0; i < 500; i++) desc.append("😀");
        StringBuilder title = new StringBuilder();
        for (int i = 0; i < 3000; i++) title.append('t');
        StringBuilder icon = new StringBuilder("http://synthetic.example/");
        for (int i = 0; i < 5000; i++) icon.append('i');
        String xml = "<tv><channel id=\"synthetic.one\"/><programme start=\"20260101100000\" stop=\"20260101110000\" channel=\"synthetic.one\">"
            + "<title>" + title + "</title><desc>" + desc + "</desc><icon src=\"" + icon + "\"/></programme></tv>";
        XmltvHandler.Programme p = parse(xml).programmes.get(0);
        assertEquals("desc: 400 code points", Integer.valueOf(400), Integer.valueOf(p.desc.codePointCount(0, p.desc.length())));
        assertTrue("surrogate pairs kept whole", Character.isLowSurrogate(p.desc.charAt(p.desc.length() - 1)));
        assertEquals("title: 1024", Integer.valueOf(1024), Integer.valueOf(p.title.length()));
        assertEquals("attribute: 2048", Integer.valueOf(2048), Integer.valueOf(p.iconUrl.length()));
        BoundedText text = new BoundedText();
        text.start(4);
        text.append("\n ab".toCharArray(), 0, 4);
        text.append("  c d".toCharArray(), 0, 5);
        assertEquals("leading whitespace skipped, cut, then trailing trimmed", "ab", text.finish());
    }

    public void testDoctypeIsNeverFetchedAndTheDeclaredEncodingIsIgnored() throws Exception {
        String xml = "<?xml version=\"1.0\" encoding=\"windows-1251\"?>\n"
            + "<!DOCTYPE tv SYSTEM \"http://synthetic.example/xmltv.dtd\" [<!ATTLIST tv date CDATA #IMPLIED>]>\n"
            + "<tv><channel id=\"synthetic.ru\"><display-name>Синтетический канал &#169; &amp;ext;</display-name></channel></tv>";
        Collected sink = parse(xml);
        assertEquals("UTF-8 whatever the declaration says", "Синтетический канал © &ext;", sink.channels.get(0)[1]);
        String withExternal = "<?xml version=\"1.0\"?><!DOCTYPE tv [<!ENTITY ext SYSTEM \"http://synthetic.example/x\">]>"
            + "<tv><channel id=\"synthetic.x\"><display-name>A&ext;B</display-name></channel></tv>";
        Collected unguarded = new Collected();
        XmltvHandler raw = new XmltvHandler(unguarded, Long.MIN_VALUE, Long.MAX_VALUE);
        raw.parse(new ByteArrayInputStream(withExternal.getBytes(EpgTestSupport.UTF8)),
            XmltvHandler.newReader(SAXParserFactory.newInstance(), raw), false);
        assertEquals("behind the guard, an external entity resolves to nothing", "AB", unguarded.channels.get(0)[1]);
        try {
            parse("<tv><channel id=\"synthetic.x\"></tv>");
            throw new TestMain.AssertionFailed("malformed XML must fail");
        } catch (SAXException expected) {
            // epg_parse_failed
        }
    }

    // ------------------------------------------------------- invalid UTF-8

    /** Byte sequences and how Node's Buffer.toString('utf8') decodes them (WHATWG: one U+FFFD per maximal subpart). */
    static final int[][] INVALID_UTF8 = { { 0xE9, 0x20 }, { 0xE2, 0x82, 0x20 }, { 0xC0, 0xAF }, { 0xED, 0xA0, 0x80 }, { 0xF0, 0x9F, 0x98 },
        { 0xF4, 0x90, 0x80, 0x80 }, { 0xE0, 0x80, 0x80 }, { 0xF0, 0x90, 0x80 }, { 0x80, 0x80 }, { 0xFF }, { 0xF0, 0x9F, 0x98, 0x80 },
        { 0xC2 }, { 0xE2, 0x82, 0xAC }, { 0xF0, 0x9F, 0x41 }, { 0xE1, 0x80 }, { 0xD0, 0xA1 } };
    static final String[] NODE_DECODED = { "� ", "� ", "��", "���", "�", "����",
        "���", "�", "��", "�", "😀", "�", "€", "�A", "�", "С" };

    static byte[] bytes(int... values) {
        byte[] out = new byte[values.length];
        for (int i = 0; i < values.length; i++) out[i] = (byte) values[i];
        return out;
    }

    /** Everything {@code in} yields, read {@code chunk} bytes at a time (one by one through read()). */
    static byte[] drain(InputStream in, int chunk) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (chunk == 1) {
            for (int b = in.read(); b != -1; b = in.read()) out.write(b);
            return out.toByteArray();
        }
        byte[] buffer = new byte[chunk];
        for (int n = in.read(buffer, 0, chunk); n != -1; n = in.read(buffer, 0, chunk)) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    public void testUtf8RepairReplacesInvalidSequencesLikeNode() throws Exception {
        ByteArrayOutputStream one = new ByteArrayOutputStream();
        StringBuilder expected = new StringBuilder();
        for (int i = 0; i < INVALID_UTF8.length; i++) {
            byte[] raw = bytes(INVALID_UTF8[i]);
            for (int chunk : new int[] { 1, 2, 3, 4096 }) {
                String got = new String(drain(new Utf8Repair(new ByteArrayInputStream(raw)), chunk), EpgTestSupport.UTF8);
                assertEquals("vector " + i + " in chunks of " + chunk, NODE_DECODED[i], got);
            }
            one.write(raw);
            one.write('x');
            expected.append(NODE_DECODED[i]).append('x');
        }
        // Long enough to cross the internal buffer many times, at every alignment.
        ByteArrayOutputStream big = new ByteArrayOutputStream();
        StringBuilder bigExpected = new StringBuilder();
        byte[] cyrillic = "Синтетический ".getBytes(EpgTestSupport.UTF8);
        for (int i = 0; i < 1500; i++) {
            big.write(one.toByteArray());
            big.write(cyrillic);
            bigExpected.append(expected).append("Синтетический ");
            if (i % 7 == 0) {
                big.write('y');
                bigExpected.append('y');
            }
        }
        for (int chunk : new int[] { 1, 3, 8192 }) {
            byte[] out = drain(new Utf8Repair(new GuideStreamsTest.TrickleStream(big.toByteArray())), chunk);
            assertEquals("trickled input in chunks of " + chunk, bigExpected.toString(), new String(out, EpgTestSupport.UTF8));
            out = drain(new Utf8Repair(new ByteArrayInputStream(big.toByteArray())), chunk);
            assertEquals("whole input in chunks of " + chunk, bigExpected.toString(), new String(out, EpgTestSupport.UTF8));
        }
        Utf8Repair counted = new Utf8Repair(new ByteArrayInputStream(big.toByteArray()));
        drain(counted, 8192);
        assertEquals("bytes read", Long.valueOf(big.size()), Long.valueOf(counted.bytesRead()));
    }

    public void testALatin1GuideImportsWithReplacementCharacters() throws Exception {
        ByteArrayOutputStream xml = new ByteArrayOutputStream();
        xml.write("<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?>\n<tv><channel id=\"synthetic.latin1\"><display-name>Synthetic Caf"
            .getBytes(EpgTestSupport.UTF8));
        xml.write(0xE9);
        xml.write(" Cr".getBytes(EpgTestSupport.UTF8));
        xml.write(0xE8);
        xml.write("me</display-name></channel></tv>".getBytes(EpgTestSupport.UTF8));
        Collected sink = new Collected();
        new XmltvHandler(sink, Long.MIN_VALUE, Long.MAX_VALUE).parse(new ByteArrayInputStream(xml.toByteArray()));
        assertEquals("channel kept, bad bytes as U+FFFD", "Synthetic Caf� Cr�me", sink.channels.get(0)[1]);
    }

    // --------------------------------------------------- entity expansion

    /** Nested internal entities: 10^9 copies of a 16-character text from a document under 1 KB. */
    static byte[] laughs() {
        StringBuilder sb = new StringBuilder("<?xml version=\"1.0\"?>\n<!DOCTYPE tv [\n<!ENTITY l0 \"Synthetic laugh \">\n");
        for (int i = 1; i <= 9; i++) {
            sb.append("<!ENTITY l").append(i).append(" \"");
            for (int j = 0; j < 10; j++) sb.append("&l").append(i - 1).append(';');
            sb.append("\">\n");
        }
        return sb.append("]>\n<tv>&l9;</tv>\n").toString().getBytes(EpgTestSupport.UTF8);
    }

    interface Parse {
        void run() throws Exception;
    }

    /** What {@code parse} threw (null when it returned); a failure when it still runs after {@code ms}. */
    static Throwable bounded(final Parse parse, long ms) throws InterruptedException {
        final Throwable[] thrown = new Throwable[1];
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    parse.run();
                } catch (Throwable e) {
                    thrown[0] = e;
                }
            }
        }, "synthetic-parse");
        thread.setDaemon(true);
        thread.start();
        thread.join(ms);
        if (thread.isAlive()) throw new TestMain.AssertionFailed("the parse still runs after " + ms + " ms");
        return thrown[0];
    }

    public void testNestedInternalEntitiesStopAtTheAmplificationBound() throws Exception {
        final XmltvHandler handler = new XmltvHandler(new Collected(), Long.MIN_VALUE, Long.MAX_VALUE, new Cancellable());
        final XMLReader reader = XmltvHandler.newReader(SAXParserFactory.newInstance(), handler);
        // The JDK's own expansion limits off, like Android 7's expat (no amplification limit): the handler's bound must stop it.
        reader.setProperty("http://www.oracle.com/xml/jaxp/properties/entityExpansionLimit", "0");
        reader.setProperty("http://www.oracle.com/xml/jaxp/properties/entityReplacementLimit", "0");
        long started = System.nanoTime();
        Throwable thrown = bounded(new Parse() {
            @Override
            public void run() throws Exception {
                handler.parse(new ByteArrayInputStream(laughs()), reader, false);
            }
        }, 10_000);
        assertTrue("an XML failure (epg_parse_failed): " + thrown,
            thrown instanceof SAXException && !(((SAXException) thrown).getException() instanceof IOException));
        assertTrue("promptly", System.nanoTime() - started < 5_000_000_000L);
    }

    static void assertDeclarationsRefused(String why, String xml) throws Exception {
        try {
            parse(xml);
            throw new TestMain.AssertionFailed(why + ": entity declarations must be refused");
        } catch (SAXException expected) {
            assertTrue(why + ": an XML failure (epg_parse_failed), not I/O", !(expected.getException() instanceof IOException));
        }
    }

    public void testEntityDeclarationsAreRefusedBeforeAnyExpansion() throws Exception {
        String channel = "<tv><channel id=\"synthetic.x\"><display-name>A</display-name></channel></tv>";
        // Empty leaves: expat expands them with no handler callback, so only the prolog guard stops them.
        StringBuilder empty = new StringBuilder("<!DOCTYPE tv [<!ENTITY e0 \"\">");
        for (int i = 1; i < 12; i++) {
            empty.append("<!ENTITY e").append(i).append(" \"");
            for (int j = 0; j < 10; j++) empty.append("&e").append(i - 1).append(';');
            empty.append("\">");
        }
        empty.append("]><tv><channel id=\"synthetic.x\"><display-name>&e11;</display-name></channel></tv>");
        assertDeclarationsRefused("nested empty entities", empty.toString());
        assertDeclarationsRefused("external entity", "<!DOCTYPE tv [<!ENTITY ext SYSTEM \"http://synthetic.example/x\">]>" + channel);
        assertDeclarationsRefused("parameter entity", "<?xml version=\"1.0\"?><!DOCTYPE tv [<!ENTITY % p \"x\">]>" + channel);
        assertDeclarationsRefused("after a comment that looks like the root",
            "<!-- <tv> --><?pi <tv?><!DOCTYPE tv SYSTEM \"<tv>\" [<!-- ] > --><!ELEMENT tv ANY><!ENTITY a \"x\">]>" + channel);
        Collected sink = parse("<?xml version=\"1.0\"?><!-- <!ENTITY in a comment --><!DOCTYPE tv SYSTEM \"xmltv.dtd\">"
            + "<tv><channel id=\"synthetic.x\"><display-name>&lt;!ENTITY a \"x\"&gt;</display-name></channel></tv>");
        assertEquals("a guide without declarations parses, even with the word in text", "<!ENTITY a \"x\">", sink.channels.get(0)[1]);
    }

    public void testACancelledImportStopsInsideTheParserCallbacks() throws Exception {
        EpgTestSupport.Guide guide = new EpgTestSupport.Guide();
        for (int i = 0; i < 5000; i++) guide.channel("synthetic." + i, "Synthetic Channel " + i);
        Cancellable cancel = new Cancellable();
        cancel.cancel(EpgContract.TIMEOUT);
        Collected sink = new Collected();
        try {
            new XmltvHandler(sink, Long.MIN_VALUE, Long.MAX_VALUE, cancel).parse(new ByteArrayInputStream(guide.bytes()));
            throw new TestMain.AssertionFailed("a cancelled parse must stop");
        } catch (SAXException expected) {
            assertTrue("carries the cancellation", expected.getException() instanceof Cancellable.CancelledException);
        }
        assertTrue("stopped early: " + sink.channels.size(), sink.channels.size() < 5000);
    }

    /**
     * Android's SAXParserFactoryImpl rejects every feature outside http://xml.org/sax/features/,
     * and ExpatReader accepts only the external-entity features (as false) among those.
     */
    static final class AndroidLikeFactory extends SAXParserFactory {
        final Set<String> accepted = new HashSet<String>();
        final SAXParserFactory jdk = SAXParserFactory.newInstance();
        boolean secureProcessing;

        @Override
        public void setFeature(String name, boolean value) throws SAXNotRecognizedException, SAXNotSupportedException {
            if (!name.startsWith("http://xml.org/sax/features/")) throw new SAXNotRecognizedException(name);
            if (!(name.equals(XmltvHandler.EXTERNAL_GENERAL) || name.equals(XmltvHandler.EXTERNAL_PARAMETER)) || value) {
                throw new SAXNotSupportedException(name);
            }
            accepted.add(name);
        }

        @Override
        public boolean getFeature(String name) {
            return accepted.contains(name);
        }

        @Override
        public void setSchema(Schema schema) {
            throw new UnsupportedOperationException();
        }

        @Override
        public void setXIncludeAware(boolean state) {
            secureProcessing |= state;
        }

        @Override
        public SAXParser newSAXParser() throws ParserConfigurationException, SAXException {
            if (isNamespaceAware()) throw new ParserConfigurationException("namespaces must stay off");
            return jdk.newSAXParser();
        }
    }

    public void testParserSetupUsesOnlyFeaturesAndroidAccepts() throws Exception {
        AndroidLikeFactory factory = new AndroidLikeFactory();
        XmltvHandler.newReader(factory, new XmltvHandler(new Collected(), 0, 0));
        Set<String> expected = new HashSet<String>();
        expected.add(XmltvHandler.EXTERNAL_GENERAL);
        expected.add(XmltvHandler.EXTERNAL_PARAMETER);
        assertEquals("only the SAX-prefix external-entity features", expected, factory.accepted);
        assertTrue("no XInclude or secure processing", !factory.secureProcessing);
    }
}
