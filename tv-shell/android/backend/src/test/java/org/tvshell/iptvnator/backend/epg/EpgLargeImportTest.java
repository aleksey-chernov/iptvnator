package org.tvshell.iptvnator.backend.epg;

import static org.tvshell.iptvnator.backend.TestMain.assertEquals;
import static org.tvshell.iptvnator.backend.TestMain.assertTrue;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.HOUR;
import static org.tvshell.iptvnator.backend.epg.EpgTestSupport.NOW;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

import org.tvshell.iptvnator.backend.HttpFetcher;

/**
 * A generated guide of about 150 MB, one 50 MB {@code <desc>} included, streamed over a real
 * socket and imported by a JVM capped at {@value #HEAP_MB} MB: the import never holds the
 * document, a text node or the stored rows in memory.
 */
public class EpgLargeImportTest {

    static final int HEAP_MB = 96;
    static final long TARGET_BYTES = 150L * 1024 * 1024;
    static final int CHANNELS = 2000;
    static final long HUGE_DESC_BYTES = 50L * 1024 * 1024;

    public void testA150MegabyteGuideImportsWithinABoundedHeap() throws Exception {
        String java = System.getProperty("java.home") + File.separator + "bin" + File.separator + "java";
        ProcessBuilder builder = new ProcessBuilder(java, "-Xmx" + HEAP_MB + "m", "-cp", System.getProperty("java.class.path"),
            Child.class.getName());
        builder.redirectErrorStream(true);
        long started = System.nanoTime();
        Process child = builder.start();
        String output = new String(GuideStreamsTest.readAll(child.getInputStream()), EpgTestSupport.UTF8).trim();
        int exit = child.waitFor();
        long ms = (System.nanoTime() - started) / 1_000_000L;
        System.out.println("       large import (-Xmx" + HEAP_MB + "m, child JVM total " + ms + " ms): " + output);
        assertEquals("child exit, output: " + output, Integer.valueOf(0), Integer.valueOf(exit));
        assertTrue("imported: " + output, output.contains("state=idle"));
    }

    /** Child JVM: serves the generated guide on loopback and imports it through EpgService. */
    public static final class Child {
        private Child() {
        }

        static void programme(StringBuilder sb, int channel, long start, long stop, int n) {
            sb.append("<programme start=\"").append(EpgTestSupport.xmltv(start)).append("\" stop=\"").append(EpgTestSupport.xmltv(stop))
                .append("\" channel=\"synthetic.").append(channel).append("\"><title>Synthetic Programme ").append(n)
                .append(" &amp; Friends</title><desc>");
            for (int i = 0; i < 9; i++) sb.append("Synthetic description text for a long programme summary, part ").append(i).append(". ");
            sb.append("</desc><category>Synthetic</category><episode-num system=\"onscreen\">E").append(n).append("</episode-num></programme>\n");
        }

        /** Streams the guide in chunks; nothing larger than one chunk exists at a time. */
        static final class Generator implements EpgTestSupport.GuideServer.Body {
            final AtomicLong written = new AtomicLong();
            volatile int programmes;

            @Override
            public void write(OutputStream out) throws IOException {
                StringBuilder sb = new StringBuilder(80 * 1024);
                sb.append("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<tv>\n");
                for (int c = 0; c < CHANNELS; c++) {
                    sb.append("<channel id=\"synthetic.").append(c).append("\"><display-name>Synthetic Channel ").append(c)
                        .append("</display-name></channel>\n");
                }
                flush(sb, out);
                sb.append("<programme start=\"").append(EpgTestSupport.xmltv(NOW)).append("\" stop=\"").append(EpgTestSupport.xmltv(NOW + HOUR))
                    .append("\" channel=\"synthetic.0\"><title>Synthetic Huge Desc</title><desc>");
                flush(sb, out);
                byte[] text = "Synthetic huge description &amp; more text. ".getBytes(EpgTestSupport.UTF8);
                byte[] chunk = new byte[64 * 1024 / text.length * text.length];
                for (int i = 0; i < chunk.length; i++) chunk[i] = text[i % text.length];
                for (long sent = 0; sent < HUGE_DESC_BYTES; sent += chunk.length) {
                    out.write(chunk);
                    written.addAndGet(chunk.length);
                }
                sb.append("</desc></programme>\n");
                int n = 1;
                long slot = 150L * 60_000;
                while (written.get() < TARGET_BYTES) {
                    while (sb.length() < 64 * 1024) {
                        long start = NOW - 20 * HOUR + (n / CHANNELS) * slot;
                        programme(sb, n % CHANNELS, start, start + slot, n);
                        n++;
                    }
                    flush(sb, out);
                }
                sb.append("</tv>\n");
                flush(sb, out);
                programmes = n;
            }

            private void flush(StringBuilder sb, OutputStream out) throws IOException {
                byte[] bytes = sb.toString().getBytes(EpgTestSupport.UTF8);
                out.write(bytes);
                written.addAndGet(bytes.length);
                sb.setLength(0);
            }
        }

        @SuppressWarnings("unchecked")
        public static void main(String[] args) throws Exception {
            try {
                Generator generator = new Generator();
                EpgTestSupport.GuideServer server = new EpgTestSupport.GuideServer();
                EpgTestSupport.GuideServer.Route route = new EpgTestSupport.GuideServer.Route();
                route.body = generator;
                String url = server.put("/synthetic-large.xml", route);
                EpgService.Options options = EpgTestSupport.fastOptions();
                options.readTimeoutMs = 60_000;
                EpgService service = EpgTestSupport.service(new File(EpgTestSupport.tempDir("large"), "epg.db"), new HttpFetcher(),
                    new EpgTestSupport.Clock(), new EpgTestSupport.Log(), options);
                long started = System.nanoTime();
                service.importUrls(EpgTestSupport.list(url), EpgTestSupport.list(), false);
                Map<String, Object> status = EpgTestSupport.awaitIdle(service, 15 * 60_000);
                long ms = (System.nanoTime() - started) / 1_000_000L;
                Map<String, Object> source = (Map<String, Object>) ((List<Object>) status.get("sources")).get(0);
                long searchStarted = System.nanoTime();
                List<Object> hits = service.queries(null).search("Synthetic Huge Desc", 1);
                long searchMs = (System.nanoTime() - searchStarted) / 1_000_000L;
                String desc = hits.isEmpty() ? "" : (String) ((Map<String, Object>) hits.get(0)).get("desc");
                Runtime rt = Runtime.getRuntime();
                System.out.println("state=" + source.get("state") + " errorCode=" + source.get("errorCode") + " import_ms=" + ms
                    + " wire_mb=" + generator.written.get() / (1024 * 1024) + " programmes=" + source.get("programmes")
                    + " of " + generator.programmes + " huge_desc_code_points=" + desc.codePointCount(0, desc.length())
                    + " search_ms=" + searchMs + " heap_used_mb=" + (rt.totalMemory() - rt.freeMemory()) / (1024 * 1024));
                service.close();
                server.close();
                // 400 code points of "Synthetic huge description & more text. ", whose trailing space is trimmed.
                boolean ok = "idle".equals(source.get("state")) && ((Number) source.get("programmes")).intValue() == generator.programmes
                    && desc.codePointCount(0, desc.length()) == XmltvHandler.DESC_CODE_POINTS - 1;
                System.exit(ok ? 0 : 2);
            } catch (OutOfMemoryError e) {
                System.out.println("OutOfMemoryError");
                System.exit(3);
            }
        }
    }
}
