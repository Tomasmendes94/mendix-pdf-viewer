import { ReactElement, ReactNode, createElement, useCallback, useEffect, useRef, useState } from "react";
import { Document, Page } from "react-pdf";
import { PdfFile } from "../hooks/usePdfSource";

// react-pdf's text layer needs pdf.js's stylesheet to position the (transparent)
// text spans over the canvas. Imported unconditionally; it only has an effect
// when the text layer is actually rendered.
import "react-pdf/dist/Page/TextLayer.css";

export type ScrollMode = "continuous" | "paged";

export interface DocumentViewerProps {
    file: PdfFile;
    onLoaded?: () => void;
    onLoadError?: (error: Error) => void;
    /** Overlay content (highlight boxes) to render inside a given page container. */
    renderOverlay?: (pageNumber: number) => ReactNode;
    /** ObjectItem key of the box to scroll to and focus, or undefined. */
    focusKey?: string;
    /** Navigation token; changing it re-runs the scroll/focus even for the same box. */
    focusToken?: number;
    /** Zoom multiplier applied on top of fit-to-width (react-pdf multiplies the two). */
    scale: number;
    /** Page rotation in degrees clockwise: 0, 90, 180 or 270. */
    rotate: number;
    /** Whether to render the selectable text layer. */
    renderTextLayer: boolean;
    scrollMode: ScrollMode;
    /** 1-based page to show (paged mode) or scroll to (continuous mode). */
    currentPage: number;
    /** Reports the loaded page count once the document opens. */
    onNumPages?: (numPages: number) => void;
    /** Continuous mode only: reports the most-visible page as the user scrolls. */
    onVisiblePageChange?: (page: number) => void;
}

/** True when the user has asked the OS to minimise motion. */
function prefersReducedMotion(): boolean {
    return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Scrolls `el` to the centre of `container` WITHOUT scrolling the browser
 * window (which native scrollIntoView would do to ancestor scrollers).
 */
function scrollWithinContainer(container: HTMLElement, el: HTMLElement, smooth: boolean): void {
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const top = elRect.top - containerRect.top + container.scrollTop - (container.clientHeight - elRect.height) / 2;
    const left = elRect.left - containerRect.left + container.scrollLeft - (container.clientWidth - elRect.width) / 2;
    container.scrollTo({ top, left, behavior: smooth ? "smooth" : "auto" });
}

/** Scrolls the top of `el` to the top of `container` (with a little padding). */
function scrollPageToTop(container: HTMLElement, el: HTMLElement, smooth: boolean): void {
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const top = elRect.top - containerRect.top + container.scrollTop - 8;
    container.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
}

/**
 * Renders the document, either as a continuous scroll of every page or one page
 * at a time (paged mode). Owns zoom (scale), rotation and the text layer, and
 * the scroll/focus behaviour that the box navigator drives via focusKey/token.
 */
export function DocumentViewer({
    file,
    onLoaded,
    onLoadError,
    renderOverlay,
    focusKey,
    focusToken,
    scale,
    rotate,
    renderTextLayer,
    scrollMode,
    currentPage,
    onNumPages,
    onVisiblePageChange
}: DocumentViewerProps): ReactElement {
    const [numPages, setNumPages] = useState(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const [pageWidth, setPageWidth] = useState<number | undefined>(undefined);
    // Bumped whenever a page finishes rendering its canvas. The focus effect
    // depends on it so a scroll requested before the target's page was laid out
    // retries once the page actually has a size (see the zero-size guard below).
    const [renderTick, setRenderTick] = useState(0);
    // The page our own scroll-to effect last applied. Lets us distinguish a
    // scroll we caused from a page change the observer reported, avoiding a loop.
    const appliedPageRef = useRef<number | undefined>(undefined);
    // The last navigation token we successfully focused. Lets the focus effect
    // fire once per navigation and ignore incidental currentPage changes (e.g.
    // the user working the page switcher), so it doesn't drag the view back to
    // the stale focus box. See the focus effect below.
    const focusedTokenRef = useRef<number | undefined>(undefined);

    // Track the container width so pages render at a sensible size and reflow
    // responsively. Percentage-based overlays need no recalculation.
    useEffect(() => {
        const el = containerRef.current;
        if (!el || typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver(entries => {
            const width = entries[0]?.contentRect.width;
            if (width && width > 0) {
                setPageWidth(width);
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Continuous mode: report the most-visible page so the page counter follows
    // the scroll position. Not used in paged mode (only one page is mounted).
    useEffect(() => {
        if (scrollMode !== "continuous" || numPages === 0 || typeof IntersectionObserver === "undefined") {
            return;
        }
        const container = containerRef.current;
        if (!container) {
            return;
        }
        const ratios = new Map<number, number>();
        const observer = new IntersectionObserver(
            entries => {
                for (const entry of entries) {
                    const page = Number((entry.target as HTMLElement).dataset.pageNumber);
                    if (page) {
                        ratios.set(page, entry.intersectionRatio);
                    }
                }
                let best = 0;
                let bestRatio = -1;
                ratios.forEach((ratio, page) => {
                    if (ratio > bestRatio) {
                        bestRatio = ratio;
                        best = page;
                    }
                });
                if (best > 0 && best !== appliedPageRef.current) {
                    appliedPageRef.current = best;
                    onVisiblePageChange?.(best);
                }
            },
            { root: container, threshold: [0.1, 0.25, 0.5, 0.75, 1] }
        );
        container.querySelectorAll<HTMLElement>("[data-page-number]").forEach(el => observer.observe(el));
        return () => observer.disconnect();
    }, [scrollMode, numPages, onVisiblePageChange]);

    // Continuous mode: when the parent moves currentPage (page controls, or a
    // navigation), scroll that page to the top — unless the change originated
    // from our own observer (appliedPageRef already matches).
    useEffect(() => {
        if (scrollMode !== "continuous" || numPages === 0) {
            return;
        }
        if (currentPage === appliedPageRef.current) {
            return;
        }
        const container = containerRef.current;
        const pageEl = container?.querySelector<HTMLElement>(`[data-page-number="${currentPage}"]`);
        if (!container || !pageEl) {
            return;
        }
        appliedPageRef.current = currentPage;
        scrollPageToTop(container, pageEl, !prefersReducedMotion());
    }, [currentPage, scrollMode, numPages]);

    // Scroll the focus target into the centre of the viewer and focus it. Runs on
    // token change so re-navigating to the same box works too, and on currentPage
    // so that in paged mode the target is queried after its page has mounted.
    useEffect(() => {
        if (!focusKey) {
            return;
        }
        // Fire once per navigation. If we've already focused this token, an
        // incidental currentPage change (the user working the page switcher)
        // must NOT re-scroll to the stale focus box — that would cancel the page
        // change. A real navigation bumps the token, so it still gets through.
        if (focusToken === focusedTokenRef.current) {
            return;
        }
        const container = containerRef.current;
        if (!container) {
            return;
        }
        const nodes = container.querySelectorAll<HTMLElement>("[data-box-key]");
        let target: HTMLElement | undefined;
        nodes.forEach(node => {
            if (node.dataset.boxKey === focusKey) {
                target = node;
            }
        });
        if (!target) {
            // Its page isn't mounted yet (paged mode); leave focusedTokenRef unset
            // so a later currentPage/numPages change for this token retries.
            return;
        }
        if (target.getBoundingClientRect().height < 1) {
            // The page is in the DOM but react-pdf hasn't rendered its canvas yet,
            // so the box has no real geometry (common on first open, while the PDF
            // is still loading). Leave focusedTokenRef unset so renderTick retries
            // once the page is laid out, instead of scrolling to the wrong place.
            return;
        }

        // Layout-shift guard (continuous mode, first open). Pages render their
        // canvases asynchronously and out of order; every page ABOVE the target
        // grows from ~0 to full height as it renders, pushing the target down
        // after we scroll. So we only "finalise" this navigation once every page
        // up to and including the target's is laid out. Until then we re-centre
        // on each renderTick (leaving the token pending) so the target stays put
        // as the pages above it settle. Pages below the target don't matter.
        const targetPage = Number(target.closest<HTMLElement>("[data-page-number]")?.dataset.pageNumber);
        let settled = true;
        if (scrollMode === "continuous" && Number.isFinite(targetPage)) {
            container.querySelectorAll<HTMLElement>("[data-page-number]").forEach(pageEl => {
                const n = Number(pageEl.dataset.pageNumber);
                if (n <= targetPage && pageEl.getBoundingClientRect().height < 1) {
                    settled = false;
                }
            });
        }

        // Instant re-centres while the layout is still settling (avoids a train
        // of interrupted smooth scrolls); a single smooth scroll once settled.
        const smooth = !prefersReducedMotion() && settled;
        scrollWithinContainer(container, target, smooth);
        // Focus after the scroll is under way; preventScroll so focus doesn't
        // fight the smooth scroll we just started.
        target.focus({ preventScroll: true });
        if (!settled) {
            // Come back on the next page render to re-centre / finalise.
            return;
        }
        // This navigation is satisfied; ignore further incidental currentPage changes.
        focusedTokenRef.current = focusToken;
    }, [focusKey, focusToken, numPages, currentPage, scrollMode, renderTick]);

    const handleLoadSuccess = useCallback(
        ({ numPages: loadedPages }: { numPages: number }) => {
            setNumPages(loadedPages);
            appliedPageRef.current = undefined;
            onNumPages?.(loadedPages);
            onLoaded?.();
        },
        [onLoaded, onNumPages]
    );

    const handlePageRenderSuccess = useCallback(() => setRenderTick(t => t + 1), []);

    const handleLoadError = useCallback(
        (error: Error) => {
            setNumPages(0);
            onLoadError?.(error);
        },
        [onLoadError]
    );

    const renderPage = (pageNumber: number): ReactElement => (
        <div className="pdfviewer-page" data-page-number={pageNumber} key={`page_${pageNumber}`}>
            <Page
                pageNumber={pageNumber}
                width={pageWidth ? pageWidth - 24 : undefined}
                scale={scale}
                rotate={rotate}
                renderTextLayer={renderTextLayer}
                renderAnnotationLayer={false}
                onRenderSuccess={handlePageRenderSuccess}
            />
            {renderOverlay?.(pageNumber)}
        </div>
    );

    const safePage = Math.min(Math.max(currentPage, 1), Math.max(numPages, 1));

    return (
        <div className="pdfviewer-scroll" ref={containerRef}>
            <Document
                file={file}
                onLoadSuccess={handleLoadSuccess}
                onLoadError={handleLoadError}
                loading={<div className="pdfviewer-status">Loading document…</div>}
                error={<div className="pdfviewer-status pdfviewer-status-error">Could not display the document.</div>}
                noData={<div className="pdfviewer-status">No PDF selected.</div>}
            >
                {scrollMode === "paged"
                    ? numPages > 0 && renderPage(safePage)
                    : Array.from({ length: numPages }, (_, index) => renderPage(index + 1))}
            </Document>
        </div>
    );
}
