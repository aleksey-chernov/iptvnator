package org.tvshell.iptvnator.backend.epg;

import java.io.IOException;
import java.io.InputStream;
import java.util.zip.ZipException;

import org.tvshell.iptvnator.backend.Cancellable;
import org.tvshell.iptvnator.backend.HttpFetcher;
import org.tvshell.iptvnator.backend.ProviderException;
import org.xml.sax.SAXException;

/**
 * Downloads and stores one guide under a new generation: HTTP stream, gzip layers, SAX,
 * in-memory batches flushed in short transactions. It does not publish: the caller makes the
 * generation active once {@link #run} returns, so a failed, cancelled or killed import leaves
 * the previous guide in place and its rows are deleted as an unpublished generation.
 *
 * Retention keeps programmes that end after {@code now - 24 h} and start before
 * {@code now + 14 d}. When that keeps nothing, or under 5 % of the valid programmes (a clock
 * not yet synced at boot), the import fails with {@code epg_empty} instead of publishing.
 */
final class EpgImporter {

    static final long RETAIN_PAST_MS = 24L * 60 * 60 * 1000;
    static final long RETAIN_FUTURE_MS = 14L * 24 * 60 * 60 * 1000;
    static final long MAX_WIRE_BYTES = GuideStreams.MAX_DECODED_BYTES;

    /** An import that did not produce a guide; {@code code} is an error code or {@link EpgContract#CANCELLED}. */
    static final class Failure extends Exception {
        private static final long serialVersionUID = 1L;
        final String code;

        Failure(String code, String detail) {
            super(detail);
            this.code = code;
        }
    }

    /** Progress of the running import: bytes arrive, a batch was stored. */
    interface Progress {
        void bytesRead();

        void stats(int totalChannels, int totalPrograms);
    }

    static final class Outcome {
        final int channels;
        final int programmes;
        final int parsed;

        Outcome(int channels, int programmes, int parsed) {
            this.channels = channels;
            this.programmes = programmes;
            this.parsed = parsed;
        }
    }

    private final SqlDb db;
    private final HttpFetcher fetcher;
    private final int readTimeoutMs;

    EpgImporter(SqlDb db, HttpFetcher fetcher, int readTimeoutMs) {
        this.db = db;
        this.fetcher = fetcher;
        this.readTimeoutMs = readTimeoutMs;
    }

    Outcome run(String url, long gen, long nowMs, final Cancellable cancel, final Progress progress) throws Failure {
        final XmltvHandler[] handler = new XmltvHandler[1];
        final GuideBatch batch = new GuideBatch(db, gen, cancel, new GuideBatch.Listener() {
            @Override
            public void flushed() {
                progress.stats(handler[0].channelsParsed, handler[0].programmesParsed);
            }
        });
        handler[0] = new XmltvHandler(batch, nowMs - RETAIN_PAST_MS, nowMs + RETAIN_FUTURE_MS, cancel);
        final Runnable onRead = new Runnable() {
            @Override
            public void run() {
                progress.bytesRead();
            }
        };
        try {
            fetcher.stream(url, null, readTimeoutMs, MAX_WIRE_BYTES, cancel, new HttpFetcher.BodyConsumer() {
                @Override
                public void accept(InputStream body, String contentType) throws Exception {
                    consume(body, cancel, onRead, handler[0], batch);
                }
            });
        } catch (ProviderException e) {
            throw failure(cancel, providerCode(e), e);
        } catch (HttpFetcher.ConsumerException e) {
            Throwable cause = e.getCause();
            if (cause instanceof Failure) throw failure(cancel, ((Failure) cause).code, cause);
            if (cause instanceof SqlDb.SqlException) throw failure(cancel, EpgContract.STORAGE, cause);
            throw failure(cancel, EpgContract.PARSE_FAILED, cause);
        } finally {
            batch.close();
        }
        if (cancel.isCancelled()) throw failure(cancel, EpgContract.CANCELLED, null);
        XmltvHandler h = handler[0];
        if (h.programmesKept == 0 || h.programmesKept * 20L < h.programmesValid) {
            String span = h.programmesValid == 0 ? "no valid programmes" : "guide " + XmltvTime.iso(h.firstStart) + " to " + XmltvTime.iso(h.lastStop);
            throw new Failure(EpgContract.EMPTY, "kept " + h.programmesKept + " of " + h.programmesValid + " valid programmes; clock "
                + XmltvTime.iso(nowMs) + ", " + span);
        }
        progress.stats(h.channelsParsed, h.programmesParsed);
        return new Outcome(batch.channelsWritten, batch.programmesWritten, h.programmesParsed);
    }

    /** Inside the HTTP stream: IOExceptions left here are network failures; format errors become Failures. */
    private static void consume(InputStream body, Cancellable cancel, Runnable onRead, XmltvHandler handler, GuideBatch batch)
        throws Exception {
        try {
            GuideStreams.Opened opened = GuideStreams.open(body, cancel, onRead);
            handler.parse(opened.xml);
            opened.finish();
            batch.flush();
        } catch (GuideStreams.TooLarge e) {
            throw new Failure(EpgContract.TOO_LARGE, "decompressed guide over the cap");
        } catch (ZipException | GuideStreams.Malformed e) {
            throw new Failure(EpgContract.PARSE_FAILED, "malformed gzip");
        } catch (SAXException e) {
            Exception inner = e.getException();
            if (inner instanceof IOException) throw (IOException) inner;
            if (inner instanceof SqlDb.SqlException) throw (SqlDb.SqlException) inner;
            if (inner instanceof IllegalStateException && cancel.isCancelled()) throw new Cancellable.CancelledException();
            throw new Failure(EpgContract.PARSE_FAILED, "XML");
        } catch (IllegalStateException e) {
            if (cancel.isCancelled()) throw new Cancellable.CancelledException();
            throw e;
        }
    }

    private static Failure failure(Cancellable cancel, String code, Throwable cause) {
        if (cancel.isCancelled()) {
            String reason = cancel.reason();
            code = EpgContract.TIMEOUT.equals(reason) ? EpgContract.TIMEOUT : EpgContract.CANCELLED;
        }
        String detail = cause == null ? code : cause.getClass().getSimpleName() + (cause.getMessage() == null ? "" : ": " + cause.getMessage());
        Failure failure = new Failure(code, detail);
        if (cause != null) failure.initCause(cause);
        return failure;
    }

    static String providerCode(ProviderException e) {
        if (e.hasHttpStatus()) return EpgContract.HTTP_STATUS;
        String code = e.code == null ? "" : e.code;
        if (code.equals("ETIMEDOUT")) return EpgContract.TIMEOUT;
        if (code.equals("ERR_RESPONSE_TOO_LARGE")) return EpgContract.TOO_LARGE;
        if (code.equals("ERR_INVALID_URL") || code.equals("ERR_INVALID_PROTOCOL")) return EpgContract.INVALID_URL;
        return EpgContract.NETWORK;
    }
}
