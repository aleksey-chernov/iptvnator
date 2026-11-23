import { TestBed } from '@angular/core/testing';
import { EPG_RUNTIME_BACKEND } from './epg-runtime-backend.token';

describe('EPG_RUNTIME_BACKEND', () => {
    const testWindow = window as unknown as { electron?: unknown };
    const originalElectron = testWindow.electron;

    afterEach(() => {
        testWindow.electron = originalElectron;
        TestBed.resetTestingModule();
    });

    it('resolves window.electron on every call by default', () => {
        const resolve = TestBed.inject(EPG_RUNTIME_BACKEND);

        testWindow.electron = undefined;
        expect(resolve()).toBeUndefined();

        const bridge = { fetchEpg: jest.fn() };
        testWindow.electron = bridge;
        expect(resolve()).toBe(bridge);
    });

    it('lets a provider replace the default resolver', () => {
        const backend = { fetchEpg: jest.fn() };
        TestBed.configureTestingModule({
            providers: [
                { provide: EPG_RUNTIME_BACKEND, useValue: () => backend },
            ],
        });
        testWindow.electron = { fetchEpg: jest.fn() };

        expect(TestBed.inject(EPG_RUNTIME_BACKEND)()).toBe(backend);
    });
});
