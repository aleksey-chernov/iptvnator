import {
    EPG_RUNTIME_BACKEND_METHODS,
    EpgRuntimeBackend,
    EpgRuntimeBackendMethod,
} from '@iptvnator/shared/interfaces';
import { EpgRuntimeCapabilities } from './epg-runtime-capabilities';

/** Every narrow EPG flag; `supportsEpg` is their composition. */
type EpgFlag = Exclude<
    Extract<keyof EpgRuntimeCapabilities, `supportsEpg${string}`>,
    'supportsEpg'
>;

/**
 * The methods each flag required when `RuntimeCapabilitiesService` checked
 * it on `window.electron`. `satisfies` forces an entry for every flag, so a
 * new flag cannot skip this table.
 */
const EPG_FLAG_METHODS = {
    supportsEpgImport: ['fetchEpg'],
    supportsEpgFilePicker: ['openEpgFileDialog'],
    supportsEpgProgress: ['onEpgProgress'],
    supportsEpgProgramLookup: ['getChannelPrograms'],
    supportsEpgCurrentProgramBatch: ['getCurrentProgramsBatch'],
    supportsEpgChannelMetadata: ['getEpgChannelMetadata'],
    supportsEpgSourceFreshness: ['checkEpgFreshness'],
    supportsEpgDataManagement: [
        'forceFetchEpg',
        'clearEpgData',
        'clearEpgDataForSource',
    ],
    supportsEpgGuide: ['getEpgProgramsForChannels', 'getEpgProgramCoverage'],
    supportsEpgProgramSearch: ['searchEpgPrograms'],
    supportsEpgMapping: [
        'getEpgMapping',
        'setEpgMapping',
        'deleteEpgMapping',
        'searchEpgChannels',
    ],
} as const satisfies Record<EpgFlag, readonly EpgRuntimeBackendMethod[]>;

const EPG_FLAG_CASES = Object.entries(EPG_FLAG_METHODS) as [
    EpgFlag,
    readonly EpgRuntimeBackendMethod[],
][];

/** What `supportsEpg` needs: import, lookup, freshness, management, guide, search. */
const FULL_EPG_METHODS: readonly EpgRuntimeBackendMethod[] = [
    'fetchEpg',
    'getChannelPrograms',
    'checkEpgFreshness',
    'forceFetchEpg',
    'clearEpgData',
    'clearEpgDataForSource',
    'getEpgProgramsForChannels',
    'getEpgProgramCoverage',
    'searchEpgPrograms',
];

describe('EpgRuntimeCapabilities', () => {
    it('names every backend method in a flag except the flagless calls', () => {
        const flagged = new Set<string>(Object.values(EPG_FLAG_METHODS).flat());

        expect(
            EPG_RUNTIME_BACKEND_METHODS.filter((method) => !flagged.has(method))
        ).toEqual([
            'reconcileEpgSources',
            'retainEpgSources',
            'setEpgEnabled',
            'getEpgMappingsBatch',
        ]);
    });

    it.each(EPG_FLAG_CASES)(
        '%s is true exactly when the backend has %j',
        (flag, methods) => {
            let backend: EpgRuntimeBackend | undefined = backendWith(methods);
            const capabilities = new EpgRuntimeCapabilities(() => backend);

            expect(capabilities[flag]).toBe(true);

            for (const missing of methods) {
                backend = backendWith(
                    methods.filter((method) => method !== missing)
                );
                expect(capabilities[flag]).toBe(false);
            }

            backend = undefined;
            expect(capabilities[flag]).toBe(false);
        }
    );

    it('composes supportsEpg from import, lookup, freshness, management, guide and search', () => {
        let backend: EpgRuntimeBackend | undefined =
            backendWith(FULL_EPG_METHODS);
        const capabilities = new EpgRuntimeCapabilities(() => backend);

        // No file picker, progress push, batch, metadata or mapping needed.
        expect(capabilities.supportsEpg).toBe(true);

        for (const missing of FULL_EPG_METHODS) {
            backend = backendWith(
                FULL_EPG_METHODS.filter((method) => method !== missing)
            );
            expect(capabilities.supportsEpg).toBe(false);
        }
    });

    it('asks the resolver on every read and never at construction', () => {
        let backend: EpgRuntimeBackend | undefined = undefined;
        const resolve = jest.fn(() => backend);
        const capabilities = new EpgRuntimeCapabilities(resolve);

        expect(resolve).not.toHaveBeenCalled();
        expect(capabilities.supportsEpgImport).toBe(false);

        backend = backendWith(['fetchEpg']);
        expect(capabilities.supportsEpgImport).toBe(true);
        expect(resolve).toHaveBeenCalledTimes(2);
    });

    it('sees methods a class instance inherits from its prototype', () => {
        class Backend {
            fetchEpg() {
                return Promise.resolve({ success: true });
            }
        }
        const capabilities = new EpgRuntimeCapabilities(
            () => new Backend() as unknown as EpgRuntimeBackend
        );

        expect(capabilities.supportsEpgImport).toBe(true);
    });
});

function backendWith(
    methods: readonly EpgRuntimeBackendMethod[]
): Record<string, jest.Mock> {
    return Object.fromEntries(methods.map((method) => [method, jest.fn()]));
}
