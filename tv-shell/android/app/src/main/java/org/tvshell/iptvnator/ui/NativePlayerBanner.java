package org.tvshell.iptvnator.ui;

import android.app.Activity;
import android.content.Intent;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import org.tvshell.iptvnator.R;
import org.tvshell.iptvnator.backend.PlayerProgramme;

import java.text.DateFormat;
import java.util.Date;

/**
 * The channel banner of the built-in player: the channel name for a few seconds after it opens
 * (also after Up/Down switched channel), with what is on now (title, times, progress) and next
 * when the page sent them. Info shows it again. Times follow the device's time zone and its
 * 12/24-hour setting. Programme titles are provider data and are never logged.
 *
 * Live TV from a channel list opens on the bare picture: the banner sits at the bottom and makes
 * way when the user brings the controls up. Anything else opens with the controls up, so the
 * name stays at the top, where it was before the banner had programmes.
 */
final class NativePlayerBanner {
    private static final long SHOWN_MS = 3500;
    private static final String NOW_TITLE = "programmeNowTitle";
    private static final String NOW_START = "programmeNowStart";
    private static final String NOW_STOP = "programmeNowStop";
    private static final String NEXT_TITLE = "programmeNextTitle";
    private static final String NEXT_START = "programmeNextStart";

    private final Activity activity;
    private final View banner;
    private final Runnable hide = this::hide;
    private final String title;
    private final PlayerProgramme programme;
    private final boolean onPicture;

    NativePlayerBanner(Activity activity, Intent intent) {
        this.activity = activity;
        banner = activity.findViewById(R.id.native_banner);
        String name = intent.getStringExtra("title");
        title = name == null ? "" : name.trim();
        programme = PlayerProgramme.of(intent.getStringExtra(NOW_TITLE), intent.getLongExtra(NOW_START, 0),
            intent.getLongExtra(NOW_STOP, 0), intent.getStringExtra(NEXT_TITLE), intent.getLongExtra(NEXT_START, 0));
        onPicture = intent.getBooleanExtra("live", false) && intent.getBooleanExtra("channelSwitching", false);
        if (!onPicture && banner != null) {
            FrameLayout.LayoutParams place = (FrameLayout.LayoutParams) banner.getLayoutParams();
            place.gravity = Gravity.TOP | Gravity.START;
            place.topMargin = Math.round(27 * activity.getResources().getDisplayMetrics().density);
            place.bottomMargin = 0;
            banner.setLayoutParams(place);
        }
    }

    /** The playNative request's optional {@code programme}, as extras of the player intent. */
    static Intent putProgramme(Intent intent, Object raw) {
        PlayerProgramme programme = PlayerProgramme.fromPayload(raw);
        if (programme == null) return intent;
        if (programme.nowTitle != null) {
            intent.putExtra(NOW_TITLE, programme.nowTitle).putExtra(NOW_START, programme.nowStart)
                .putExtra(NOW_STOP, programme.nowStop);
        }
        if (programme.nextTitle != null) {
            intent.putExtra(NEXT_TITLE, programme.nextTitle).putExtra(NEXT_START, programme.nextStart);
        }
        return intent;
    }

    /** For {@link #SHOWN_MS}, as of now: a programme that has ended or started is left out. */
    void show() {
        if (banner == null || title.isEmpty()) return;
        long now = System.currentTimeMillis();
        DateFormat time = android.text.format.DateFormat.getTimeFormat(activity);
        ((TextView) banner.findViewById(R.id.native_title)).setText(title);
        boolean onNow = programme != null && programme.showsNow(now);
        boolean upNext = programme != null && programme.showsNext(now);
        show(R.id.native_banner_now, onNow);
        show(R.id.native_banner_now_title, onNow);
        show(R.id.native_banner_progress, onNow);
        show(R.id.native_banner_next, upNext);
        if (onNow) {
            ((TextView) banner.findViewById(R.id.native_banner_now_time)).setText(activity.getString(
                R.string.native_banner_time_range, format(time, programme.nowStart), format(time, programme.nowStop)));
            ((TextView) banner.findViewById(R.id.native_banner_now_title)).setText(programme.nowTitle);
            ((ProgressBar) banner.findViewById(R.id.native_banner_progress))
                .setProgress(programme.progressPerMille(now));
        }
        if (upNext) {
            ((TextView) banner.findViewById(R.id.native_banner_next_text))
                .setText(activity.getString(R.string.native_banner_next_text, format(time, programme.nextStart),
                    programme.nextTitle));
        }
        banner.setVisibility(View.VISIBLE);
        banner.removeCallbacks(hide);
        banner.postDelayed(hide, SHOWN_MS);
    }

    /** The controls came up: on the bare picture, they take the place of the banner. */
    void makeWayForControls() {
        if (onPicture) hide();
    }

    private void hide() {
        if (banner == null) return;
        banner.removeCallbacks(hide);
        banner.setVisibility(View.GONE);
    }

    private void show(int id, boolean visible) {
        banner.findViewById(id).setVisibility(visible ? View.VISIBLE : View.GONE);
    }

    private static String format(DateFormat time, long ms) {
        return time.format(new Date(ms));
    }
}
