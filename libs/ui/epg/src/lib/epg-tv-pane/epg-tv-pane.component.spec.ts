import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { EpgProgram } from '@iptvnator/shared/interfaces';
import { TranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { EpgTvPaneComponent } from './epg-tv-pane.component';
import type { TvChannelPaneView } from './tv-channel-pane';

function programmeAt(
    startOffsetMin: number,
    durationMin: number,
    title: string,
    desc: string | null = null
): EpgProgram {
    const start = new Date(Date.now() + startOffsetMin * 60_000);
    const stop = new Date(start.getTime() + durationMin * 60_000);
    return {
        start: start.toISOString(),
        stop: stop.toISOString(),
        channel: 'synthetic',
        title,
        desc,
        category: null,
    };
}

function view(
    programs: EpgProgram[],
    patch: Partial<TvChannelPaneView> = {}
): TvChannelPaneView {
    return {
        key: 'synthetic-news',
        name: 'Synthetic News',
        logo: '',
        programs,
        loading: false,
        ...patch,
    };
}

describe('EpgTvPaneComponent', () => {
    let fixture: ComponentFixture<EpgTvPaneComponent>;
    let element: HTMLElement;

    beforeEach(() => {
        // Mid-day, so the programmes around now stay on today.
        jest.useFakeTimers({ now: new Date(2026, 5, 21, 12, 10) });
        TestBed.configureTestingModule({
            imports: [EpgTvPaneComponent],
            providers: [
                {
                    provide: TranslateService,
                    useValue: {
                        currentLang: 'en',
                        defaultLang: 'en',
                        onLangChange: new BehaviorSubject(null),
                        onTranslationChange: new BehaviorSubject(null),
                        onDefaultLangChange: new BehaviorSubject(null),
                        get: (key: string) => of(key),
                    },
                },
            ],
        });
        fixture = TestBed.createComponent(EpgTvPaneComponent);
        element = fixture.nativeElement;
    });

    afterEach(() => jest.useRealTimers());

    function render(value: TvChannelPaneView | null): void {
        fixture.componentRef.setInput('view', value);
        fixture.detectChanges();
    }

    const items = () => [
        ...element.querySelectorAll<HTMLButtonElement>('.tv-pane__item'),
    ];
    const text = (el: Element | null | undefined) =>
        el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

    it('shows what is on now with its description, then the rest of the day', () => {
        render(
            view([
                programmeAt(-70, 60, 'Synthetic Earlier'),
                programmeAt(-10, 30, 'Synthetic Newsroom', 'Synthetic story'),
                programmeAt(20, 30, 'Synthetic Weather', 'Synthetic map'),
                programmeAt(50, 30, 'Synthetic Late'),
            ])
        );

        const [now, ...rest] = items();
        expect(now.getAttribute('aria-current')).toBe('time');
        expect(text(now)).toContain('Synthetic Newsroom');
        expect(text(now)).toContain('Synthetic story');
        expect(text(now)).toContain('20 EPG.TIMELINE.MINUTES_LEFT');
        expect(
            rest.map((item) => text(item.querySelector('.tv-pane__title')))
        ).toEqual(['Synthetic Weather', 'Synthetic Late']);
        // One class for the card and the list: tv.js sees one stacked list.
        expect(new Set(items().map((item) => item.classList[0]))).toEqual(
            new Set(['tv-pane__item'])
        );
        expect(element.querySelector('[data-tv-back-returns]')).not.toBeNull();
    });

    it('reaches past midnight late in the evening instead of an empty list', () => {
        // 23:58: the rest of the calendar day is two minutes long.
        jest.setSystemTime(new Date(2026, 5, 21, 23, 58));
        fixture = TestBed.createComponent(EpgTvPaneComponent);
        element = fixture.nativeElement;
        render(
            view([
                programmeAt(-28, 60, 'Synthetic Late News'),
                programmeAt(32, 60, 'Synthetic Night Film'),
                programmeAt(92, 240, 'Synthetic Night Loop'),
                programmeAt(11 * 60, 60, 'Synthetic Morning'),
                programmeAt(13 * 60, 60, 'Synthetic Lunch'),
            ])
        );

        const [now, ...rest] = items();
        expect(text(now)).toContain('Synthetic Late News');
        expect(
            rest.map((item) => text(item.querySelector('.tv-pane__title')))
        ).toEqual([
            'Synthetic Night Film',
            'Synthetic Night Loop',
            'Synthetic Morning',
        ]);
    });

    it('plays the channel on OK on any programme, with no details actions', () => {
        render(
            view([
                programmeAt(-10, 30, 'Synthetic Newsroom'),
                programmeAt(20, 30, 'Synthetic Weather'),
            ])
        );
        const play = jest.fn();
        fixture.componentInstance.play.subscribe(play);

        items().forEach((item) => item.click());

        expect(play).toHaveBeenCalledTimes(2);
        expect(element.querySelector('[aria-label*="DETAILS"]')).toBeNull();
    });

    it('lists the whole of another day from its day switch', () => {
        render(
            view([
                programmeAt(-10, 30, 'Synthetic Newsroom'),
                programmeAt(24 * 60 - 20, 30, 'Synthetic Tomorrow'),
                programmeAt(24 * 60 + 20, 30, 'Synthetic Tomorrow Late'),
            ])
        );
        const [, next] =
            element.querySelectorAll<HTMLButtonElement>('.tv-pane__day-nav');
        expect(text(element.querySelector('.tv-pane__day-label b'))).toBe(
            'EPG.TIMELINE.TODAY'
        );

        next.click();
        fixture.detectChanges();

        expect(fixture.componentInstance.isToday()).toBe(false);
        expect(
            items()
                .slice(1)
                .map((item) => text(item.querySelector('.tv-pane__title')))
        ).toEqual(['Synthetic Tomorrow', 'Synthetic Tomorrow Late']);
        // The card stays on what is on now.
        expect(text(items()[0])).toContain('Synthetic Newsroom');
    });

    it('steps forward only, up to three days ahead, keeping the focus on the switch', () => {
        render(view([programmeAt(-10, 30, 'Synthetic Newsroom')]));
        const [prev, next] =
            element.querySelectorAll<HTMLButtonElement>('.tv-pane__day-nav');
        // Today: no way back to past days.
        expect(prev.disabled).toBe(true);
        expect(next.disabled).toBe(false);

        next.focus();
        next.click();
        fixture.detectChanges();
        expect(prev.disabled).toBe(false);
        next.click();
        fixture.detectChanges();
        next.click();
        fixture.detectChanges();
        TestBed.tick();

        // Three days ahead is the last one: › is off, the focus moved to ‹.
        expect(next.disabled).toBe(true);
        expect(document.activeElement).toBe(prev);
        next.click();
        fixture.detectChanges();
        expect(prev.disabled).toBe(false);
    });

    it('opens a newly shown channel on today', () => {
        render(view([programmeAt(-10, 30, 'Synthetic Newsroom')]));
        fixture.componentInstance.stepDay('next');
        expect(fixture.componentInstance.isToday()).toBe(false);

        render(
            view([programmeAt(-10, 30, 'Synthetic Match')], { key: 'sport' })
        );

        expect(fixture.componentInstance.isToday()).toBe(true);
    });

    it('says so for a channel without a guide, and while it loads', () => {
        render(view([], { loading: true }));
        expect(text(element.querySelector('.tv-pane__note'))).toBe(
            'EPG.LOADING'
        );

        render(view([]));
        expect(items()).toEqual([]);
        expect(element.querySelector('.tv-pane__day')).toBeNull();
        expect(text(element.querySelector('.tv-pane__empty'))).toContain(
            'EPG.NO_PROGRAM_INFO'
        );
        expect(text(element.querySelector('.tv-pane__channel'))).toBe(
            'Synthetic News'
        );
    });
});
