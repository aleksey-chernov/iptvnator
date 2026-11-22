import type { EpgChannelMetadata } from './epg-channel-metadata.model';
import type { EpgProgram } from './epg-program.model';
import type {
    ElectronBridgeEpgProgressStats,
    ElectronBridgeEpgSearchProgram,
} from './electron-api.interface';

/**
 * HTTP contract of the embedded XMLTV EPG backend: the Android TV shell's Java
 * server (and the Node reference server used by its Chromium tests) under
 * `/api`. It mirrors the Electron EPG bridge methods one to one and follows
 * upstream's server-EPG contract C where the two agree; differences are noted
 * on the routes. Keyed reads are POST with JSON bodies, so source URLs never
 * travel in query strings. Every answer is JSON with `Cache-Control: no-store`.
 * Semantics: `.plans/2026-11-22-tv-shell-epg.md`, "Embedded EPG HTTP contract".
 */
export const EMBEDDED_EPG_ROUTES = {
    /** GET → EmbeddedEpgStatus */
    status: '/v1/epg/status',
    /** PUT EmbeddedEpgSettingsUpdate → EmbeddedEpgSettings */
    settings: '/v1/epg/settings',
    /** POST EmbeddedEpgRetainRequest → EmbeddedEpgStatus (TV only: the renderer's owned set) */
    retain: '/v1/epg/retain',
    /** POST EmbeddedEpgImportRequest → 202 EmbeddedEpgImportResponse */
    import: '/v1/epg/import',
    /** POST EmbeddedEpgClearRequest → { success: true } */
    clear: '/v1/epg/clear',
    /** POST EmbeddedEpgKeysRequest → Record<key, EpgProgram | null> */
    current: '/v1/epg/current',
    /** POST EmbeddedEpgKeysRequest → Record<key, EpgChannelMetadata | null> */
    metadata: '/v1/epg/metadata',
    /** POST EmbeddedEpgChannelProgramsRequest → EpgProgram[] */
    channelPrograms: '/v1/epg/channel-programs',
    /** POST EmbeddedEpgWindowRequest → Record<key, EpgProgram[]> */
    window: '/v1/epg/window',
    /** POST EmbeddedEpgWindowRequest → string[] (5xx on a storage error, never []) */
    coverage: '/v1/epg/coverage',
    /** POST EmbeddedEpgSearchRequest → ElectronBridgeEpgSearchProgram[] */
    search: '/v1/epg/search',
} as const;

export const EMBEDDED_EPG_LIMITS = {
    importUrls: 20,
    sources: 20,
    retainUrls: 100,
    currentKeys: 500,
    metadataKeys: 500,
    windowKeys: 100,
    coverageKeys: 2000,
    channelPrograms: 500,
    channelProgramsPast: 250,
    searchLimit: 50,
    bodyBytes: 256 * 1024,
    freshHours: 12,
    /** Bound parameters per SQL statement: Android's SQLite allows 999. */
    sqlParams: 900,
} as const;

export const EMBEDDED_EPG_ERROR_CODES = {
    HttpStatus: 'epg_http_status',
    Network: 'epg_network',
    Timeout: 'epg_timeout',
    TooLarge: 'epg_too_large',
    ParseFailed: 'epg_parse_failed',
    Empty: 'epg_empty',
    TooManySources: 'epg_too_many_sources',
    InvalidUrl: 'epg_invalid_url',
    Storage: 'epg_storage',
} as const;

export type EmbeddedEpgErrorCode =
    (typeof EMBEDDED_EPG_ERROR_CODES)[keyof typeof EMBEDDED_EPG_ERROR_CODES];

export type EmbeddedEpgSourceState = 'idle' | 'queued' | 'loading' | 'error';

export interface EmbeddedEpgSourceStatus {
    /** Exactly as requested, trimmed. */
    readonly url: string;
    readonly state: EmbeddedEpgSourceState;
    /** Generation of the latest accepted import; global counter, never decreases (also across clears). */
    readonly generation: number;
    /** 1-based, while queued. */
    readonly queuePosition?: number;
    /** While loading. */
    readonly stats?: ElectronBridgeEpgProgressStats;
    /** ISO UTC. */
    readonly lastAttemptAt?: string;
    /** ISO UTC. */
    readonly lastSuccessAt?: string;
    /** From the last success. */
    readonly channels?: number;
    /** Stored programmes of the last success. */
    readonly programmes?: number;
    readonly errorCode?: EmbeddedEpgErrorCode;
    /** Host only, never a path or query. */
    readonly errorHost?: string;
}

export interface EmbeddedEpgStatus {
    /** Moves after every publish, clear and retain that dropped a source. */
    readonly revision: number;
    readonly enabled: boolean;
    readonly sources: readonly EmbeddedEpgSourceStatus[];
    readonly totals: {
        readonly programmes: number;
        readonly databaseBytes: number;
    };
}

export interface EmbeddedEpgSettings {
    readonly enabled: boolean;
}

export interface EmbeddedEpgSettingsUpdate {
    readonly enabled?: boolean;
}

export interface EmbeddedEpgRetainRequest {
    /** Every source the renderer owns (global + playlist URLs); others are dropped. */
    readonly urls: readonly string[];
}

export interface EmbeddedEpgImportRequest {
    readonly urls: readonly string[];
    readonly force?: boolean;
}

export interface EmbeddedEpgImportResponse extends EmbeddedEpgStatus {
    /** Queued, or already queued or running (coalesced). */
    readonly accepted: readonly string[];
    /** Fresh (no force) or EPG disabled. */
    readonly skipped: readonly string[];
    /** Not http(s), carries userinfo, or over the URL cap. */
    readonly rejected: readonly string[];
}

export interface EmbeddedEpgClearRequest {
    /** Omitted: clear everything. */
    readonly url?: string;
}

export interface EmbeddedEpgKeysRequest {
    readonly channelIds: readonly string[];
    readonly sourceUrls?: readonly string[];
    /** Provider-clock now; current only. */
    readonly nowMs?: number;
}

export interface EmbeddedEpgChannelProgramsRequest {
    readonly channelId: string;
    readonly sourceUrls?: readonly string[];
    readonly nowMs?: number;
}

export interface EmbeddedEpgWindowRequest {
    readonly channelIds: readonly string[];
    readonly fromMs: number;
    readonly toMs: number;
    readonly sourceUrls?: readonly string[];
}

export interface EmbeddedEpgSearchRequest {
    readonly term: string;
    readonly limit?: number;
}

export interface EmbeddedEpgClearResponse {
    readonly success: true;
}

export type EmbeddedEpgCurrentResponse = Record<string, EpgProgram | null>;
export type EmbeddedEpgMetadataResponse = Record<
    string,
    EpgChannelMetadata | null
>;
export type EmbeddedEpgWindowResponse = Record<string, EpgProgram[]>;
export type EmbeddedEpgSearchResponse = ElectronBridgeEpgSearchProgram[];

/** Error envelope of every non-2xx answer; the message never contains URLs or values. */
export interface EmbeddedEpgErrorBody {
    readonly message: string;
    readonly status: number;
    readonly code?: string;
}
