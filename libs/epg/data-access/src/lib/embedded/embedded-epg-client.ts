import {
    EMBEDDED_EPG_LIMITS,
    EMBEDDED_EPG_ROUTES,
} from '@iptvnator/shared/interfaces/embedded-epg';
import type {
    EmbeddedEpgClearResponse,
    EmbeddedEpgCurrentResponse,
    EmbeddedEpgImportResponse,
    EmbeddedEpgMetadataResponse,
    EmbeddedEpgSearchResponse,
    EmbeddedEpgSettings,
    EmbeddedEpgStatus,
    EmbeddedEpgWindowResponse,
    EpgProgram,
} from '@iptvnator/shared/interfaces';

/**
 * Per-request timeouts. Lookups match the renderer's own deadlines (3 s for
 * schedules and batches of now-playing/metadata, 5 s for guide windows), so
 * an abandoned request never keeps a server thread busy longer than the
 * renderer waits; control calls get 10 s and mutations 30 s round-trips.
 */
export const EMBEDDED_EPG_TIMEOUTS = {
    lookup: 3_000,
    guide: 5_000,
    control: 10_000,
    mutation: 30_000,
} as const;

export type EmbeddedEpgFetch = (
    input: string,
    init: RequestInit
) => Promise<Response>;

/** A failed round-trip. Carries only the status and the server's code, never a URL. */
export class EmbeddedEpgRequestError extends Error {
    constructor(
        readonly status: number,
        readonly code?: string
    ) {
        super(`Embedded EPG request failed (${status || 'no answer'})`);
        this.name = 'EmbeddedEpgRequestError';
    }
}

interface WindowQuery {
    readonly channelIds: readonly string[];
    readonly fromMs: number;
    readonly toMs: number;
    readonly sourceUrls?: readonly string[];
}

/**
 * HTTP client of the embedded XMLTV backend, always on the page's own origin
 * under `/api`: never the runtime backend URL, which a source-server
 * connection may point at another host. Key lists are split at the
 * contract's caps and the chunks of one call run in parallel.
 */
export class EmbeddedEpgClient {
    constructor(
        private readonly fetchFn: EmbeddedEpgFetch = (input, init) =>
            globalThis.fetch(input, init),
        private readonly apiBase = '/api'
    ) {}

    status(): Promise<EmbeddedEpgStatus> {
        return this.request('GET', EMBEDDED_EPG_ROUTES.status, undefined);
    }

    setEnabled(enabled: boolean): Promise<EmbeddedEpgSettings> {
        return this.request('PUT', EMBEDDED_EPG_ROUTES.settings, { enabled });
    }

    retain(urls: readonly string[]): Promise<EmbeddedEpgStatus> {
        return this.request('POST', EMBEDDED_EPG_ROUTES.retain, { urls });
    }

    /** Batches past the URL cap are queued one after another, in order. */
    async import(
        urls: readonly string[],
        force: boolean
    ): Promise<EmbeddedEpgImportResponse> {
        let merged: EmbeddedEpgImportResponse | undefined;
        for (const batch of chunk(urls, EMBEDDED_EPG_LIMITS.importUrls)) {
            const answer = await this.request<EmbeddedEpgImportResponse>(
                'POST',
                EMBEDDED_EPG_ROUTES.import,
                { urls: batch, ...(force ? { force: true } : {}) },
                EMBEDDED_EPG_TIMEOUTS.mutation
            );
            merged = merged
                ? {
                      ...answer,
                      accepted: [...merged.accepted, ...answer.accepted],
                      skipped: [...merged.skipped, ...answer.skipped],
                      rejected: [...merged.rejected, ...answer.rejected],
                  }
                : answer;
        }
        return merged ?? this.emptyImport();
    }

    clear(url?: string): Promise<EmbeddedEpgClearResponse> {
        return this.request(
            'POST',
            EMBEDDED_EPG_ROUTES.clear,
            url === undefined ? {} : { url },
            EMBEDDED_EPG_TIMEOUTS.mutation
        );
    }

    current(
        channelIds: readonly string[],
        sourceUrls?: readonly string[],
        nowMs?: number
    ): Promise<EmbeddedEpgCurrentResponse> {
        return this.keyed(channelIds, EMBEDDED_EPG_LIMITS.currentKeys, (ids) =>
            this.request<EmbeddedEpgCurrentResponse>(
                'POST',
                EMBEDDED_EPG_ROUTES.current,
                withOptional({ channelIds: ids }, { sourceUrls, nowMs }),
                EMBEDDED_EPG_TIMEOUTS.lookup
            )
        );
    }

    metadata(
        channelIds: readonly string[],
        sourceUrls?: readonly string[]
    ): Promise<EmbeddedEpgMetadataResponse> {
        return this.keyed(channelIds, EMBEDDED_EPG_LIMITS.metadataKeys, (ids) =>
            this.request<EmbeddedEpgMetadataResponse>(
                'POST',
                EMBEDDED_EPG_ROUTES.metadata,
                withOptional({ channelIds: ids }, { sourceUrls }),
                EMBEDDED_EPG_TIMEOUTS.lookup
            )
        );
    }

    channelPrograms(
        channelId: string,
        sourceUrls?: readonly string[],
        nowMs?: number
    ): Promise<EpgProgram[]> {
        return this.request(
            'POST',
            EMBEDDED_EPG_ROUTES.channelPrograms,
            withOptional({ channelId }, { sourceUrls, nowMs }),
            EMBEDDED_EPG_TIMEOUTS.lookup
        );
    }

    window(query: WindowQuery): Promise<EmbeddedEpgWindowResponse> {
        return this.keyed(
            query.channelIds,
            EMBEDDED_EPG_LIMITS.windowKeys,
            (ids) =>
                this.request<EmbeddedEpgWindowResponse>(
                    'POST',
                    EMBEDDED_EPG_ROUTES.window,
                    windowBody(query, ids),
                    EMBEDDED_EPG_TIMEOUTS.guide
                )
        );
    }

    /** Strict: one failed chunk rejects, so coverage is never reported empty by mistake. */
    async coverage(query: WindowQuery): Promise<string[]> {
        const answers = await Promise.all(
            chunk(query.channelIds, EMBEDDED_EPG_LIMITS.coverageKeys).map(
                (ids) =>
                    this.request<string[]>(
                        'POST',
                        EMBEDDED_EPG_ROUTES.coverage,
                        windowBody(query, ids),
                        EMBEDDED_EPG_TIMEOUTS.guide
                    )
            )
        );
        return ([] as string[]).concat(...answers);
    }

    search(term: string, limit: number): Promise<EmbeddedEpgSearchResponse> {
        return this.request('POST', EMBEDDED_EPG_ROUTES.search, {
            term,
            limit,
        });
    }

    /**
     * Keyed answers merged across chunks. A failed chunk only leaves its
     * keys out; the call rejects when every chunk failed.
     */
    private async keyed<T>(
        keys: readonly string[],
        size: number,
        read: (ids: readonly string[]) => Promise<Record<string, T>>
    ): Promise<Record<string, T>> {
        const settled = await Promise.all(
            chunk(keys, size).map((ids) =>
                read(ids).then(
                    (value) => ({ ok: true as const, value }),
                    (reason: unknown) => ({ ok: false as const, reason })
                )
            )
        );
        const merged: Record<string, T> = {};
        let answered = settled.length === 0;
        let failure: unknown;
        for (const result of settled) {
            if (result.ok) {
                answered = true;
                Object.assign(merged, result.value);
            } else {
                failure ??= result.reason;
            }
        }
        if (!answered) throw failure;
        return merged;
    }

    private async request<T>(
        method: 'GET' | 'PUT' | 'POST',
        route: string,
        body: unknown,
        timeoutMs: number = EMBEDDED_EPG_TIMEOUTS.control
    ): Promise<T> {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await this.fetchFn(`${this.apiBase}${route}`, {
                method,
                cache: 'no-store',
                headers:
                    body === undefined
                        ? { Accept: 'application/json' }
                        : {
                              Accept: 'application/json',
                              'Content-Type': 'application/json',
                          },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
                signal: controller.signal,
            });
            if (!response.ok) {
                throw new EmbeddedEpgRequestError(
                    response.status,
                    await readErrorCode(response)
                );
            }
            return (await response.json()) as T;
        } catch (error) {
            if (error instanceof EmbeddedEpgRequestError) throw error;
            throw new EmbeddedEpgRequestError(
                0,
                controller.signal.aborted ? 'timeout' : undefined
            );
        } finally {
            clearTimeout(timer);
        }
    }

    private emptyImport(): EmbeddedEpgImportResponse {
        return {
            revision: 0,
            enabled: true,
            sources: [],
            totals: { programmes: 0, databaseBytes: 0 },
            accepted: [],
            skipped: [],
            rejected: [],
        };
    }
}

function chunk<T>(items: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let index = 0; index < items.length; index += size) {
        chunks.push(items.slice(index, index + size));
    }
    return chunks;
}

function windowBody(query: WindowQuery, channelIds: readonly string[]) {
    return withOptional(
        { channelIds, fromMs: query.fromMs, toMs: query.toMs },
        { sourceUrls: query.sourceUrls }
    );
}

/** Leaves undefined options out of the JSON body. */
function withOptional<T extends object>(
    body: T,
    optional: Record<string, unknown>
): T {
    const result: Record<string, unknown> = { ...(body as object) };
    for (const key of Object.keys(optional)) {
        if (optional[key] !== undefined) result[key] = optional[key];
    }
    return result as T;
}

async function readErrorCode(response: Response): Promise<string | undefined> {
    try {
        const body = (await response.json()) as { code?: unknown } | null;
        return typeof body?.code === 'string' ? body.code : undefined;
    } catch {
        return undefined;
    }
}
