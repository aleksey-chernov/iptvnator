import type {
    EmbeddedEpgSourceStatus,
    EmbeddedEpgStatus,
} from '@iptvnator/shared/interfaces';
import type { EmbeddedEpgFetch } from '../embedded-epg-client';

export interface RecordedRequest {
    readonly method: string;
    readonly path: string;
    readonly body: unknown;
    readonly signal?: AbortSignal | null;
}

export type FakeAnswer =
    | { readonly status?: number; readonly body: unknown }
    | Promise<{ readonly status?: number; readonly body: unknown }>;

/**
 * A fetch double for the embedded EPG routes. `answer` decides per request;
 * every request is recorded with its parsed JSON body.
 */
export function createFakeFetch(
    answer: (request: RecordedRequest) => FakeAnswer
): { fetch: EmbeddedEpgFetch; requests: RecordedRequest[] } {
    const requests: RecordedRequest[] = [];
    const fetch: EmbeddedEpgFetch = async (input, init) => {
        const request: RecordedRequest = {
            method: init.method ?? 'GET',
            path: input,
            body:
                typeof init.body === 'string'
                    ? JSON.parse(init.body)
                    : undefined,
            signal: init.signal,
        };
        requests.push(request);
        const { status = 200, body } = await answer(request);
        return {
            ok: status >= 200 && status < 300,
            status,
            json: async () => body,
        } as Response;
    };
    return { fetch, requests };
}

export function statusOf(
    sources: EmbeddedEpgSourceStatus[],
    revision = 1,
    enabled = true
): EmbeddedEpgStatus {
    return {
        revision,
        enabled,
        sources,
        totals: { programmes: 0, databaseBytes: 0 },
    };
}

export function source(
    url: string,
    patch: Partial<EmbeddedEpgSourceStatus> = {}
): EmbeddedEpgSourceStatus {
    return { url, state: 'idle', generation: 1, ...patch };
}
