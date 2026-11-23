import type { EpgRuntimeBackendMethod } from '@iptvnator/shared/interfaces';
import type { EpgRuntimeBackendResolver } from './epg-runtime-backend.token';

/**
 * The renderer's EPG capabilities. A capability is "its methods are present
 * on the EPG runtime backend". The resolver is called on every read and its
 * result is never kept: the desktop preload is read live, as before, and the
 * embedded TV backend is created before bootstrap.
 * `RuntimeCapabilitiesService` exposes these flags under the same names.
 */
export class EpgRuntimeCapabilities {
    constructor(private readonly resolveBackend: EpgRuntimeBackendResolver) {}

    /** The full M3U EPG: import, lookup, freshness, management, guide, search. */
    get supportsEpg(): boolean {
        return (
            this.supportsEpgImport &&
            this.supportsEpgProgramLookup &&
            this.supportsEpgSourceFreshness &&
            this.supportsEpgDataManagement &&
            this.supportsEpgGuide &&
            this.supportsEpgProgramSearch
        );
    }

    get supportsEpgImport(): boolean {
        return this.has('fetchEpg');
    }

    /** Native file picker for local XMLTV sources (Settings → EPG, playlist dialog). */
    get supportsEpgFilePicker(): boolean {
        return this.has('openEpgFileDialog');
    }

    get supportsEpgProgress(): boolean {
        return this.has('onEpgProgress');
    }

    get supportsEpgProgramLookup(): boolean {
        return this.has('getChannelPrograms');
    }

    get supportsEpgCurrentProgramBatch(): boolean {
        return this.has('getCurrentProgramsBatch');
    }

    get supportsEpgChannelMetadata(): boolean {
        return this.has('getEpgChannelMetadata');
    }

    get supportsEpgSourceFreshness(): boolean {
        return this.has('checkEpgFreshness');
    }

    get supportsEpgDataManagement(): boolean {
        return this.has(
            'forceFetchEpg',
            'clearEpgData',
            'clearEpgDataForSource'
        );
    }

    /** Both guide reads exist: programmes for a channel batch and coverage. */
    get supportsEpgGuide(): boolean {
        return this.has('getEpgProgramsForChannels', 'getEpgProgramCoverage');
    }

    get supportsEpgProgramSearch(): boolean {
        return this.has('searchEpgPrograms');
    }

    get supportsEpgMapping(): boolean {
        return this.has(
            'getEpgMapping',
            'setEpgMapping',
            'deleteEpgMapping',
            'searchEpgChannels'
        );
    }

    private has(...methods: EpgRuntimeBackendMethod[]): boolean {
        const backend = this.resolveBackend();
        return methods.every(
            (method) => typeof backend?.[method] === 'function'
        );
    }
}
