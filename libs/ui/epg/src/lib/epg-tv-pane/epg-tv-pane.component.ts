import { DatePipe } from '@angular/common';
import {
    afterNextRender,
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    ElementRef,
    inject,
    Injector,
    input,
    linkedSignal,
    output,
    signal,
    viewChild,
} from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { normalizeDateLocale } from '@iptvnator/pipes';
import { injectTranslationTick } from '@iptvnator/services';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
    EpgDateNavigationDirection,
    getTodayEpgDateKey,
    parseEpgDateKey,
    shiftEpgDateKey,
} from '../epg-date';
import { runEpgViewClock } from '../epg-today';
import {
    buildEpgTvPaneSchedule,
    epgTvPaneMinutesLeft,
} from './epg-tv-pane.utils';
import type { TvChannelPaneView } from './tv-channel-pane';

/** How many days after today the pane's day switch reaches. */
export const TV_PANE_DAYS_AHEAD = 3;

/**
 * TV mode's schedule pane beside a channel list (Android TV shell with the
 * built-in player): the focused channel, what is on now with its full
 * description, and the day's schedule as a list the remote moves through
 * one programme at a time. OK on any programme plays the channel; there are
 * no details dialogs and no catch-up. Its programmes share one class, so the
 * TV shell's `tv.js` treats them as a stacked list beside the channel rows
 * and Right lands on the one on now (`aria-current`). `data-tv-back-returns`
 * asks `tv.js` to send Back from inside to where the focus came from.
 */
@Component({
    selector: 'app-epg-tv-pane',
    templateUrl: './epg-tv-pane.component.html',
    styleUrl: './epg-tv-pane.component.scss',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [DatePipe, MatIcon, TranslatePipe],
})
export class EpgTvPaneComponent {
    readonly view = input<TvChannelPaneView | null>(null);
    readonly offsetMinutes = input(0);
    /** OK on a programme: play the pane's channel. */
    readonly play = output<void>();

    private readonly translate = inject(TranslateService);
    private readonly injector = inject(Injector);
    private readonly languageTick = injectTranslationTick();
    private readonly schedule = viewChild<ElementRef<HTMLElement>>('schedule');

    readonly nowMs = signal(Date.now());
    /** Each channel opens on today. */
    readonly dayKey = linkedSignal({
        source: () => this.view()?.key,
        computation: () => getTodayEpgDateKey(),
    });
    private readonly todayKey = runEpgViewClock(this.nowMs, 30_000, {
        viewDayKey: () => this.dayKey(),
        commit: (dayKey) => this.dayKey.set(dayKey),
    });
    /** The logo failed to load; a new channel tries its own. */
    readonly logoFailed = linkedSignal({
        source: () => this.view()?.logo,
        computation: () => false,
    });

    readonly currentLocale = computed(() => {
        this.languageTick();
        return normalizeDateLocale(
            this.translate.currentLang || this.translate.defaultLang
        );
    });
    readonly day = computed(() => parseEpgDateKey(this.dayKey()));
    readonly isToday = computed(() => this.dayKey() === this.todayKey());
    /** Forward only: today, then up to TV_PANE_DAYS_AHEAD days ahead. */
    readonly canGoBack = computed(() => this.dayKey() > this.todayKey());
    readonly canGoForward = computed(() => {
        let last = this.todayKey();
        for (let i = 0; i < TV_PANE_DAYS_AHEAD; i++) {
            last = shiftEpgDateKey(last, 'next');
        }
        return this.dayKey() < last;
    });
    readonly hasPrograms = computed(
        () => (this.view()?.programs.length ?? 0) > 0
    );
    readonly paneSchedule = computed(() =>
        buildEpgTvPaneSchedule(
            this.view()?.programs ?? [],
            this.dayKey(),
            this.todayKey(),
            this.nowMs(),
            this.offsetMinutes()
        )
    );
    readonly minutesLeft = computed(() =>
        epgTvPaneMinutesLeft(this.paneSchedule().now, this.nowMs())
    );

    constructor() {
        // Another channel or day starts at the top of its list.
        effect(() => {
            const shown = `${this.view()?.key}|${this.dayKey()}`;
            const list = this.schedule()?.nativeElement;
            if (list && shown) list.scrollTop = 0;
        });
    }

    /**
     * Shows the day before or after. When that reaches the end of the range
     * the pressed button is disabled, so the focus moves to `other` rather
     * than dropping out of the pane.
     */
    stepDay(direction: EpgDateNavigationDirection, other?: HTMLElement): void {
        this.dayKey.set(shiftEpgDateKey(this.dayKey(), direction));
        const atEnd =
            direction === 'next' ? !this.canGoForward() : !this.canGoBack();
        if (atEnd && other) {
            afterNextRender(() => other.focus(), { injector: this.injector });
        }
    }
}
