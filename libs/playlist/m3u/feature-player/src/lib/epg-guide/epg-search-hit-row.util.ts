import type { EpgGuideChannel } from '@iptvnator/ui/epg';

/** What a search hit offers for linking: the XMLTV id and display name. */
export interface EpgSearchHitIdentity {
    readonly channel: string;
    readonly channelName: string | null;
}

/**
 * Links programme-search hits to guide rows with the backend's matching
 * ladder against each row's `epgKey` (tvg-id → tvg-name → name): the exact
 * XMLTV id, the case-folded id, the exact XMLTV display name, then the
 * case-folded display name. A playlist without tvg-ids is keyed by channel
 * names, which only the display-name steps can reach. Duplicate rows share
 * an EPG key; the first one wins, like `activeChannelId`.
 */
export function createSearchHitRowResolver(
    channels: readonly EpgGuideChannel[]
): (hit: EpgSearchHitIdentity) => EpgGuideChannel | undefined {
    const exact = new Map<string, EpgGuideChannel>();
    const folded = new Map<string, EpgGuideChannel>();
    for (const channel of channels) {
        const key = channel.epgKey;
        if (key === null) continue;
        if (!exact.has(key)) exact.set(key, channel);
        const foldedKey = fold(key);
        if (!folded.has(foldedKey)) folded.set(foldedKey, channel);
    }

    return ({ channel, channelName }) => {
        const name = channelName?.trim() || null;
        return (
            exact.get(channel) ??
            folded.get(fold(channel)) ??
            (name === null
                ? undefined
                : (exact.get(name) ?? folded.get(fold(name))))
        );
    };
}

function fold(value: string): string {
    return value.toLowerCase();
}
