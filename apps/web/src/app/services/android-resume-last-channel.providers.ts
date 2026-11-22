import {
    DOCUMENT,
    EnvironmentInjector,
    inject,
    provideAppInitializer,
    runInInjectionContext,
} from '@angular/core';

const resumeEvent = 'iptvnator:android-resume-last-channel';

export function provideAndroidResumeLastChannel() {
    return provideAppInitializer(() => {
        const window = inject(DOCUMENT).defaultView as
            | (Window & { TvShell?: { postMessage(message: string): void } })
            | null;
        if (!window || typeof window.TvShell?.postMessage !== 'function')
            return;

        // Listen before the shell reports that the page is ready; load the
        // code only when the shell asks, so startup does not wait for it.
        const injector = inject(EnvironmentInjector);
        window.addEventListener(
            resumeEvent,
            () => {
                void import('./android-resume-last-channel')
                    .then((module) =>
                        runInInjectionContext(injector, () =>
                            module.createLastChannelResume()
                        )()
                    )
                    .catch(() => undefined);
            },
            { once: true }
        );
    });
}
