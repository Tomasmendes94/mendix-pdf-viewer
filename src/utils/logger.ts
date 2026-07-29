const seen = new Set<string>();

/** Log a warning at most once for a given key, to avoid console spam. */
export function warnOnce(key: string, ...args: unknown[]): void {
    if (seen.has(key)) {
        return;
    }
    seen.add(key);
    // eslint-disable-next-line no-console
    console.warn("[PDFViewer]", ...args);
}

/** Log a warning unconditionally. */
export function warn(...args: unknown[]): void {
    // eslint-disable-next-line no-console
    console.warn("[PDFViewer]", ...args);
}
