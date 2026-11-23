import { ApplicationInitStatus } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import type { EmbeddedEpgBackend } from '@iptvnator/epg/data-access/embedded';
import { EPG_RUNTIME_BACKEND } from '@iptvnator/services';
import {
    embeddedEpgHolder,
    resolveEpgRuntimeBackend,
} from './embedded-epg-holder';
import { provideEmbeddedEpg } from './embedded-epg.providers';

describe('embedded EPG wiring', () => {
    const original = window.electron;

    afterEach(() => {
        embeddedEpgHolder.backend = undefined;
        window.electron = original;
        TestBed.resetTestingModule();
    });

    it('resolves the embedded backend before the Electron preload, on every call', () => {
        const preload = { fetchEpg: jest.fn() };
        window.electron = preload as unknown as typeof window.electron;
        expect(resolveEpgRuntimeBackend()).toBe(preload);

        const backend = { fetchEpg: jest.fn() };
        embeddedEpgHolder.backend = backend as unknown as EmbeddedEpgBackend;
        expect(resolveEpgRuntimeBackend()).toBe(backend);
    });

    it('translates import errors once the embedded backend exists', async () => {
        const setMessageFormatter = jest.fn();
        embeddedEpgHolder.backend = {
            setMessageFormatter,
        } as unknown as EmbeddedEpgBackend;
        TestBed.configureTestingModule({
            providers: [
                provideEmbeddedEpg(),
                {
                    provide: TranslateService,
                    useValue: { instant: (key: string) => `text:${key}` },
                },
                {
                    provide: EPG_RUNTIME_BACKEND,
                    useValue: resolveEpgRuntimeBackend,
                },
            ],
        });
        await TestBed.inject(ApplicationInitStatus).donePromise;

        const format = setMessageFormatter.mock.calls[0][0];
        expect(format('EPG.IMPORT_ERROR.NETWORK')).toBe(
            'text:EPG.IMPORT_ERROR.NETWORK'
        );
    });

    it('does nothing without the embedded backend', async () => {
        const instant = jest.fn();
        TestBed.configureTestingModule({
            providers: [
                provideEmbeddedEpg(),
                { provide: TranslateService, useValue: { instant } },
            ],
        });

        await expect(
            TestBed.inject(ApplicationInitStatus).donePromise
        ).resolves.toBeUndefined();
        expect(instant).not.toHaveBeenCalled();
    });
});
