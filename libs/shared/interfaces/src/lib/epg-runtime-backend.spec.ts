import { EPG_RUNTIME_BACKEND_METHODS } from './epg-runtime-backend';

describe('EPG_RUNTIME_BACKEND_METHODS', () => {
    it('lists each renderer EPG bridge method once', () => {
        expect(EPG_RUNTIME_BACKEND_METHODS).toHaveLength(21);
        expect(new Set(EPG_RUNTIME_BACKEND_METHODS).size).toBe(21);
    });

    it('includes the calls the renderer makes without a capability flag', () => {
        expect(EPG_RUNTIME_BACKEND_METHODS).toEqual(
            expect.arrayContaining([
                'reconcileEpgSources',
                'retainEpgSources',
                'setEpgEnabled',
                'getEpgMappingsBatch',
                'onEpgProgress',
            ])
        );
    });
});
