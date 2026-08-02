import { KeyboardEvent, ReactElement, createElement } from "react";
import { Box } from "../hooks/useBoxes";
import { BoxNavigation } from "../hooks/useBoxNavigation";

export interface NavigatorProps {
    nav: BoxNavigation;
    /** Whether the "Highlight X of N" counter is shown. */
    showCounter: boolean;
}

/** A "p.2" / "pp.2–3" page summary for the active group's region sub-counter. */
function pageRange(boxes: Box[]): string {
    const pageNums = Array.from(new Set(boxes.map(b => b.page))).sort((a, b) => a - b);
    return pageNums.length === 1 ? `p.${pageNums[0]}` : `pp.${pageNums[0]}–${pageNums[pageNums.length - 1]}`;
}

/**
 * The box navigator: steps through primary-id groups (not individual boxes) with
 * previous/next arrows plus a position counter. The focus target for internal
 * navigation is the first group member in document order. External control
 * (currentId/currentSecondaryId/shouldNavigate) is handled in useBoxNavigation.
 */
export function Navigator({ nav, showCounter }: NavigatorProps): ReactElement {
    const { total, index: pos, activeGroup } = nav;

    // Arrows move between groups when the navigator has focus. Enter/typing were
    // removed with the id input, so there is nothing to guard against here.
    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
        if (e.key === "ArrowLeft") {
            e.preventDefault();
            nav.goPrev();
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            nav.goNext();
        }
    };

    let counter: string;
    if (total === 0) {
        counter = "No highlights";
    } else {
        counter = `Highlight ${pos >= 0 ? pos + 1 : "–"} of ${total}`;
    }

    const subCounter =
        activeGroup && activeGroup.length > 1 ? ` (${activeGroup.length} regions, ${pageRange(activeGroup)})` : "";

    return (
        <div className="pdfviewer-navigator" role="group" aria-label="Highlight navigator" onKeyDown={onKeyDown}>
            <button
                type="button"
                className="pdfviewer-nav-btn"
                aria-label="Previous highlight"
                disabled={!nav.canPrev}
                onClick={nav.goPrev}
            >
                {"‹"}
            </button>

            {showCounter && (
                <span className="pdfviewer-nav-counter" aria-live="polite">
                    {counter}
                    {subCounter && <span className="pdfviewer-nav-subcounter">{subCounter}</span>}
                </span>
            )}

            <button
                type="button"
                className="pdfviewer-nav-btn"
                aria-label="Next highlight"
                disabled={!nav.canNext}
                onClick={nav.goNext}
            >
                {"›"}
            </button>
        </div>
    );
}
