import { CSSProperties, ReactElement, createElement } from "react";
import { Box } from "../hooks/useBoxes";

interface Geom {
    left: number;
    top: number;
    width: number;
    height: number;
}

/**
 * Map a box's top-left-origin percentage geometry into the page's rotated frame.
 * Box coordinates are authored against the unrotated page, so when the page is
 * rotated clockwise we rotate the box's bounding rectangle to match. Derivation:
 * a clockwise 90° turn maps a normalised point (x, y) to (1 - y, x).
 */
function rotateGeom(box: Box, rotate: number): Geom {
    const { leftPct: l, topPct: t, widthPct: w, heightPct: h } = box;
    switch (rotate) {
        case 90:
            return { left: 100 - (t + h), top: l, width: h, height: w };
        case 180:
            return { left: 100 - (l + w), top: 100 - (t + h), width: w, height: h };
        case 270:
            return { left: t, top: 100 - (l + w), width: h, height: w };
        default:
            return { left: l, top: t, width: w, height: h };
    }
}

export interface BoxOverlayProps {
    boxes: Box[];
    /** Idle fill/border colour when a box has no per-box colour. */
    defaultColor: string;
    /** Idle fill opacity (0–1). */
    opacity: number;
    /** Colour for every box in the active (navigated) group. */
    activeColor: string;
    /** Total flash duration in ms (also honours prefers-reduced-motion via CSS). */
    animationDurationMs: number;
    /** Page rotation in degrees clockwise (0/90/180/270); boxes rotate with the page. */
    rotate: number;
    /** Primary id of the active group, or undefined. */
    activeGroupId: string | undefined;
    /** ObjectItem key of the focus target (first group member), or undefined. */
    focusKey: string | undefined;
    /** Navigation token; changing it re-triggers the flash on active boxes. */
    token: number;
    interactive: boolean;
    onBoxClick?: (box: Box) => void;
}

/**
 * Absolutely-positioned overlay drawn inside a page container. Boxes use
 * percentage geometry, so they stay correct across zoom and resize with no
 * recalculation. Pointer events are off unless the widget is interactive.
 *
 * Two visual states: idle, and active. Every box sharing the navigated primary
 * id gets the identical active treatment; the group reads as one unit. One of
 * them (the first in document order) is additionally scrolled to and focused for
 * keyboard/screen-reader users, but is styled the same as the rest.
 */
export function BoxOverlay({
    boxes,
    defaultColor,
    opacity,
    activeColor,
    animationDurationMs,
    rotate,
    activeGroupId,
    focusKey,
    token,
    interactive,
    onBoxClick
}: BoxOverlayProps): ReactElement {
    const overlayStyle: CSSProperties = {
        pointerEvents: interactive ? "auto" : "none",
        // Exposed to CSS so active styling and animation stay in the stylesheet.
        ["--pdfv-active-color" as string]: activeColor,
        ["--pdfv-anim-duration" as string]: `${animationDurationMs}ms`
    };

    return (
        <div className="pdfviewer-overlay" style={overlayStyle}>
            {boxes.map(box => {
                const isActive = activeGroupId !== undefined && box.primaryId === activeGroupId;
                // The focus target is styled identically to the rest of the active
                // set; isFocus only drives scroll/keyboard-focus and aria-current.
                const isFocus = box.key === focusKey;
                const idleColor = box.color ?? defaultColor;

                const className = ["pdfviewer-box", isActive ? "is-active" : ""].filter(Boolean).join(" ");

                const geom = rotateGeom(box, rotate);
                const style: CSSProperties = {
                    left: `${geom.left}%`,
                    top: `${geom.top}%`,
                    width: `${geom.width}%`,
                    height: `${geom.height}%`
                };
                // Idle colours are inline (per-box override); active colours come
                // from CSS so they win regardless of the per-box value.
                if (!isActive) {
                    style.backgroundColor = idleColor;
                    style.borderColor = idleColor;
                    style.opacity = opacity;
                }

                return (
                    <div
                        // Include the token in the key of active boxes so a
                        // (re)navigation remounts them and replays the flash.
                        key={isActive ? `${box.key}:${token}` : box.key}
                        data-box-key={box.key}
                        className={className}
                        title={box.label}
                        aria-label={
                            isActive
                                ? `Highlight ${box.groupNumber}, region ${box.regionIndex} of ${box.groupSize}`
                                : undefined
                        }
                        aria-current={isFocus ? "location" : undefined}
                        role={interactive ? "button" : undefined}
                        tabIndex={interactive ? 0 : isFocus ? -1 : undefined}
                        style={style}
                        onClick={interactive && onBoxClick ? () => onBoxClick(box) : undefined}
                    />
                );
            })}
        </div>
    );
}
