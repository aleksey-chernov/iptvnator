import {
    DestroyRef,
    inject,
    Injectable,
    signal,
    type Provider,
} from '@angular/core';
import { TvModeService } from '@iptvnator/services';

/** How long a row keeps the focus before the pane follows it. */
export const TV_CHANNEL_PANE_FOLLOW_MS = 200;

/**
 * TV mode's channel-row focus, for the schedule pane beside a channel list
 * (`app-epg-tv-pane`). A page that shows the pane provides it
 * ({@link provideTvChannelPane}); its channel rows report the row they stand
 * for when they get the focus, and drop their programme-details button while
 * TV mode is on. The pane follows a row once the focus has stayed on it for
 * {@link TV_CHANNEL_PANE_FOLLOW_MS}, so holding Down through a long list
 * reads one schedule, not one per row passed.
 */
@Injectable()
export class TvChannelPaneFocus {
    /** TV mode: the Android TV shell with its built-in player enabled. */
    readonly active = inject(TvModeService).active;
    private readonly row = signal<unknown>(null);
    /** The row the pane follows; null until a row had the focus. */
    readonly focusedRow = this.row.asReadonly();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor() {
        inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    }

    /** A row got the focus; `row` is the list's own row object. */
    focused(row: unknown): void {
        if (!this.active() || row === null || row === undefined) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(
            () => this.row.set(row),
            TV_CHANNEL_PANE_FOLLOW_MS
        );
    }
}

/** For the component that shows the pane beside its channel list. */
export function provideTvChannelPane(): Provider[] {
    return [TvChannelPaneFocus];
}
