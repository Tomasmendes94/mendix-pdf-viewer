/**
 * Mendix delivers Integer, Long and Decimal attributes as `Big` objects
 * (big.js) and String attributes as strings, so `1` from one attribute and
 * `Big(1)` from another will NOT compare equal with `===`. Every id comparison
 * in this widget MUST route through `normalizeId` so the primary/secondary id
 * matching in the navigator and external-control contract is reliable.
 *
 * Trims whitespace; does NOT lowercase (the secondary id may be case-significant).
 */
export function normalizeId(value: unknown): string | undefined {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : undefined;
    }
    if (typeof value === "number") {
        return Number.isFinite(value) ? String(value) : undefined;
    }
    // Big (big.js) and other objects with a canonical string form.
    if (typeof value === "object") {
        const asString = (value as { toString?: () => string }).toString?.();
        if (typeof asString === "string") {
            const trimmed = asString.trim();
            // Guard against the default "[object Object]".
            if (trimmed.length > 0 && trimmed !== "[object Object]") {
                return trimmed;
            }
        }
    }
    return undefined;
}

/**
 * Convert a Mendix numeric attribute value (a `Big`, or already a number) to a
 * plain number. Returns NaN for values that cannot be converted, so callers can
 * treat them as invalid geometry.
 */
export function toNumber(value: unknown): number {
    if (typeof value === "number") {
        return value;
    }
    if (value === undefined || value === null) {
        return NaN;
    }
    const big = value as { toNumber?: () => number; toString: () => string };
    if (typeof big.toNumber === "function") {
        return big.toNumber();
    }
    return Number(big.toString());
}
