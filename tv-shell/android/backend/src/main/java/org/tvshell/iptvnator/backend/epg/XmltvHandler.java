package org.tvshell.iptvnator.backend.epg;

import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.util.HashSet;
import java.util.Set;

import javax.xml.parsers.ParserConfigurationException;
import javax.xml.parsers.SAXParserFactory;

import org.tvshell.iptvnator.backend.Cancellable;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.XMLReader;
import org.xml.sax.helpers.DefaultHandler;

/**
 * Streaming XMLTV reader, the subset desktop stores: channel {@code id}, first
 * {@code display-name}, first {@code icon@src}; programme {@code start}, {@code stop},
 * {@code channel}, first {@code title}, {@code desc}, {@code category}, {@code icon@src},
 * {@code rating/value} and {@code episode-num}.
 *
 * Memory stays bounded whatever the document holds: text is cut while it is read (desc 400
 * code points, other texts 1024), attributes at 2048, a repeated element is skipped without
 * buffering. Texts skip leading XML whitespace, keep the first N code points, then drop
 * trailing XML whitespace; an empty text counts as absent. Time stays bounded too: internal
 * entity expansion stops at {@link #AMPLIFICATION} times the bytes read, and the import's
 * cancellation is checked in the callbacks.
 *
 * A programme is dropped when its channel was not declared before it (XMLTV DTD order), when
 * a time is invalid or stop is before start, or when it ends before {@code keepStopFrom} or
 * starts after {@code keepStartUntil} (retention).
 */
final class XmltvHandler extends DefaultHandler {

    static final int DESC_CODE_POINTS = 400;
    static final int TEXT_CODE_POINTS = 1024;
    static final int ATTRIBUTE_CODE_POINTS = 2048;
    static final int MAX_CHANNELS = 50_000;
    /** Characters and elements delivered per byte read beyond which entity expansion fails the parse. */
    static final long AMPLIFICATION = 64;
    static final long AMPLIFICATION_FLOOR = 1 << 20;
    private static final int CANCEL_CHECK_MASK = 0x3FF;

    static final String EXTERNAL_GENERAL = "http://xml.org/sax/features/external-general-entities";
    static final String EXTERNAL_PARAMETER = "http://xml.org/sax/features/external-parameter-entities";
    /** Xerces only; Android's factory rejects every feature outside http://xml.org/sax/features/. */
    static final String LOAD_EXTERNAL_DTD = "http://apache.org/xml/features/nonvalidating/load-external-dtd";

    /** Receives kept rows; runtime failures stop the parse. */
    interface Sink {
        void channel(String id, String displayName, String iconUrl);

        void programme(Programme programme);
    }

    static final class Programme {
        String channel;
        long start;
        long stop;
        String title;
        String desc;
        String category;
        String iconUrl;
        String rating;
        String episodeNum;
    }

    private enum Field { NONE, DISPLAY_NAME, TITLE, DESC, CATEGORY, EPISODE_NUM, RATING_VALUE }

    private final Sink sink;
    private final Cancellable cancel;
    private Utf8Repair bytes;
    private long delivered;
    private int callbacks;
    private final long keepStopFrom;
    private final long keepStartUntil;
    private final Set<String> declared = new HashSet<String>();
    private final BoundedText text = new BoundedText();

    int channelsParsed;
    int programmesParsed;
    /** Programmes with valid times and a declared channel, before retention. */
    int programmesValid;
    int programmesKept;
    /** Span of the valid programmes, for the clock diagnostics of an empty import. */
    long firstStart = Long.MAX_VALUE;
    long lastStop = Long.MIN_VALUE;

    private int depth;
    private int channelDepth = -1;
    private int programmeDepth = -1;
    private int ratingDepth = -1;
    private Field capturing = Field.NONE;
    private int captureDepth;
    private String channelId;
    private String displayName;
    private String channelIcon;
    private boolean displayNameSeen;
    private boolean channelIconSeen;
    private boolean ratingSeen;
    private final Set<Field> seen = new HashSet<Field>();
    private Programme programme;
    private String startRaw;
    private String stopRaw;
    private boolean iconSeen;

    XmltvHandler(Sink sink, long keepStopFrom, long keepStartUntil) {
        this(sink, keepStopFrom, keepStartUntil, null);
    }

    /** {@code cancel} (may be null) is checked in the parser callbacks too: entity expansion reads no bytes. */
    XmltvHandler(Sink sink, long keepStopFrom, long keepStartUntil, Cancellable cancel) {
        this.sink = sink;
        this.keepStopFrom = keepStopFrom;
        this.keepStartUntil = keepStartUntil;
        this.cancel = cancel;
    }

    /**
     * A reader set up the same way on the JDK (Xerces) and Android (expat): namespaces off and
     * qName only; only the two external-entity features of the SAX prefix are set; anything
     * else only inside try/catch; never FEATURE_SECURE_PROCESSING. The entity resolver is the
     * real defence: it answers every external entity and DTD with an empty source.
     */
    static XMLReader newReader(SAXParserFactory factory, DefaultHandler handler) throws ParserConfigurationException, SAXException {
        factory.setNamespaceAware(false);
        factory.setFeature(EXTERNAL_GENERAL, false);
        factory.setFeature(EXTERNAL_PARAMETER, false);
        try {
            factory.setFeature(LOAD_EXTERNAL_DTD, false);
        } catch (ParserConfigurationException | SAXException | RuntimeException ignored) {
            // not this parser's feature; the entity resolver covers the DTD
        }
        XMLReader reader = factory.newSAXParser().getXMLReader();
        reader.setContentHandler(handler);
        reader.setErrorHandler(handler);
        reader.setEntityResolver(handler);
        try {
            // JDK only: a guide is one large document entity full of character references.
            reader.setProperty("http://www.oracle.com/xml/jaxp/properties/totalEntitySizeLimit", "0");
        } catch (SAXException | RuntimeException ignored) {
            // expat has no such limit
        }
        return reader;
    }

    /**
     * Parses {@code in} as UTF-8 whatever the declaration says, an invalid sequence read as U+FFFD
     * (desktop decodes it the same way).
     */
    void parse(InputStream in) throws IOException, SAXException, ParserConfigurationException {
        parse(in, newReader(SAXParserFactory.newInstance(), this));
    }

    /** With a reader from {@link #newReader} for this handler. */
    void parse(InputStream in, XMLReader reader) throws IOException, SAXException {
        parse(in, reader, true);
    }

    /** {@code guardProlog} false only for tests of the amplification bound behind the guard. */
    void parse(InputStream in, XMLReader reader, boolean guardProlog) throws IOException, SAXException {
        bytes = new Utf8Repair(in);
        InputSource source = new InputSource(guardProlog ? new PrologGuard(bytes) : bytes);
        source.setEncoding("UTF-8");
        try {
            reader.parse(source);
        } catch (PrologGuard.Rejected e) {
            throw new SAXException(e.getMessage());
        } catch (SAXException e) {
            if (e.getException() instanceof PrologGuard.Rejected) throw new SAXException(e.getMessage());
            throw e;
        }
    }

    /**
     * Every parser callback: cancellation now and then, and the amplification bound. Internal
     * entities expand without reading a byte (Android 7's expat has no limit of its own), and a
     * document delivers at most one character or element per byte read without them.
     */
    private void delivered(int amount) throws SAXException {
        delivered += amount;
        if ((++callbacks & CANCEL_CHECK_MASK) == 0 && cancel != null && cancel.isCancelled()) {
            throw new SAXException(new Cancellable.CancelledException());
        }
        if (delivered > AMPLIFICATION_FLOOR && bytes != null && delivered > AMPLIFICATION * bytes.bytesRead() + AMPLIFICATION_FLOOR) {
            throw new SAXException("XML entity expansion over " + AMPLIFICATION + " times the document");
        }
    }

    @Override
    public InputSource resolveEntity(String publicId, String systemId) {
        return new InputSource(new StringReader(""));
    }

    @Override
    public void startElement(String uri, String localName, String qName, Attributes attributes) throws SAXException {
        delivered(qName.length() + 2);
        depth++;
        if (capturing != Field.NONE) return;
        if (programmeDepth >= 0) {
            startInProgramme(qName, attributes);
        } else if (channelDepth >= 0) {
            if (depth != channelDepth + 1) return;
            if (qName.equals("display-name") && !displayNameSeen) {
                displayNameSeen = true;
                capture(Field.DISPLAY_NAME, TEXT_CODE_POINTS);
            } else if (qName.equals("icon") && !channelIconSeen) {
                channelIconSeen = true;
                channelIcon = attribute(attributes, "src");
            }
        } else if (qName.equals("channel")) {
            channelDepth = depth;
            channelId = attribute(attributes, "id");
            displayName = null;
            channelIcon = null;
            displayNameSeen = false;
            channelIconSeen = false;
        } else if (qName.equals("programme")) {
            programmeDepth = depth;
            programme = new Programme();
            programme.channel = attribute(attributes, "channel");
            startRaw = attribute(attributes, "start");
            stopRaw = attribute(attributes, "stop");
            seen.clear();
            ratingSeen = false;
            iconSeen = false;
        }
    }

    private void startInProgramme(String qName, Attributes attributes) {
        if (ratingDepth >= 0) {
            if (depth == ratingDepth + 1 && qName.equals("value") && seen.add(Field.RATING_VALUE)) {
                capture(Field.RATING_VALUE, TEXT_CODE_POINTS);
            }
            return;
        }
        if (depth != programmeDepth + 1) return;
        Field field = qName.equals("title") ? Field.TITLE : qName.equals("desc") ? Field.DESC
            : qName.equals("category") ? Field.CATEGORY : qName.equals("episode-num") ? Field.EPISODE_NUM : Field.NONE;
        if (field != Field.NONE) {
            if (seen.add(field)) capture(field, field == Field.DESC ? DESC_CODE_POINTS : TEXT_CODE_POINTS);
        } else if (qName.equals("icon") && !iconSeen) {
            iconSeen = true;
            programme.iconUrl = attribute(attributes, "src");
        } else if (qName.equals("rating") && !ratingSeen) {
            ratingSeen = true;
            ratingDepth = depth;
        }
    }

    private void capture(Field field, int limit) {
        capturing = field;
        captureDepth = depth;
        text.start(limit);
    }

    @Override
    public void characters(char[] ch, int start, int length) throws SAXException {
        delivered(length);
        if (capturing != Field.NONE) text.append(ch, start, length);
    }

    @Override
    public void endElement(String uri, String localName, String qName) throws SAXException {
        try {
            if (capturing != Field.NONE && depth == captureDepth) finishCapture();
            else if (depth == ratingDepth) ratingDepth = -1;
            else if (depth == programmeDepth) finishProgramme();
            else if (depth == channelDepth) finishChannel();
        } catch (RuntimeException e) {
            throw new SAXException(e);
        } finally {
            depth--;
        }
    }

    private void finishCapture() {
        String value = text.finish();
        Field field = capturing;
        capturing = Field.NONE;
        if (field == Field.DISPLAY_NAME) displayName = value;
        else if (field == Field.TITLE) programme.title = value;
        else if (field == Field.DESC) programme.desc = value;
        else if (field == Field.CATEGORY) programme.category = value;
        else if (field == Field.EPISODE_NUM) programme.episodeNum = value;
        else if (field == Field.RATING_VALUE) programme.rating = value;
    }

    private void finishChannel() {
        channelDepth = -1;
        channelsParsed++;
        String id = channelId;
        if (id == null || id.isEmpty() || declared.size() >= MAX_CHANNELS || !declared.add(id)) return;
        sink.channel(id, displayName == null ? id : displayName, channelIcon);
    }

    private void finishProgramme() {
        programmeDepth = -1;
        programmesParsed++;
        Programme p = programme;
        programme = null;
        if (p.channel == null || !declared.contains(p.channel)) return;
        p.start = XmltvTime.parse(startRaw);
        p.stop = XmltvTime.parse(stopRaw);
        if (p.start == XmltvTime.INVALID || p.stop == XmltvTime.INVALID || p.stop < p.start) return;
        programmesValid++;
        firstStart = Math.min(firstStart, p.start);
        lastStop = Math.max(lastStop, p.stop);
        if (p.stop < keepStopFrom || p.start > keepStartUntil) return;
        programmesKept++;
        sink.programme(p);
    }

    private static String attribute(Attributes attributes, String name) {
        String value = attributes.getValue(name);
        return value == null ? null : BoundedText.cut(value, ATTRIBUTE_CODE_POINTS);
    }
}
