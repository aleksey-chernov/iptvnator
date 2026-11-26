import { DragDropModule } from '@angular/cdk/drag-drop';
import { DatePipe, NgStyle } from '@angular/common';
import {
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    inject,
    input,
    output,
    signal,
} from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import {
    EpgProgrammeDialogService,
    getProgramTimeMs,
    TvChannelPaneFocus,
} from '@iptvnator/ui/epg';
import { EpgProgram } from '@iptvnator/shared/interfaces';
import { SettingsStore } from '@iptvnator/services';
import { applyChannelNameStrip } from '@iptvnator/shared/m3u-utils';
import { favoriteIcon } from '../../app-icons/app-icons';

@Component({
    selector: 'app-channel-list-item',
    styleUrls: ['./channel-list-item.component.scss'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './channel-list-item.component.html',
    host: { '(focusin)': 'onFocusIn()' },
    imports: [
        DatePipe,
        DragDropModule,
        MatIcon,
        MatIconButton,
        MatTooltip,
        NgStyle,
        TranslatePipe,
    ],
})
export class ChannelListItemComponent {
    private readonly programmeDialog = inject(EpgProgrammeDialogService);
    private readonly logoFailed = signal(false);
    private readonly settingsStore = inject(SettingsStore);
    readonly epgOffsetMinutes = this.settingsStore.resolvedEpgOffsetMinutes;

    readonly isDraggable = input(false);
    readonly logo = input<string | null | undefined>('');
    readonly name = input('');
    readonly disabled = input(false);
    readonly statusLabel = input('');
    readonly statusIcon = input('');
    readonly displayName = computed(() =>
        applyChannelNameStrip(
            this.name(),
            this.settingsStore.stripCountryPrefix?.()
        )
    );
    readonly showFavoriteButton = input(false);
    readonly showAuxActionButton = input(false);
    readonly showProgramInfoButton = input(true);
    /**
     * TV mode beside the schedule pane (`provideTvChannelPane()` on the
     * page): the pane follows this row's `paneRow` once it has the focus,
     * and the row drops its programme-details button, the pane showing the
     * programme instead.
     */
    private readonly tvPane = inject(TvChannelPaneFocus, { optional: true });
    /** The list's row object, for the TV schedule pane. */
    readonly paneRow = input<unknown>(null);
    readonly programInfoVisible = computed(
        () =>
            this.showProgramInfoButton() &&
            this.showEpg() &&
            !this.tvPane?.active()
    );
    /**
     * TV mode: the whole row takes the remote's focus ring (`data-tv-ring`)
     * and the ♥ is only a mark of a favourite, not a stop on the way to the
     * pane; holding OK on the row toggles the favourite (`tv-long-press`
     * from the TV shell's `tv.js`).
     */
    readonly tvRow = computed(() => !!this.tvPane?.active());
    readonly showDetailsContextMenu = input(false);
    readonly isFavorite = input(false);
    readonly favoriteToggleIcon = computed(() =>
        favoriteIcon(this.isFavorite())
    );
    readonly selected = input(false);
    readonly showEpg = input(true);
    readonly isRadio = input(false);
    /** Shows the provider catch-up (archive) badge next to the channel name */
    readonly catchupAvailable = input(false);
    /** Archive window in days for the badge tooltip; 0 hides the day count */
    readonly catchupDays = input(0);
    readonly catchupLabelKey = computed(() =>
        this.catchupDays() > 0
            ? 'CHANNELS.CATCHUP_AVAILABLE_DAYS'
            : 'CHANNELS.CATCHUP_AVAILABLE'
    );
    readonly epgProgram = input<EpgProgram | null | undefined>();
    /** Progress percentage pre-computed by parent for performance */
    readonly progressPercentage = input(0);
    readonly auxActionIcon = input('delete');
    readonly auxActionTooltip = input('');

    readonly clicked = output<void>();
    /** Pointer double click; consumers retain their existing preference gate. */
    readonly activated = output<void>();
    /** Explicit keyboard playback, independent of the pointer double-click preference. */
    readonly keyboardActivated = output<void>();
    readonly favoriteToggled = output<MouseEvent>();
    readonly auxActionClicked = output<MouseEvent>();
    readonly contextMenuRequested = output<MouseEvent>();

    constructor() {
        effect(() => {
            this.logo();
            this.logoFailed.set(false);
        });
    }

    /**
     * Opens the dialog with details about the current EPG program
     * @param program EPG program to show details for
     * @param event Mouse event to stop propagation
     */
    showProgramDescription(program: EpgProgram, event: MouseEvent): void {
        event.stopPropagation();
        this.programmeDialog.open(program);
    }

    /** Guarded click for the reserved (possibly still empty) info slot. */
    onProgramInfoClick(event: MouseEvent): void {
        const program = this.epgProgram();
        if (!program) {
            event.stopPropagation();
            return;
        }

        this.showProgramDescription(program, event);
    }

    /** Programme boundary in display time (raw time + the EPG display offset). */
    programDisplayMs(value: string, timestamp?: number | null): number {
        return getProgramTimeMs(value, timestamp, this.epgOffsetMinutes());
    }

    onFocusIn(): void {
        if (this.tvPane?.active()) this.tvPane.focused(this.paneRow());
    }

    /** OK held on the row in TV mode: the favourite toggle, as the ♥ does. */
    onLongPress(): void {
        if (!this.tvRow() || !this.showFavoriteButton() || this.disabled()) {
            return;
        }
        this.favoriteToggled.emit(new MouseEvent('click'));
    }

    onFavoriteClick(event: MouseEvent): void {
        event.stopPropagation();
        this.favoriteToggled.emit(event);
    }

    onAuxActionClick(event: MouseEvent): void {
        event.stopPropagation();
        this.auxActionClicked.emit(event);
    }

    onClick(event?: MouseEvent): void {
        if (this.disabled()) return;
        if ((event?.detail ?? 1) > 1) {
            return;
        }

        if (event?.detail === 0) {
            this.keyboardActivated.emit();
        } else {
            this.clicked.emit();
        }
    }

    onDoubleClick(): void {
        if (this.disabled()) return;
        this.activated.emit();
    }

    onContextMenu(event: MouseEvent): void {
        if (!this.showDetailsContextMenu()) {
            return;
        }

        event.preventDefault();
        event.stopPropagation();
        this.contextMenuRequested.emit(event);
    }

    showLogoFallback(): boolean {
        return !this.logo() || this.logoFailed();
    }

    onLogoError(event: Event): void {
        this.logoFailed.set(true);
        (event.target as HTMLImageElement | null)?.style.setProperty(
            'display',
            'none'
        );
    }
}
