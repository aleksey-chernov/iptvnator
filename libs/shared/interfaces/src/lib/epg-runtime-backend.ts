import type { ElectronBridgeApi } from './electron-api.interface';

/**
 * Bridge methods the renderer's EPG layer calls. A capability is "the method
 * is present on the selected backend": the Electron preload by default, the
 * embedded XMLTV backend in the Android TV shell.
 */
export const EPG_RUNTIME_BACKEND_METHODS = [
    'fetchEpg',
    'forceFetchEpg',
    'openEpgFileDialog',
    'clearEpgData',
    'clearEpgDataForSource',
    'reconcileEpgSources',
    'retainEpgSources',
    'setEpgEnabled',
    'getChannelPrograms',
    'getCurrentProgramsBatch',
    'getEpgChannelMetadata',
    'checkEpgFreshness',
    'getEpgProgramsForChannels',
    'getEpgProgramCoverage',
    'searchEpgPrograms',
    'onEpgProgress',
    'getEpgMapping',
    'getEpgMappingsBatch',
    'setEpgMapping',
    'deleteEpgMapping',
    'searchEpgChannels',
] as const;

export type EpgRuntimeBackendMethod =
    (typeof EPG_RUNTIME_BACKEND_METHODS)[number];

export type EpgRuntimeBackend = Partial<
    Pick<ElectronBridgeApi, EpgRuntimeBackendMethod>
>;
