import { createEmbeddedEpgBackend } from '@iptvnator/epg/data-access/embedded';
import { embeddedEpgHolder } from './embedded-epg-holder';

/**
 * Target of `main.ts`'s dynamic import when `EPG_BACKEND` is `embedded`. A
 * local file, not the library alias, is the dynamic-import target (module
 * boundaries forbid static and dynamic imports of one library). Creates the
 * backend once, so every progress listener stays on the same instance.
 */
export function loadEmbeddedEpgBackend(): void {
    embeddedEpgHolder.backend ??= createEmbeddedEpgBackend();
}
