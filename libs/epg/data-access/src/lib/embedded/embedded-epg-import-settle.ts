import type {
    EmbeddedEpgImportResponse,
    EmbeddedEpgStatus,
} from '@iptvnator/shared/interfaces';
import { EMBEDDED_EPG_LOCAL_ERRORS } from './embedded-epg-messages';
import type { EmbeddedEpgStatusPoller } from './embedded-epg-status-poller';

/** How one accepted URL's import ended: `complete`, or why not. */
export type EmbeddedEpgImportOutcome =
    { readonly ok: true } | { readonly ok: false; readonly code?: string };

export interface EmbeddedEpgSettleOptions {
    /** Upper bound for the wait: the server's own 30 min wall clock plus a margin. */
    readonly timeoutMs: number;
    /** Failed status polls in a row after which the backend counts as lost. */
    readonly maxPollFailures: number;
}

interface Expected {
    readonly generation: number;
    readonly lastSuccessAt?: string;
}

const COMPLETE: EmbeddedEpgImportOutcome = { ok: true };
const CANCELLED: EmbeddedEpgImportOutcome = { ok: false };
const LOST: EmbeddedEpgImportOutcome = {
    ok: false,
    code: EMBEDDED_EPG_LOCAL_ERRORS.Unavailable,
};

/**
 * Waits until every URL the import accepted has settled, reading the
 * poller's statuses. A source settles when its accepted generation is no
 * longer queued or loading: `complete` when `lastSuccessAt` moved, else its
 * error code, else cancelled (also when it disappeared or a newer generation
 * replaced it without a success). Lost polls or the deadline end the wait
 * with `unavailable` for the URLs still open.
 */
export function settleEmbeddedEpgImport(
    poller: EmbeddedEpgStatusPoller,
    response: EmbeddedEpgImportResponse,
    options: EmbeddedEpgSettleOptions
): Promise<Map<string, EmbeddedEpgImportOutcome>> {
    const outcomes = new Map<string, EmbeddedEpgImportOutcome>();
    const pending = new Map<string, Expected>();
    for (const url of response.accepted) {
        const source = response.sources.find((entry) => entry.url === url);
        pending.set(url, {
            generation: source?.generation ?? 0,
            lastSuccessAt: source?.lastSuccessAt,
        });
    }

    return new Promise((resolve) => {
        let stop = () => undefined as void;
        const finish = (rest?: EmbeddedEpgImportOutcome) => {
            if (rest) for (const url of pending.keys()) outcomes.set(url, rest);
            pending.clear();
            stop();
            resolve(outcomes);
        };
        const evaluate = (status: EmbeddedEpgStatus | undefined) => {
            if (!status) {
                if (poller.consecutiveFailures >= options.maxPollFailures)
                    finish(LOST);
                return;
            }
            for (const [url, expected] of pending) {
                const outcome = outcomeOf(status, url, expected);
                if (outcome) {
                    outcomes.set(url, outcome);
                    pending.delete(url);
                }
            }
            if (pending.size === 0) finish();
        };

        evaluate(response);
        if (pending.size === 0) return;
        const unsubscribe = poller.onStatus(evaluate);
        const release = poller.hold();
        const deadline = setTimeout(() => finish(LOST), options.timeoutMs);
        stop = () => {
            unsubscribe();
            release();
            clearTimeout(deadline);
        };
    });
}

function outcomeOf(
    status: EmbeddedEpgStatus,
    url: string,
    expected: Expected
): EmbeddedEpgImportOutcome | undefined {
    const source = status.sources.find((entry) => entry.url === url);
    if (!source) return CANCELLED;
    const succeeded = source.lastSuccessAt !== expected.lastSuccessAt;
    if (source.generation > expected.generation) {
        return succeeded ? COMPLETE : CANCELLED;
    }
    if (source.state === 'queued' || source.state === 'loading') {
        return undefined;
    }
    if (source.state === 'error') {
        return { ok: false, code: source.errorCode };
    }
    return succeeded ? COMPLETE : CANCELLED;
}
