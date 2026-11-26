import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { TvModeService } from '@iptvnator/services';
import {
    EpgProgrammeDialogService,
    provideTvChannelPane,
    TV_CHANNEL_PANE_FOLLOW_MS,
    TvChannelPaneFocus,
} from '@iptvnator/ui/epg';
import { ChannelListItemComponent } from './channel-list-item.component';

const programme = {
    start: '2026-11-02T19:00:00Z',
    stop: '2026-11-02T20:00:00Z',
    channel: '1',
    title: 'Synthetic bulletin',
    desc: null,
    category: null,
};

/** TV mode beside the schedule pane: the row reports its focus, without the (i). */
describe('ChannelListItemComponent beside the TV schedule pane', () => {
    const tvMode = signal(true);
    let fixture: ComponentFixture<ChannelListItemComponent>;

    async function setup(withPane: boolean): Promise<void> {
        await TestBed.configureTestingModule({
            imports: [
                ChannelListItemComponent,
                NoopAnimationsModule,
                TranslateModule.forRoot(),
            ],
            providers: [
                { provide: EpgProgrammeDialogService, useValue: {} },
                { provide: TvModeService, useValue: { active: tvMode } },
                ...(withPane ? provideTvChannelPane() : []),
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(ChannelListItemComponent);
        fixture.componentRef.setInput('name', 'Synthetic News');
        fixture.componentRef.setInput('showFavoriteButton', true);
        fixture.componentRef.setInput('epgProgram', programme);
        fixture.componentRef.setInput('paneRow', { id: 'synthetic-news' });
        fixture.detectChanges();
    }

    const infoButton = () =>
        (fixture.nativeElement as HTMLElement).querySelector(
            '.program-info-button'
        );

    beforeEach(() => {
        tvMode.set(true);
        jest.useFakeTimers();
    });

    afterEach(() => jest.useRealTimers());

    const el = () => fixture.nativeElement as HTMLElement;

    it('drops its buttons: the row is one stop, the ♥ a mark of a favourite', async () => {
        await setup(true);

        expect(infoButton()).toBeNull();
        expect(el().querySelector('.favorite-button')).toBeNull();
        expect(el().querySelector('.favorite-mark')).toBeNull();
        fixture.componentRef.setInput('isFavorite', true);
        fixture.detectChanges();
        expect(el().querySelector('.favorite-mark')?.tagName).toBe('MAT-ICON');
        // The TV shell rings the whole row and gives its button the long press.
        expect(
            el().querySelector('.channel-list-item')?.hasAttribute('data-tv-ring')
        ).toBe(true);
        expect(
            el()
                .querySelector('button.channel-content')
                ?.hasAttribute('data-tv-long-press')
        ).toBe(true);
    });

    it('toggles the favourite when OK is held on the row', async () => {
        await setup(true);
        const toggled = jest.fn();
        const clicked = jest.fn();
        fixture.componentInstance.favoriteToggled.subscribe(toggled);
        fixture.componentInstance.keyboardActivated.subscribe(clicked);
        fixture.componentInstance.clicked.subscribe(clicked);

        el()
            .querySelector('button.channel-content')
            ?.dispatchEvent(new CustomEvent('tv-long-press', { bubbles: true }));

        expect(toggled).toHaveBeenCalledTimes(1);
        expect(clicked).not.toHaveBeenCalled();
    });

    it('reports its row to the pane when it gets the focus', async () => {
        await setup(true);
        const focus = TestBed.inject(TvChannelPaneFocus);

        (
            (fixture.nativeElement as HTMLElement).querySelector(
                'button.channel-content'
            ) as HTMLButtonElement
        ).dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
        jest.advanceTimersByTime(TV_CHANNEL_PANE_FOLLOW_MS);

        expect(focus.focusedRow()).toEqual({ id: 'synthetic-news' });
    });

    it('keeps the button outside TV mode', async () => {
        tvMode.set(false);
        await setup(true);

        expect(infoButton()).not.toBeNull();
        expect(el().querySelector('.favorite-button')).not.toBeNull();
        expect(
            el().querySelector('.channel-list-item')?.hasAttribute('data-tv-ring')
        ).toBe(false);
    });

    it('keeps the button on a page without the pane', async () => {
        await setup(false);

        expect(infoButton()).not.toBeNull();
    });
});
