package org.tvshell.iptvnator.backend.epg;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;

/**
 * Refuses a guide whose prolog declares entities ({@code <!ENTITY} in the DOCTYPE's internal
 * subset). Android 7's expat expands internal entities without any amplification limit, and
 * nested entities that expand to nothing reach no handler callback, so neither the cancel check
 * nor the amplification bound in {@link XmltvHandler} could stop them. XMLTV guides declare no
 * entities, and the desktop parser does not expand them either. Scans the bytes up to the root
 * element only (comments, processing instructions and quoted literals skipped), then passes them
 * through untouched.
 */
final class PrologGuard extends FilterInputStream {

    /** The guide declares entities: an XML format failure (epg_parse_failed). */
    static final class Rejected extends IOException {
        Rejected() {
            super("XML entity declarations are not supported");
        }
    }

    private static final int TEXT = 0;
    private static final int LT = 1;
    private static final int BANG = 2;
    private static final int PI = 3;
    private static final int COMMENT = 4;
    private static final int DECL = 5;
    private static final int DONE = 6;

    private int state = TEXT;
    /** Inside the DOCTYPE's internal subset: where TEXT resumes after a declaration or comment. */
    private boolean subset;
    private boolean doctype;
    private final StringBuilder word = new StringBuilder(8);
    private int quote;
    private int prev;
    private int dashes;

    PrologGuard(InputStream in) {
        super(in);
    }

    @Override
    public int read() throws IOException {
        int b = in.read();
        if (b >= 0 && state != DONE) scan(b);
        return b;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
        int n = in.read(b, off, len);
        for (int i = 0; i < n && state != DONE; i++) scan(b[off + i] & 0xff);
        return n;
    }

    @Override
    public long skip(long n) throws IOException {
        if (state == DONE) return in.skip(n);
        return read() == -1 ? 0 : 1;
    }

    @Override
    public boolean markSupported() {
        return false;
    }

    private void scan(int c) throws Rejected {
        switch (state) {
            case TEXT:
                if (c == '<') state = LT;
                else if (subset && c == ']') subset = false;
                break;
            case LT:
                if (c == '?') {
                    state = PI;
                    prev = 0;
                } else if (c == '!') {
                    state = BANG;
                    word.setLength(0);
                } else {
                    // The root element (or malformed markup the parser rejects): the prolog is over.
                    state = subset ? TEXT : DONE;
                }
                break;
            case BANG:
                if (c == '-' && word.length() == 0) {
                    word.append('-');
                } else if (c == '-' && word.length() == 1 && word.charAt(0) == '-') {
                    state = COMMENT;
                    dashes = 0;
                } else if (c >= 'A' && c <= 'Z' && word.length() < 8) {
                    word.append((char) c);
                    if ("ENTITY".contentEquals(word)) throw new Rejected();
                } else {
                    doctype = "DOCTYPE".contentEquals(word);
                    state = DECL;
                    quote = 0;
                    if (c == '>' || c == '[') scan(c);
                }
                break;
            case DECL:
                if (quote != 0) {
                    if (c == quote) quote = 0;
                } else if (c == '"' || c == '\'') {
                    quote = c;
                } else if (c == '[' && doctype) {
                    subset = true;
                    doctype = false;
                    state = TEXT;
                } else if (c == '>') {
                    doctype = false;
                    state = TEXT;
                }
                break;
            case COMMENT:
                if (c == '>' && dashes >= 2) state = TEXT;
                dashes = c == '-' ? dashes + 1 : 0;
                break;
            case PI:
                if (c == '>' && prev == '?') state = TEXT;
                prev = c;
                break;
            default:
                break;
        }
    }
}
