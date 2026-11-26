import { effect, type Signal } from '@angular/core';
import type { ResolvedLiveCollectionDetail } from '@iptvnator/portal/shared/data-access';
import {
    matchesOpenLiveCollectionItem,
    type OpenLiveCollectionItemState,
    type UnifiedCollectionItem,
} from '@iptvnator/portal/shared/util';

/**
 * Opens the collection row a navigation asked for (`autoOpenItem`) once the
 * items include it, and reports it handled once that row is on screen. Must
 * run in an injection context (the live tab's constructor).
 */
export function setupUnifiedLiveAutoOpen(options: {
    target: Signal<OpenLiveCollectionItemState | null>;
    items: Signal<UnifiedCollectionItem[]>;
    activeUid: Signal<string | null>;
    activeItem: Signal<UnifiedCollectionItem | null>;
    activeDetail: Signal<ResolvedLiveCollectionDetail | null>;
    activate: (item: UnifiedCollectionItem) => void;
    handled: () => void;
}): void {
    effect(() => {
        const target = options.target();
        const items = options.items();
        if (!target || items.length === 0) {
            return;
        }

        const matchedItem = items.find((item) =>
            matchesOpenLiveCollectionItem(item, target)
        );
        if (!matchedItem) {
            return;
        }

        // Handled only once the row is on screen: while it is merely the
        // pending highlight, `activeDetail` still belongs to the retained
        // stream, and `activate` folds this intent into the request in
        // flight instead of restarting it.
        if (
            options.activeUid() === matchedItem.uid &&
            options.activeItem()?.uid === matchedItem.uid &&
            options.activeDetail()
        ) {
            options.handled();
            return;
        }

        options.activate(matchedItem);
    });
}
