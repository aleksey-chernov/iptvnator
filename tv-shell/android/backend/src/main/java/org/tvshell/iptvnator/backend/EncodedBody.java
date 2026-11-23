package org.tvshell.iptvnator.backend;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;

/**
 * The provider's body as it comes off the wire: counts bytes against a cap and against the
 * declared Content-Length, and remembers a read failure so a decoder that swallowed it cannot
 * make a truncated body look complete.
 */
final class EncodedBody extends FilterInputStream {
    private final long declared;
    private final long cap;
    private final byte[] singleByte = new byte[1];
    private long count;
    private boolean eof;
    private IOException failure;

    EncodedBody(InputStream in, long declared, long cap) {
        super(in);
        this.declared = declared;
        this.cap = cap;
    }

    @Override
    public int read() throws IOException {
        return read(singleByte, 0, 1) == -1 ? -1 : singleByte[0] & 0xff;
    }

    @Override
    public int read(byte[] buffer, int offset, int length) throws IOException {
        try {
            int read = super.read(buffer, offset, length);
            if (read == -1) eof = true;
            else count += read;
            if (count > cap) throw new HttpFetcher.TooLargeException();
            return read;
        } catch (IOException e) {
            failure = e;
            throw e;
        }
    }

    @Override
    public int available() {
        // Android's gzip decoder uses this to decide whether to try the next member.
        return eof || count == declared ? 0 : 1;
    }

    void requireComplete() throws IOException {
        if (failure != null) throw failure;
        if ((declared >= 0 && count != declared) || (declared < 0 && !eof && read() != -1)) {
            throw new IOException("Incomplete provider response");
        }
    }

    /**
     * HttpFetcher.stream's body handling: the wire bytes capped at {@code cap}, Content-Encoding
     * ({@code encoding}, lowercase) decoded, the body complete once the consumer returns.
     * IOExceptions become network errors; anything else the consumer throws is passed on.
     */
    static void consume(HttpURLConnection connection, String encoding, long cap, HttpFetcher.BodyConsumer consumer)
        throws ProviderException, HttpFetcher.ConsumerException {
        InputStream in = null;
        try {
            in = connection.getInputStream();
            EncodedBody wire = new EncodedBody(in, connection.getContentLengthLong(), cap);
            InputStream body = encoding.contains("gzip") ? new GZIPInputStream(wire)
                : encoding.contains("deflate") ? new InflaterInputStream(wire) : wire;
            consumer.accept(body, connection.getContentType());
            wire.requireComplete();
        } catch (HttpFetcher.TooLargeException e) {
            throw HttpFetcher.tooLarge();
        } catch (IOException e) {
            throw HttpFetcher.mapNetworkError(e);
        } catch (Exception e) {
            throw new HttpFetcher.ConsumerException(e);
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // ignore
                }
            }
        }
    }
}
