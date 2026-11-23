import { InjectionToken } from '@angular/core';
import type { EpgRuntimeBackend } from '@iptvnator/shared/interfaces';

/** Resolves the EPG backend on every call, as `window.electron` is read today. */
export type EpgRuntimeBackendResolver = () => EpgRuntimeBackend | undefined;

/**
 * The renderer's EPG backend. The default reads the Electron preload; the web
 * app provides a resolver that prefers the embedded XMLTV backend of the
 * Android TV shell when the page was started with `EPG_BACKEND: 'embedded'`.
 * Consumers keep the resolver and call it at use time, never its result.
 */
export const EPG_RUNTIME_BACKEND =
    new InjectionToken<EpgRuntimeBackendResolver>('EPG_RUNTIME_BACKEND', {
        providedIn: 'root',
        factory: () => () =>
            typeof window === 'undefined' ? undefined : window.electron,
    });
