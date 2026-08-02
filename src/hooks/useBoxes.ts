import { useMemo } from "react";
import { ObjectItem, ValueStatus } from "mendix";
import { PDFViewerContainerProps } from "../../typings/PDFViewerProps";
import { normalizeId, toNumber } from "../utils/ids";
import { warnOnce } from "../utils/logger";

// Reference the generated attribute types so we never import Big directly.
type NumberAttr = PDFViewerContainerProps["boxX0Attribute"];
type StringAttr = PDFViewerContainerProps["boxLabelAttribute"];
type IdAttr = NonNullable<PDFViewerContainerProps["boxIdAttribute"]>;
/** The native id value type (Big | string | undefined) as delivered by Mendix. */
export type NativeId = ReturnType<IdAttr["get"]>["value"];

export interface Box {
    /** Unique per box: the Mendix ObjectItem GUID. */
    key: string;
    /** The raw Mendix object, so actions can run in its context later. */
    item: ObjectItem;
    primaryId: string;
    secondaryId: string | undefined;
    /** Raw, typed id values (Big/string) — used for type-preserving write-back. */
    primaryIdNative: NativeId;
    secondaryIdNative: NativeId;
    page: number;
    /** Geometry as CSS percentages (0–100), already origin/scale-normalised and clamped. */
    leftPct: number;
    topPct: number;
    widthPct: number;
    heightPct: number;
    label: string | undefined;
    color: string | undefined;
    /** 1-based position of this box's group within `groupOrder` (the navigator counter). */
    groupNumber: number;
    /** How many boxes share this box's primary id. */
    groupSize: number;
    /** 1-based position of this box within its group, in document order. */
    regionIndex: number;
}

export interface BoxIndex {
    status: "loading" | "unavailable" | "available";
    /** All valid boxes in document order (page, then y0, then x0). */
    boxes: Box[];
    /** primaryId -> its boxes, each group in document order. */
    groups: Map<string, Box[]>;
    /** primaryIds in first-appearance document order (navigator steps through these). */
    groupOrder: string[];
    /** page number -> boxes on that page. */
    boxesByPage: Map<number, Box[]>;
}

const EMPTY_INDEX: BoxIndex = {
    status: "available",
    boxes: [],
    groups: new Map(),
    groupOrder: [],
    boxesByPage: new Map()
};

function readNumber(attr: NumberAttr, item: ObjectItem): number {
    if (!attr) {
        return NaN;
    }
    return toNumber(attr.get(item).value);
}

function readString(attr: StringAttr, item: ObjectItem): string | undefined {
    if (!attr) {
        return undefined;
    }
    const value = attr.get(item).value;
    return value && value.length > 0 ? value : undefined;
}

function clamp(value: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, value));
}

/**
 * Builds the box index from the `boxes` datasource. Memoised on the datasource
 * (and coordinate settings) so it only recomputes when the data changes.
 */
export function useBoxes(props: PDFViewerContainerProps): BoxIndex {
    const {
        boxes,
        boxIdAttribute,
        boxSecondaryIdAttribute,
        boxPageAttribute,
        boxX0Attribute,
        boxY0Attribute,
        boxWidthAttribute,
        boxHeightAttribute,
        boxLabelAttribute,
        boxColorAttribute,
        coordinateOrigin,
        coordinateScale
    } = props;

    return useMemo<BoxIndex>(() => {
        if (!boxes) {
            // TEMP DEBUG (remove before shipping): no Boxes data source selected.
            // eslint-disable-next-line no-console
            console.info("[PDFViewer] boxes: no data source configured.");
            return EMPTY_INDEX;
        }
        if (boxes.status === ValueStatus.Loading) {
            // TEMP DEBUG (remove before shipping): data source still loading.
            // eslint-disable-next-line no-console
            console.info("[PDFViewer] boxes: data source loading…");
            return { ...EMPTY_INDEX, status: "loading" };
        }
        if (boxes.status !== ValueStatus.Available || !boxes.items) {
            // TEMP DEBUG (remove before shipping): data source unavailable.
            // eslint-disable-next-line no-console
            console.info("[PDFViewer] boxes: data source unavailable (status:", boxes.status, ").");
            return { ...EMPTY_INDEX, status: "unavailable" };
        }

        // TEMP DEBUG (remove before shipping): confirm the item count + attribute mapping.
        // A missing attribute here (false) means it isn't mapped in Studio Pro.
        // eslint-disable-next-line no-console
        console.info("[PDFViewer] boxes: data source available.", {
            items: boxes.items.length,
            attrsMapped: {
                primaryId: !!boxIdAttribute,
                secondaryId: !!boxSecondaryIdAttribute,
                page: !!boxPageAttribute,
                x0: !!boxX0Attribute,
                y0: !!boxY0Attribute,
                width: !!boxWidthAttribute,
                height: !!boxHeightAttribute
            },
            coordinateOrigin,
            coordinateScale
        });

        const toPercent = (value: number): number => (coordinateScale === "fraction0to1" ? value * 100 : value);

        const parsed: Box[] = [];

        for (const item of boxes.items) {
            const primaryRaw = boxIdAttribute?.get(item).value;
            const primaryId = normalizeId(primaryRaw);
            if (primaryId === undefined) {
                warnOnce(`box-noid-${item.id}`, `Skipping box ${item.id}: missing/empty primary id.`);
                continue;
            }
            const secondaryRaw = boxSecondaryIdAttribute?.get(item).value;

            const page = readNumber(boxPageAttribute, item);
            if (!Number.isFinite(page) || !Number.isInteger(page) || page < 1) {
                warnOnce(`box-page-${item.id}`, `Skipping box ${item.id}: invalid page "${page}".`);
                continue;
            }

            const x0 = readNumber(boxX0Attribute, item);
            const y0 = readNumber(boxY0Attribute, item);
            const width = readNumber(boxWidthAttribute, item);
            const height = readNumber(boxHeightAttribute, item);
            if ([x0, y0, width, height].some(v => !Number.isFinite(v))) {
                warnOnce(`box-nan-${item.id}`, `Skipping box ${item.id}: non-numeric geometry.`);
                continue;
            }

            const widthPctRaw = toPercent(width);
            const heightPctRaw = toPercent(height);
            if (widthPctRaw <= 0 || heightPctRaw <= 0) {
                warnOnce(`box-size-${item.id}`, `Skipping box ${item.id}: non-positive width/height.`);
                continue;
            }

            const leftPctRaw = toPercent(x0);
            // y0 is the box's top edge. In bottom-left origin it is measured from
            // the bottom, so distance-from-top = 100 - y0.
            const topPctRaw = coordinateOrigin === "bottomLeft" ? 100 - toPercent(y0) : toPercent(y0);

            // Clamp so a slightly out-of-bounds box still renders inside the page
            // rather than overflowing; skip if nothing is left after clamping.
            const leftPct = clamp(leftPctRaw, 0, 100);
            const topPct = clamp(topPctRaw, 0, 100);
            const widthPct = clamp(widthPctRaw, 0, 100 - leftPct);
            const heightPct = clamp(heightPctRaw, 0, 100 - topPct);
            if (widthPct <= 0 || heightPct <= 0) {
                warnOnce(`box-clamped-${item.id}`, `Skipping box ${item.id}: geometry falls outside the page.`);
                continue;
            }

            parsed.push({
                key: item.id,
                item,
                primaryId,
                secondaryId: normalizeId(secondaryRaw),
                primaryIdNative: primaryRaw,
                secondaryIdNative: secondaryRaw,
                page,
                leftPct,
                topPct,
                widthPct,
                heightPct,
                label: readString(boxLabelAttribute, item),
                color: readString(boxColorAttribute, item),
                // Filled in once grouping is known, below.
                groupNumber: 0,
                groupSize: 0,
                regionIndex: 0
            });
        }

        // Document order: page ascending, then y0 (top) ascending, then x0 ascending.
        parsed.sort((a, b) => a.page - b.page || a.topPct - b.topPct || a.leftPct - b.leftPct);

        const groups = new Map<string, Box[]>();
        const groupOrder: string[] = [];
        const boxesByPage = new Map<number, Box[]>();
        for (const box of parsed) {
            let group = groups.get(box.primaryId);
            if (!group) {
                group = [];
                groups.set(box.primaryId, group);
                groupOrder.push(box.primaryId);
            }
            group.push(box);
            box.regionIndex = group.length; // 1-based, document order.

            let pageBoxes = boxesByPage.get(box.page);
            if (!pageBoxes) {
                pageBoxes = [];
                boxesByPage.set(box.page, pageBoxes);
            }
            pageBoxes.push(box);
        }

        // Now that every group is complete, stamp its counter position and size.
        groupOrder.forEach((primaryId, i) => {
            const group = groups.get(primaryId)!;
            for (const box of group) {
                box.groupNumber = i + 1;
                box.groupSize = group.length;
            }
        });

        // TEMP DEBUG (remove before shipping): how many boxes survived parsing and
        // where they landed. parsed < items means some were skipped — look above
        // for the matching "[PDFViewer] Skipping box …" warnings for the reason.
        // eslint-disable-next-line no-console
        console.info(
            `[PDFViewer] boxes: parsed ${parsed.length} of ${boxes.items.length}; ` +
                `${groupOrder.length} group(s); pages with boxes:`,
            [...boxesByPage.keys()].sort((a, b) => a - b),
            parsed.length > 0
                ? {
                      firstBox: {
                          primaryId: parsed[0].primaryId,
                          secondaryId: parsed[0].secondaryId,
                          page: parsed[0].page,
                          leftPct: parsed[0].leftPct,
                          topPct: parsed[0].topPct,
                          widthPct: parsed[0].widthPct,
                          heightPct: parsed[0].heightPct
                      }
                  }
                : "(no boxes survived parsing)"
        );

        return { status: "available", boxes: parsed, groups, groupOrder, boxesByPage };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        boxes,
        boxIdAttribute,
        boxSecondaryIdAttribute,
        boxPageAttribute,
        boxX0Attribute,
        boxY0Attribute,
        boxWidthAttribute,
        boxHeightAttribute,
        boxLabelAttribute,
        boxColorAttribute,
        coordinateOrigin,
        coordinateScale
    ]);
}
