/**
 * The Mendix client injects a global `mx` object that is NOT part of the
 * `mendix` npm typings. Per the spec we declare a MINIMAL local interface for
 * the single function we use — `mx.data.getDocumentUrl` — instead of reaching
 * for `any`. This is the one and only place an untyped Mendix global is
 * described.
 *
 * `getDocumentUrl(guid, changedDate)` is a documented Mendix Client API that
 * returns a same-origin URL for a FileDocument. Because it is not in the
 * typings and its presence can vary, callers feature-detect it at runtime (see
 * `getDocumentUrl` below) and fall back to constructing the /file endpoint URL.
 */
interface MxDataApi {
    getDocumentUrl?: (guid: string, changedDate: number) => string;
}

interface MxGlobal {
    data?: MxDataApi;
}

declare global {
    // eslint-disable-next-line no-var
    var mx: MxGlobal | undefined;
}

/**
 * Resolve a download URL for a FileDocument object.
 *
 * Prefers the documented `mx.data.getDocumentUrl(guid, changedDate)` API; if it
 * is unavailable in this Mendix version, falls back to the documented /file
 * endpoint shape `/file?guid=<guid>&changedDate=<ts>`.
 */
export function getDocumentUrl(guid: string, changedDateEpochMillis: number): string {
    const api = window.mx?.data;
    if (api && typeof api.getDocumentUrl === "function") {
        return api.getDocumentUrl(guid, changedDateEpochMillis);
    }
    const params = new URLSearchParams({
        guid,
        changedDate: String(changedDateEpochMillis)
    });
    return `/file?${params.toString()}`;
}

export {};
