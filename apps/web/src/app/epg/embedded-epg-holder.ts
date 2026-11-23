import type { EmbeddedEpgBackend } from '@iptvnator/epg/data-access/embedded';
import type { EpgRuntimeBackend } from '@iptvnator/shared/interfaces';

/**
 * The embedded XMLTV EPG backend, when `main.ts` created one before
 * bootstrap. A plain holder keeps the backend's code out of the initial
 * bundle (the type import is erased) while the capability checks stay
 * synchronous: services that snapshot EPG support at construction see it.
 */
export const embeddedEpgHolder: { backend?: EmbeddedEpgBackend } = {};

/** `EPG_RUNTIME_BACKEND` for the web app: the embedded backend, else the Electron preload. */
export function resolveEpgRuntimeBackend(): EpgRuntimeBackend | undefined {
    return (
        embeddedEpgHolder.backend ??
        (typeof window === 'undefined' ? undefined : window.electron)
    );
}
