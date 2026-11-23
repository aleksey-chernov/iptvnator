package org.tvshell.iptvnator.backend.epg;

import java.io.IOException;
import java.io.InputStream;

/**
 * The guide's bytes with every invalid UTF-8 sequence replaced by U+FFFD (EF BF BD), so the strict
 * UTF-8 decoder of the XML parser accepts a guide the desktop and the Node reference import
 * ({@code Buffer.toString('utf8')}). The replacement follows the WHATWG UTF-8 decoder: each
 * maximal subpart of an ill-formed sequence becomes one U+FFFD, and a sequence cut by the end of
 * the input becomes one U+FFFD. Valid bytes pass through unchanged, copied in runs, so the parser
 * keeps its byte path. Counts the bytes read for {@link XmltvHandler}'s amplification bound.
 */
final class Utf8Repair extends InputStream {

    private static final byte[] REPLACEMENT = { (byte) 0xEF, (byte) 0xBF, (byte) 0xBD };

    private final InputStream in;
    private final byte[] buf = new byte[16 * 1024];
    private int pos;
    private int limit;
    private boolean eof;
    /** A unit that did not fit in the caller's array, or a replacement, served first. */
    private final byte[] spill = new byte[4];
    private int spillPos;
    private int spillLen;
    private final byte[] one = new byte[1];
    private long bytesRead;

    Utf8Repair(InputStream in) {
        this.in = in;
    }

    /** Bytes read from the underlying stream so far. */
    long bytesRead() {
        return bytesRead;
    }

    @Override
    public int read() throws IOException {
        return read(one, 0, 1) == -1 ? -1 : one[0] & 0xff;
    }

    @Override
    public int read(byte[] b, int off, int len) throws IOException {
        if (len == 0) return 0;
        int n = 0;
        while (n < len) {
            if (spillPos < spillLen) {
                int k = Math.min(spillLen - spillPos, len - n);
                System.arraycopy(spill, spillPos, b, off + n, k);
                spillPos += k;
                n += k;
                continue;
            }
            if (pos == limit) {
                if (eof || n > 0) break;
                fill();
                continue;
            }
            int end = Math.min(limit, pos + (len - n));
            int p = pos;
            int unit = 1;
            while (p < end) {
                if (buf[p] >= 0) {
                    p++;
                    continue;
                }
                unit = sequence(p);
                if (unit <= 0 || p + unit > end) break;
                p += unit;
            }
            if (p > pos) {
                System.arraycopy(buf, pos, b, off + n, p - pos);
                n += p - pos;
                pos = p;
            } else if (unit == 0) {
                if (n > 0) break;
                fill();
            } else if (unit > 0) {
                System.arraycopy(buf, pos, spill, 0, unit);
                spillPos = 0;
                spillLen = unit;
                pos += unit;
            } else {
                System.arraycopy(REPLACEMENT, 0, spill, 0, 3);
                spillPos = 0;
                spillLen = 3;
                pos -= unit;
            }
        }
        return n == 0 && eof ? -1 : n;
    }

    /**
     * The sequence whose lead byte (0x80 or above) is at {@code p}: its length when valid, 0 when
     * the buffer ends before it is decided and more input may come, or minus the number of bytes
     * one U+FFFD replaces.
     */
    private int sequence(int p) {
        int lead = buf[p] & 0xff;
        int need;
        int lo = 0x80;
        int hi = 0xBF;
        if (lead >= 0xC2 && lead <= 0xDF) {
            need = 1;
        } else if (lead >= 0xE0 && lead <= 0xEF) {
            need = 2;
            if (lead == 0xE0) lo = 0xA0;
            else if (lead == 0xED) hi = 0x9F;
        } else if (lead >= 0xF0 && lead <= 0xF4) {
            need = 3;
            if (lead == 0xF0) lo = 0x90;
            else if (lead == 0xF4) hi = 0x8F;
        } else {
            return -1;
        }
        for (int i = 1; i <= need; i++) {
            if (p + i >= limit) return eof ? -i : 0;
            int c = buf[p + i] & 0xff;
            if (c < lo || c > hi) return -i;
            lo = 0x80;
            hi = 0xBF;
        }
        return need + 1;
    }

    /** Keeps the unread bytes and reads more after them; sets {@link #eof} at the end. */
    private void fill() throws IOException {
        if (pos > 0) {
            System.arraycopy(buf, pos, buf, 0, limit - pos);
            limit -= pos;
            pos = 0;
        }
        int read = in.read(buf, limit, buf.length - limit);
        if (read == -1) {
            eof = true;
        } else {
            limit += read;
            bytesRead += read;
        }
    }

    @Override
    public int available() throws IOException {
        return (spillLen - spillPos) + (limit - pos);
    }

    @Override
    public void close() throws IOException {
        in.close();
    }
}
