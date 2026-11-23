package org.tvshell.iptvnator.backend.epg;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

import org.tvshell.iptvnator.backend.Cancellable;

/**
 * Rows of one generation, buffered in memory and written in short transactions: no network
 * read or parser callback ever runs inside a transaction, so readers and other writes never
 * wait behind a stalled download. A batch is flushed at {@link #MAX_ROWS} rows or once it is
 * {@link #MAX_AGE_MS} old.
 */
final class GuideBatch implements XmltvHandler.Sink {

    static final int MAX_ROWS = 2000;
    static final long MAX_AGE_MS = 250;
    /** Stored for a programme without a title, as desktop does. */
    static final String UNKNOWN_TITLE = "Unknown";

    /** Told after every flush (progress stats). */
    interface Listener {
        void flushed();
    }

    private final SqlDb db;
    private final long gen;
    private final Cancellable cancel;
    private final Listener listener;
    private final List<String[]> channels = new ArrayList<String[]>();
    private final List<XmltvHandler.Programme> programmes = new ArrayList<XmltvHandler.Programme>();
    private SqlDb.Stmt insertChannel;
    private SqlDb.Stmt insertProgramme;
    private long firstAtNanos;
    int channelsWritten;
    int programmesWritten;

    GuideBatch(SqlDb db, long gen, Cancellable cancel, Listener listener) {
        this.db = db;
        this.gen = gen;
        this.cancel = cancel;
        this.listener = listener;
    }

    @Override
    public void channel(String id, String displayName, String iconUrl) {
        channels.add(new String[] { id, displayName, iconUrl });
        added();
    }

    @Override
    public void programme(XmltvHandler.Programme programme) {
        programmes.add(programme);
        added();
    }

    private void added() {
        if (cancel.isCancelled()) throw new IllegalStateException("cancelled");
        int rows = channels.size() + programmes.size();
        if (rows == 1) firstAtNanos = System.nanoTime();
        if (rows >= MAX_ROWS || System.nanoTime() - firstAtNanos >= MAX_AGE_MS * 1_000_000L) flush();
    }

    void flush() {
        if (channels.isEmpty() && programmes.isEmpty()) return;
        if (insertChannel == null) {
            insertChannel = db.prepare("INSERT INTO epg_channels(gen, id, id_lower, display_name, name_lower, icon_url)"
                + " VALUES (?, ?, ?, ?, ?, ?)");
            insertProgramme = db.prepare("INSERT INTO epg_programmes(gen, channel_id, start_ms, stop_ms, title, description,"
                + " category, icon_url, rating, episode_num) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        }
        db.transaction(new Runnable() {
            @Override
            public void run() {
                for (String[] c : channels) {
                    insertChannel.bind(1, Long.valueOf(gen));
                    insertChannel.bind(2, c[0]);
                    insertChannel.bind(3, c[0].toLowerCase(Locale.ROOT));
                    insertChannel.bind(4, c[1]);
                    insertChannel.bind(5, c[1].toLowerCase(Locale.ROOT));
                    insertChannel.bind(6, c[2]);
                    insertChannel.execute();
                }
                for (XmltvHandler.Programme p : programmes) {
                    insertProgramme.bind(1, Long.valueOf(gen));
                    insertProgramme.bind(2, p.channel);
                    insertProgramme.bind(3, Long.valueOf(p.start));
                    insertProgramme.bind(4, Long.valueOf(p.stop));
                    insertProgramme.bind(5, p.title == null ? UNKNOWN_TITLE : p.title);
                    insertProgramme.bind(6, p.desc);
                    insertProgramme.bind(7, p.category);
                    insertProgramme.bind(8, p.iconUrl);
                    insertProgramme.bind(9, p.rating);
                    insertProgramme.bind(10, p.episodeNum);
                    insertProgramme.execute();
                }
            }
        });
        channelsWritten += channels.size();
        programmesWritten += programmes.size();
        channels.clear();
        programmes.clear();
        listener.flushed();
    }

    void close() {
        if (insertChannel != null) insertChannel.close();
        if (insertProgramme != null) insertProgramme.close();
        insertChannel = null;
        insertProgramme = null;
    }
}
