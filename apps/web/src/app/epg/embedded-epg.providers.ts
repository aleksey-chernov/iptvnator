import {
    EnvironmentInjector,
    inject,
    provideAppInitializer,
    runInInjectionContext,
} from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { createLogger } from '@iptvnator/portal/shared/util/logger';
import { embeddedEpgHolder } from './embedded-epg-holder';

const logger = createLogger('EmbeddedEpg');

/**
 * Embedded-runtime-only startup (the Android TV shell): import errors get
 * translated text, stored playlists get their header EPG URLs once, and the
 * guide refreshes while the page lives. A no-op unless `main.ts` created the
 * embedded backend; the rest loads on demand, off the startup path.
 */
export function provideEmbeddedEpg() {
    return provideAppInitializer(() => {
        const backend = embeddedEpgHolder.backend;
        if (!backend) return;

        const translate = inject(TranslateService);
        backend.setMessageFormatter((key) => translate.instant(key));

        const injector = inject(EnvironmentInjector);
        void import('./embedded-epg-startup')
            .then(({ startEmbeddedEpg }) =>
                runInInjectionContext(injector, startEmbeddedEpg)
            )
            .catch((error: unknown) =>
                logger.warn('Embedded EPG startup could not load', error)
            );
    });
}
