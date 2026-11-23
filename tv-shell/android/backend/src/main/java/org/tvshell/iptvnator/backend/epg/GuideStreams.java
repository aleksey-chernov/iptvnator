package org.tvshell.iptvnator.backend.epg;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.PushbackInputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

import org.tvshell.iptvnator.backend.Cancellable;

/**
 * The guide's byte layers between the HTTP body and the XML parser: up to two gzip layers found
 * by their magic bytes whatever the headers say (a {@code .xml.gz} file is often served as
 * octet-stream, sometimes also with Content-Encoding gzip), a cap on the decompressed size and
 * a UTF-8 byte order mark dropped.
 *
 * Every stream a gzip decoder reads from answers {@code available() = 1} until its end: Android's
 * and the JDK's decoder look for another member only when bytes are reported available, and a
 * network stream reports only what is buffered, so a multi-member guide would stop after the
 * first member. Once the XML is read to its end, each gzip layer's input must be at its end too.
 */
final class GuideStreams {

    static final long MAX_DECODED_BYTES = 1024L * 1024 * 1024;
    private static final int GZIP_LAYERS = 2;

    /** The decompressed guide went over {@link #MAX_DECODED_BYTES}. */
    static final class TooLarge extends IOException {
        private static final long serialVersionUID = 1L;

        TooLarge() {
            super("Guide too large");
        }
    }

    /** The bytes are not a well-formed gzip guide (data after the last member). */
    static final class Malformed extends IOException {
        private static final long serialVersionUID = 1L;

        Malformed(String message) {
            super(message);
        }
    }

    /** Counts, enforces a cap and cancellation, reports reads, and is "available" until EOF. */
    static final class Counting extends FilterInputStream {
        private final long cap;
        private final Cancellable cancel;
        private final Runnable onRead;
        private final byte[] one = new byte[1];
        private long count;
        private boolean eof;

        Counting(InputStream in, long cap, Cancellable cancel, Runnable onRead) {
            super(in);
            this.cap = cap;
            this.cancel = cancel;
            this.onRead = onRead;
        }

        @Override
        public int read() throws IOException {
            return read(one, 0, 1) == -1 ? -1 : one[0] & 0xff;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (cancel != null) cancel.throwIfCancelled();
            if (eof) return -1;
            int read = super.read(buffer, offset, length);
            if (read == -1) {
                eof = true;
            } else {
                count += read;
                if (count > cap) throw new TooLarge();
                if (onRead != null) onRead.run();
            }
            return read;
        }

        @Override
        public long skip(long n) throws IOException {
            byte[] buffer = new byte[(int) Math.min(8192, Math.max(1, n))];
            long skipped = 0;
            while (skipped < n) {
                int read = read(buffer, 0, (int) Math.min(buffer.length, n - skipped));
                if (read == -1) break;
                skipped += read;
            }
            return skipped;
        }

        @Override
        public int available() {
            return eof ? 0 : 1;
        }

        long count() {
            return count;
        }
    }

    /** The XML byte stream plus what {@link #finish} checks. */
    static final class Opened {
        final InputStream xml;
        private final List<InputStream> gzipInputs;

        Opened(InputStream xml, List<InputStream> gzipInputs) {
            this.xml = xml;
            this.gzipInputs = gzipInputs;
        }

        /** Reads the rest of the XML (trailing whitespace) and checks no gzip layer stopped early. */
        void finish() throws IOException {
            byte[] buffer = new byte[16 * 1024];
            while (xml.read(buffer) != -1) {
                // drained through the cap
            }
            for (int i = gzipInputs.size() - 1; i >= 0; i--) {
                if (gzipInputs.get(i).read() != -1) throw new Malformed("Data after the compressed guide");
            }
        }
    }

    private GuideStreams() {
    }

    static Opened open(InputStream body, Cancellable cancel, Runnable onRead) throws IOException {
        return open(body, cancel, onRead, MAX_DECODED_BYTES);
    }

    static Opened open(InputStream body, Cancellable cancel, Runnable onRead, long maxDecoded) throws IOException {
        InputStream current = new Counting(body, Long.MAX_VALUE, cancel, onRead);
        List<InputStream> gzipInputs = new ArrayList<InputStream>();
        for (int layer = 0; layer < GZIP_LAYERS; layer++) {
            PushbackInputStream peek = new PushbackInputStream(current, 2);
            int first = peek.read();
            int second = first == -1 ? -1 : peek.read();
            if (second != -1) peek.unread(second);
            if (first != -1) peek.unread(first);
            if (first != 0x1f || second != 0x8b) {
                current = peek;
                break;
            }
            gzipInputs.add(peek);
            current = new Counting(new GZIPInputStream(peek, 64 * 1024), Long.MAX_VALUE, cancel, null);
        }
        Counting decoded = new Counting(current, maxDecoded, cancel, null);
        PushbackInputStream bom = new PushbackInputStream(decoded, 3);
        byte[] head = new byte[3];
        int read = 0;
        while (read < 3) {
            int n = bom.read(head, read, 3 - read);
            if (n == -1) break;
            read += n;
        }
        boolean utf8Bom = read == 3 && (head[0] & 0xff) == 0xef && (head[1] & 0xff) == 0xbb && (head[2] & 0xff) == 0xbf;
        if (!utf8Bom && read > 0) bom.unread(head, 0, read);
        // The XML parser closes its input when the document ends; finish() still reads past it.
        InputStream xml = new FilterInputStream(bom) {
            @Override
            public void close() {
                // the HTTP layer closes the body
            }
        };
        return new Opened(xml, gzipInputs);
    }
}
