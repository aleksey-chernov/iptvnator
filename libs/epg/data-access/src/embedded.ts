/**
 * `@iptvnator/epg/data-access/embedded`: the renderer EPG backend over the
 * Android TV shell's embedded XMLTV server. Framework-free and loaded only
 * when the page runs with `EPG_BACKEND: 'embedded'`, so none of it is on the
 * initial path of the desktop or browser builds. Not re-exported from the
 * library barrel.
 */
export {
    createEmbeddedEpgBackend,
    EmbeddedEpgBackend,
    type EmbeddedEpgBackendMethod,
    type EmbeddedEpgBackendOptions,
} from './lib/embedded/embedded-epg-backend';
export {
    EmbeddedEpgClient,
    EmbeddedEpgRequestError,
    EMBEDDED_EPG_TIMEOUTS,
    type EmbeddedEpgFetch,
} from './lib/embedded/embedded-epg-client';
export {
    embeddedEpgErrorKey,
    type EmbeddedEpgMessageFormatter,
} from './lib/embedded/embedded-epg-messages';
