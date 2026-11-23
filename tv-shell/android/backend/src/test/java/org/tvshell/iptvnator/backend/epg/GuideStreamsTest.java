package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.zip.GZIPInputStream;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.TestMain;

/** Gzip layers by magic bytes, multi-member gzip on a stream that reports nothing available, caps. */
public class GuideStreamsTest {

    /** Like a network stream: available() is 0 and reads return a few bytes at a time. */
    static final class TrickleStream extends InputStream {
        private final ByteArrayInputStream in;

        TrickleStream(byte[] bytes) {
            in = new ByteArrayInputStream(bytes);
        }

        @Override
        public int read() {
            return in.read();
        }

        @Override
        public int read(byte[] buffer, int offset, int length) {
            return in.read(buffer, offset, Math.min(length, 5));
        }

        @Override
        public int available() {
            return 0;
        }
    }

    static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int n;
        while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
        return out.toByteArray();
    }

    static String opened(byte[] body) throws IOException {
        GuideStreams.Opened opened = GuideStreams.open(new TrickleStream(body), new Cancellable(), null);
        String text = new String(readAll(opened.xml), EpgTestSupport.UTF8);
        opened.finish();
        return text;
    }

    private static byte[] concat(byte[] a, byte[] b) {
        byte[] out = new byte[a.length + b.length];
        System.arraycopy(a, 0, out, 0, a.length);
        System.arraycopy(b, 0, out, a.length, b.length);
        return out;
    }

    public void testPlainGzipAndDoubleGzipBySniffing() throws Exception {
        byte[] xml = "<tv>Synthetic</tv>".getBytes(EpgTestSupport.UTF8);
        assertEquals("plain", "<tv>Synthetic</tv>", opened(xml));
        assertEquals("gzip without headers", "<tv>Synthetic</tv>", opened(EpgTestSupport.gzip(xml)));
        assertEquals("gzip twice", "<tv>Synthetic</tv>", opened(EpgTestSupport.gzip(EpgTestSupport.gzip(xml))));
        byte[] bom = concat(new byte[] { (byte) 0xef, (byte) 0xbb, (byte) 0xbf }, xml);
        assertEquals("UTF-8 BOM dropped", "<tv>Synthetic</tv>", opened(EpgTestSupport.gzip(bom)));
        assertEquals("empty body", "", opened(new byte[0]));
        assertEquals("one byte", "<", opened(new byte[] { '<' }));
    }

    public void testMultiMemberGzipIsReadToTheEndWhenNothingIsReportedAvailable() throws Exception {
        byte[] first = EpgTestSupport.gzip("<tv><channel id=\"synthetic.a\"/>".getBytes(EpgTestSupport.UTF8));
        byte[] second = EpgTestSupport.gzip("<channel id=\"synthetic.b\"/></tv>".getBytes(EpgTestSupport.UTF8));
        byte[] both = concat(first, second);
        // Older decoders (Android's, JDK before the JDK-7036144 fix) stop after the first member
        // here; a fixed JDK reads on regardless, so this only shows what the decoder alone does.
        String plainDecoder = new String(readAll(new GZIPInputStream(new TrickleStream(both))), EpgTestSupport.UTF8);
        assertTrue("decoder alone: " + plainDecoder, plainDecoder.startsWith("<tv><channel id=\"synthetic.a\"/>"));
        assertEquals("with the wrapper, both members", "<tv><channel id=\"synthetic.a\"/><channel id=\"synthetic.b\"/></tv>", opened(both));
        // The wrapper is what such a decoder sees: available() stays 1 until the real end.
        GuideStreams.Counting counting = new GuideStreams.Counting(new TrickleStream(both), Long.MAX_VALUE, null, null);
        assertEquals("available before the end", Integer.valueOf(1), Integer.valueOf(counting.available()));
        readAll(counting);
        assertEquals("not after it", Integer.valueOf(0), Integer.valueOf(counting.available()));
    }

    public void testDataAfterTheLastMemberAndCapsFail() throws Exception {
        byte[] gz = EpgTestSupport.gzip("<tv/>".getBytes(EpgTestSupport.UTF8));
        try {
            opened(concat(gz, "trailing".getBytes(EpgTestSupport.UTF8)));
            throw new TestMain.AssertionFailed("trailing data must fail");
        } catch (IOException expected) {
            // Malformed (or ZipException from a garbage header): epg_parse_failed
        }
        byte[] big = new byte[10_000];
        GuideStreams.Opened opened = GuideStreams.open(new ByteArrayInputStream(EpgTestSupport.gzip(big)), new Cancellable(), null, 4096);
        try {
            readAll(opened.xml);
            throw new TestMain.AssertionFailed("decoded cap");
        } catch (GuideStreams.TooLarge expected) {
            // epg_too_large
        }
        Cancellable cancel = new Cancellable();
        GuideStreams.Opened cancelled = GuideStreams.open(new ByteArrayInputStream(big), cancel, null);
        cancel.cancel("cancelled");
        try {
            readAll(cancelled.xml);
            throw new TestMain.AssertionFailed("cancelled read");
        } catch (Cancellable.CancelledException expected) {
            assertTrue("reason kept", "cancelled".equals(cancel.reason()));
        }
    }
}
