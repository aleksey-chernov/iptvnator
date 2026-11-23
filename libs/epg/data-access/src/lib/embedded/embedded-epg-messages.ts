import { EMBEDDED_EPG_ERROR_CODES } from '@iptvnator/shared/interfaces/embedded-epg';

/** Turns an i18n key into text: `TranslateService.instant` in the web app. */
export type EmbeddedEpgMessageFormatter = (key: string) => string;

/** Outcomes without a server error code. */
export const EMBEDDED_EPG_LOCAL_ERRORS = {
    /** The status endpoint stopped answering while an import was awaited. */
    Unavailable: 'unavailable',
    /** The import ended without a code, or the code is unknown. */
    Unknown: 'unknown',
} as const;

const KNOWN_CODES = new Set<string>(Object.values(EMBEDDED_EPG_ERROR_CODES));

/**
 * `EPG.IMPORT_ERROR.<CODE>` for an embedded error code (`epg_http_status` →
 * `HTTP_STATUS`) or a local outcome. Anything else maps to `UNKNOWN`, so a
 * code a newer server adds still shows readable text.
 */
export function embeddedEpgErrorKey(code: string | undefined): string {
    const name =
        code && KNOWN_CODES.has(code)
            ? code.slice('epg_'.length)
            : code === EMBEDDED_EPG_LOCAL_ERRORS.Unavailable
              ? code
              : EMBEDDED_EPG_LOCAL_ERRORS.Unknown;
    return `EPG.IMPORT_ERROR.${name.toUpperCase()}`;
}
