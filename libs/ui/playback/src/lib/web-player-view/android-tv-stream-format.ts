/** Stream shapes the Android TV shell's built-in (Media3) player is told about. */

export function isSmoothStreamingPath(pathname: string): boolean {
    return /\.ism[l]?(?:\/|$)/i.test(pathname);
}

export function isHlsManifest(pathname: string, extension: string): boolean {
    // IIS Media Services and Azure Media Services can serve HLS from this path.
    return (
        extension === 'm3u8' ||
        extension === 'm3u' ||
        /\.isml?\/manifest\((?:[^,()]+,)*format=m3u8-aapl(?:-v3)?(?:,[^,()]+)*\)$/i.test(
            pathname
        )
    );
}
