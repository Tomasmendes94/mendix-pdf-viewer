import { KeyboardEvent, ReactElement, createElement, useState } from "react";
import { Box, BoxIndex } from "../hooks/useBoxes";
import { BoxNavigation } from "../hooks/useBoxNavigation";

export interface NavigatorProps {
    index: BoxIndex;
    nav: BoxNavigation;
    /** Whether the "Highlight X of N" counter is shown. */
    showCounter: boolean;
    /** Whether the expandable group list is available. */
    showList: boolean;
}

/** A display label + page summary for one primary-id group. */
function summarise(boxes: Box[]): { label: string; pages: string } {
    const labelled = boxes.find(b => b.label);
    const label = labelled?.label ?? boxes[0].primaryId;
    const pageNums = Array.from(new Set(boxes.map(b => b.page))).sort((a, b) => a - b);
    const pages = pageNums.length === 1 ? `p.${pageNums[0]}` : `pp.${pageNums[0]}–${pageNums[pageNums.length - 1]}`;
    return { label, pages };
}

/**
 * The box navigator: steps through primary-id groups (not individual boxes).
 * Drives internal navigation (arrows, id input, group list) — for which the
 * focus target is the first group member in document order. External control
 * (currentId/currentSecondaryId/shouldNavigate) is handled in useBoxNavigation.
 */
export function Navigator({ index, nav, showCounter, showList }: NavigatorProps): ReactElement {
    const [idInput, setIdInput] = useState("");
    const [invalid, setInvalid] = useState(false);
    const [listOpen, setListOpen] = useState(false);

    const { groupOrder, groups } = index;
    const { total, index: pos, activeGroup } = nav;

    const submitId = (): void => {
        const ok = nav.goToPrimaryId(idInput);
        setInvalid(!ok);
        if (ok) {
            setIdInput("");
        }
    };

    // Arrows move between groups, but only when focus isn't in the text field
    // (so the caret still works). Enter is handled by the id field's own form.
    const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
        const target = e.target as HTMLElement;
        if (target.tagName === "INPUT") {
            return;
        }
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
        activeGroup && activeGroup.length > 1
            ? (() => {
                  const { pages } = summarise(activeGroup);
                  return ` (${activeGroup.length} regions, ${pages})`;
              })()
            : "";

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

            <form
                className="pdfviewer-nav-form"
                onSubmit={e => {
                    e.preventDefault();
                    submitId();
                }}
            >
                <input
                    className="pdfviewer-nav-input"
                    type="text"
                    inputMode="text"
                    placeholder="Go to id"
                    aria-label="Go to highlight by primary id"
                    aria-invalid={invalid}
                    value={idInput}
                    onChange={e => {
                        setIdInput(e.target.value);
                        if (invalid) {
                            setInvalid(false);
                        }
                    }}
                />
                {invalid && (
                    <span className="pdfviewer-nav-error" role="status">
                        Unknown id
                    </span>
                )}
            </form>

            {showList && total > 0 && (
                <button
                    type="button"
                    className="pdfviewer-nav-btn"
                    aria-expanded={listOpen}
                    aria-label={listOpen ? "Hide highlight list" : "Show highlight list"}
                    onClick={() => setListOpen(open => !open)}
                >
                    {"≡"}
                </button>
            )}

            {showList && listOpen && total > 0 && (
                <ul className="pdfviewer-nav-list">
                    {groupOrder.map((primaryId, i) => {
                        const boxes = groups.get(primaryId)!;
                        const { label, pages } = summarise(boxes);
                        const current = i === pos;
                        return (
                            <li key={primaryId}>
                                <button
                                    type="button"
                                    className="pdfviewer-nav-list-item"
                                    aria-current={current ? "true" : undefined}
                                    onClick={() => {
                                        nav.goToIndex(i);
                                        setListOpen(false);
                                    }}
                                >
                                    <span className="pdfviewer-nav-list-num">{i + 1}.</span>
                                    <span className="pdfviewer-nav-list-label">{label}</span>
                                    <span className="pdfviewer-nav-list-pages">{pages}</span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
        </div>
    );
}
