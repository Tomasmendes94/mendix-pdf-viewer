import { CSSProperties, ReactElement, ReactNode, createElement, useCallback, useEffect, useRef, useState } from "react";
import { Document, Page } from "react-pdf";
import { PdfFile } from "../hooks/usePdfSource";

// react-pdf's text layer needs pdf.js's stylesheet to position the (transparent)
// text spans over the canvas. Imported unconditionally; it only has an effect
// when the text layer is actually rendered.
import "react-pdf/dist/Page/TextLayer.css";

export type ScrollMode = "continuous" | "paged";

// How many pages to render above and below the visible range so scrolling reveals
// an already-rendered page rather than a placeholder. Larger = smoother scroll but
// more canvases in memory.
const OVERSCAN = 2;

// Pages initially mounted before the IntersectionObserver first reports (so the
// top of the document renders immediately on open / after a new document loads).
const INITIAL_WINDOW_END = 5;

// Fallback page aspect ratio (height / width ≈ A4 portrait) for estimating the
// height of pages that have not rendered yet, before any real page is measured.
const DEFAULT_ASPECT = 1.414;

// After a page-number jump the target's neighbours mount and correct their
// heights, nudging the target a little. We re-pin to the target on each page
// render (renderTick) and consider the jump "settled" once no render has
// happened for this long — at which point the layout around the target is stable.
const SETTLE_IDLE_MS = 200;

// Safety release for a jump whose target page fails to render. Normally the
// shorter idle timeout takes over as soon as the target has real geometry.
const SETTLE_LOAD_TIMEOUT_MS = 2000;

// How long after the last scroll event the scrollbar is considered idle. While
// the user is actively dragging we defer mounting page canvases (see below).
const SCROLL_IDLE_MS = 150;

// pdf.js document options. Kept at module scope so the reference is stable — an
// inline object would make react-pdf reload the whole document on every render.
// disableAutoFetch stops pdf.js from eagerly pulling the entire file in the
// background; combined with windowing, pages load on demand (benefits servers
// that support HTTP range requests, harmless otherwise).
const DOCUMENT_OPTIONS = { disableAutoFetch: true, disableStream: false } as const;

export interface DocumentViewerProps {
    file: PdfFile;
    onLoaded?: () => void;
    onLoadError?: (error: Error) => void;
    /** Overlay content (highlight boxes) to render inside a given page container. */
    renderOverlay?: (pageNumber: number) => ReactNode;
    /** ObjectItem key of the box to scroll to and focus, or undefined. */
    focusKey?: string;
    /**
     * 1-based page of the focus target. Lets the focus effect scroll toward the
     * page (pulling it into the render window) even before its box is mounted.
     */
    focusPage?: number;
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
    focusPage,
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
    // Windowing: only the pages in [start, end] (1-based, inclusive) mount a real
    // <Page>; the rest render as fixed-height placeholders so the scroll column
    // keeps its geometry. Driven by the IntersectionObserver below. Starts at the
    // top so the document's first pages render before the observer first fires.
    const [win, setWin] = useState<{ start: number; end: number }>({ start: 1, end: INITIAL_WINDOW_END });
    // Measured wrapper heights per page (px), used to size placeholders so the
    // scrollbar stays stable. Reset when scale/rotate/width change (heights become
    // stale) and when a new document loads.
    const pageHeightsRef = useRef<Map<number, number>>(new Map());
    // Stable estimate for pages not yet measured. The first measured page sets
    // it for the current document geometry; later pages must not change it or
    // hundreds of placeholders would resize at once beneath the viewport.
    const estimateRef = useRef<number | undefined>(undefined);
    // The page our own scroll-to effect last applied. Lets us distinguish a
    // scroll we caused from a page change the observer reported, avoiding a loop.
    const appliedPageRef = useRef<number | undefined>(undefined);
    // The last navigation token we successfully focused. Lets the focus effect
    // fire once per navigation and ignore incidental currentPage changes (e.g.
    // the user working the page switcher), so it doesn't drag the view back to
    // the stale focus box. See the focus effect below.
    const focusedTokenRef = useRef<number | undefined>(undefined);
    // Page we are currently "settling" toward after a jump: undefined when idle.
    // While set, the observer stops reporting the visible page / touching
    // appliedPageRef so it can't fight the settle, and the currentPage effect
    // re-pins to this page on every render until the layout stops moving.
    const settleTargetRef = useRef<number | undefined>(undefined);
    // Idle timer that ends a settle once page renders stop arriving.
    const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // True while the user is actively dragging the scrollbar / wheel-scrolling.
    // While true we defer mounting page canvases so fast drags stay smooth.
    const isScrollingRef = useRef(false);
    // Window computed by the observer during an active scroll, applied when the
    // scroll goes idle (so we don't render a canvas for every page dragged past).
    const pendingWinRef = useRef<{ start: number; end: number } | undefined>(undefined);
    // Idle timer that flips isScrollingRef back to false and applies pendingWin.
    const scrollIdleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Set immediately before our own scrollTo calls so the scroll listener can
    // tell a programmatic jump from a genuine user drag (only drags get debounced).
    const programmaticScrollRef = useRef(false);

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

    // Measured page heights are only valid for the current scale/rotation/width;
    // when any of those change, drop them so placeholders re-estimate from the next
    // real render instead of reserving a now-wrong height.
    useEffect(() => {
        pageHeightsRef.current = new Map();
        estimateRef.current = undefined;
    }, [scale, rotate, pageWidth]);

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
                // Most-visible page → drives the page counter.
                let best = 0;
                let bestRatio = -1;
                // Visible range (any intersection) → drives the render window.
                let minVisible = Infinity;
                let maxVisible = -Infinity;
                ratios.forEach((ratio, page) => {
                    if (ratio > bestRatio) {
                        bestRatio = ratio;
                        best = page;
                    }
                    if (ratio > 0) {
                        if (page < minVisible) {
                            minVisible = page;
                        }
                        if (page > maxVisible) {
                            maxVisible = page;
                        }
                    }
                });
                // While settling toward a jump target, don't report the visible
                // page or touch appliedPageRef — otherwise the transient pages we
                // pass would overwrite the counter and fight the settle. The
                // window still updates below so the target actually mounts.
                if (best > 0 && best !== appliedPageRef.current && settleTargetRef.current === undefined) {
                    appliedPageRef.current = best;
                    onVisiblePageChange?.(best);
                }
                if (maxVisible >= minVisible) {
                    const start = Math.max(1, minVisible - OVERSCAN);
                    const end = Math.min(numPages, maxVisible + OVERSCAN);
                    // During an active user scroll, defer mounting canvases: stash
                    // the desired window and apply it once the scroll goes idle, so
                    // dragging the scrollbar fast doesn't render every page passed.
                    if (isScrollingRef.current) {
                        pendingWinRef.current = { start, end };
                    } else {
                        setWin(prev => (prev.start === start && prev.end === end ? prev : { start, end }));
                    }
                }
            },
            { root: container, threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] }
        );
        container.querySelectorAll<HTMLElement>("[data-page-number]").forEach(el => observer.observe(el));
        return () => observer.disconnect();
    }, [scrollMode, numPages, onVisiblePageChange]);

    // Continuous mode: when the parent moves currentPage (page controls, prev/next
    // or a navigation), jump to that page. The jump is always INSTANT, never
    // smooth: a smooth animation would travel through — and therefore mount and
    // render a canvas for — every intervening page, which is slow, and because
    // those real heights replace the placeholder estimates mid-flight the target
    // drifts and lands on the wrong page. After the instant jump the target's
    // neighbours mount and nudge its position slightly, so we "settle": re-pin to
    // the target on every page render (renderTick) until the layout stops moving
    // (SETTLE_IDLE_MS with no further renders). While settling the observer stops
    // reporting the visible page, so the counter keeps the requested value.
    useEffect(() => {
        if (scrollMode !== "continuous" || numPages === 0) {
            return;
        }
        const settling = settleTargetRef.current !== undefined;
        // Not settling and the page already matches what we applied: either an
        // observer echo or an incidental render — nothing to do.
        if (!settling && currentPage === appliedPageRef.current) {
            return;
        }
        const container = containerRef.current;
        // A fresh navigation arrived (possibly mid-settle) whenever currentPage no
        // longer matches the page we last applied; otherwise keep pinning the
        // current settle target through successive renders.
        const target = currentPage !== appliedPageRef.current ? currentPage : settleTargetRef.current ?? currentPage;
        const pageEl = container?.querySelector<HTMLElement>(`[data-page-number="${target}"]`);
        if (!container || !pageEl) {
            return;
        }

        appliedPageRef.current = target;
        settleTargetRef.current = target;

        const containerRect = container.getBoundingClientRect();
        const elRect = pageEl.getBoundingClientRect();
        const desiredTop = elRect.top - containerRect.top + container.scrollTop - 8;

        // A jump must mount its target immediately, so cancel any in-flight scroll
        // debounce left over from a recent drag before scrolling.
        isScrollingRef.current = false;
        if (scrollIdleTimerRef.current) {
            clearTimeout(scrollIdleTimerRef.current);
            scrollIdleTimerRef.current = undefined;
        }
        programmaticScrollRef.current = true;
        container.scrollTo({ top: desiredTop, behavior: "auto" });

        // Before the target renders, retain the settle lock long enough for its
        // observer window and canvas to load. Once it has real geometry, renders
        // keep pushing out the short idle timer until nearby layout is stable.
        if (settleTimerRef.current) {
            clearTimeout(settleTimerRef.current);
        }
        settleTimerRef.current = setTimeout(() => {
            settleTargetRef.current = undefined;
            settleTimerRef.current = undefined;
            // A re-pin that was a no-op fires no scroll event, so the flag could be
            // left set; clear it now that the settle is done so the next genuine
            // user drag is debounced immediately.
            programmaticScrollRef.current = false;
        }, pageHeightsRef.current.has(target) ? SETTLE_IDLE_MS : SETTLE_LOAD_TIMEOUT_MS);
    }, [currentPage, scrollMode, numPages, renderTick]);

    // Continuous mode: debounce page mounting while the user is actively scrolling.
    // Rendering a pdf.js canvas for every page dragged past makes fast scrollbar
    // drags stutter; instead we flag the scroll active (so the observer defers the
    // render window into pendingWinRef) and apply the last desired window once the
    // scroll goes idle. Our own programmatic jumps are excluded via
    // programmaticScrollRef so they still mount their target immediately.
    useEffect(() => {
        if (scrollMode !== "continuous") {
            return;
        }
        const container = containerRef.current;
        if (!container) {
            return;
        }
        const cancelSettle = (): void => {
            settleTargetRef.current = undefined;
            programmaticScrollRef.current = false;
            if (settleTimerRef.current) {
                clearTimeout(settleTimerRef.current);
                settleTimerRef.current = undefined;
            }
        };
        const onScroll = (): void => {
            if (programmaticScrollRef.current) {
                programmaticScrollRef.current = false;
                return;
            }
            isScrollingRef.current = true;
            if (scrollIdleTimerRef.current) {
                clearTimeout(scrollIdleTimerRef.current);
            }
            scrollIdleTimerRef.current = setTimeout(() => {
                isScrollingRef.current = false;
                scrollIdleTimerRef.current = undefined;
                const pending = pendingWinRef.current;
                pendingWinRef.current = undefined;
                if (pending) {
                    setWin(prev => (prev.start === pending.start && prev.end === pending.end ? prev : pending));
                }
            }, SCROLL_IDLE_MS);
        };
        container.addEventListener("wheel", cancelSettle, { passive: true });
        container.addEventListener("touchstart", cancelSettle, { passive: true });
        container.addEventListener("pointerdown", cancelSettle, { passive: true });
        container.addEventListener("scroll", onScroll, { passive: true });
        return () => {
            container.removeEventListener("wheel", cancelSettle);
            container.removeEventListener("touchstart", cancelSettle);
            container.removeEventListener("pointerdown", cancelSettle);
            container.removeEventListener("scroll", onScroll);
            if (scrollIdleTimerRef.current) {
                clearTimeout(scrollIdleTimerRef.current);
                scrollIdleTimerRef.current = undefined;
            }
        };
    }, [scrollMode, numPages]);

    // Clear the settle timer on unmount (the scroll-idle timer is cleared by the
    // effect above's own cleanup).
    useEffect(
        () => () => {
            if (settleTimerRef.current) {
                clearTimeout(settleTimerRef.current);
            }
        },
        []
    );

    // Scroll the focus target into the centre of the viewer and focus it. Runs on
    // token change so re-navigating to the same box works too, and on currentPage
    // so that in paged mode the target is queried after its page has mounted, and
    // on renderTick so a target whose page has just entered the window is retried.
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

        // The box may not be mounted yet: in paged mode its page hasn't switched
        // in, and in continuous mode its page may be an out-of-window placeholder.
        // Coarse-scroll toward the page so it enters the render window (continuous)
        // or so we're positioned when it mounts, then wait: the resulting scroll /
        // page render bumps the observer window / renderTick and re-runs this
        // effect, at which point the box exists and we centre on it. Leave the
        // token pending so those retries fire.
        const targetH = target?.getBoundingClientRect().height ?? 0;
        if (!target || targetH < 1) {
            if (scrollMode === "continuous" && focusPage) {
                const pageEl = container.querySelector<HTMLElement>(`[data-page-number="${focusPage}"]`);
                if (pageEl) {
                    // Instant: this is a coarse positioning step, not the final scroll.
                    // Mark it programmatic so the scroll debounce doesn't treat it as
                    // a user drag and defer mounting the page we're navigating to.
                    programmaticScrollRef.current = true;
                    scrollPageToTop(container, pageEl, false);
                }
            }
            return;
        }

        // The box is mounted with real geometry. Because out-of-window pages hold
        // their estimated height as placeholders, pages above the target don't grow
        // as we scroll, so a single centred scroll lands correctly — no multi-pass
        // settle gate needed (unlike the old render-everything approach).
        const smooth = !prefersReducedMotion();
        scrollWithinContainer(container, target, smooth);
        // Focus after the scroll is under way; preventScroll so focus doesn't
        // fight the smooth scroll we just started.
        target.focus({ preventScroll: true });
        // This navigation is satisfied; ignore further incidental currentPage changes.
        focusedTokenRef.current = focusToken;
    }, [focusKey, focusPage, focusToken, numPages, currentPage, scrollMode, renderTick]);

    const handleLoadSuccess = useCallback(
        ({ numPages: loadedPages }: { numPages: number }) => {
            pageHeightsRef.current = new Map();
            estimateRef.current = undefined;
            setWin({ start: 1, end: Math.min(INITIAL_WINDOW_END, loadedPages) });
            setNumPages(loadedPages);
            appliedPageRef.current = undefined;
            onNumPages?.(loadedPages);
            onLoaded?.();
        },
        [onLoaded, onNumPages]
    );

    const handlePageRenderSuccess = useCallback((pageNumber: number) => {
        // Measure the rendered page so out-of-window placeholders can reserve the
        // right height. The wrapper is fit-content around the canvas, so its
        // offsetHeight is the true page height at the current scale/rotation.
        const pageEl = containerRef.current?.querySelector<HTMLElement>(`[data-page-number="${pageNumber}"]`);
        const measured = pageEl?.offsetHeight;
        if (measured && measured > 0) {
            pageHeightsRef.current.set(pageNumber, measured);
            estimateRef.current ??= measured;
        }
        setRenderTick(t => t + 1);
    }, []);

    const handleLoadError = useCallback(
        (error: Error) => {
            setNumPages(0);
            onLoadError?.(error);
        },
        [onLoadError]
    );

    const colWidth = pageWidth ? pageWidth - 24 : undefined;

    // Estimated height (px) for a page that isn't rendered, so its placeholder
    // reserves space and the scrollbar stays stable: its own last measurement if
    // any, else the running estimate, else an aspect-ratio guess from the column
    // width (falling back to a fixed height before the width is even known).
    const fallbackAspect = rotate % 180 === 0 ? DEFAULT_ASPECT : 1 / DEFAULT_ASPECT;
    const fallbackHeight = colWidth ? colWidth * scale * fallbackAspect : 800 * scale;
    const estimatePageHeight = (pageNumber: number): number =>
        pageHeightsRef.current.get(pageNumber) ?? estimateRef.current ?? fallbackHeight;

    // The wrapper div is ALWAYS rendered (lightweight), keeping the page in the
    // flow so the IntersectionObserver, scroll-to-page and offsets keep working.
    // Only pages inside the window (or the single page in paged mode) mount the
    // expensive <Page>; the rest are fixed-height placeholders.
    const renderPage = (pageNumber: number): ReactElement => {
        const mounted = scrollMode === "paged" || (pageNumber >= win.start && pageNumber <= win.end);
        const placeholderStyle: CSSProperties = { height: estimatePageHeight(pageNumber), width: colWidth };
        return (
            <div
                className="pdfviewer-page"
                data-page-number={pageNumber}
                key={`page_${pageNumber}`}
                style={mounted ? undefined : placeholderStyle}
            >
                {mounted && (
                    <Page
                        pageNumber={pageNumber}
                        width={colWidth}
                        scale={scale}
                        rotate={rotate}
                        renderTextLayer={renderTextLayer}
                        renderAnnotationLayer={false}
                        onRenderSuccess={() => handlePageRenderSuccess(pageNumber)}
                    />
                )}
                {mounted && renderOverlay?.(pageNumber)}
            </div>
        );
    };

    const safePage = Math.min(Math.max(currentPage, 1), Math.max(numPages, 1));

    return (
        <div className="pdfviewer-scroll" ref={containerRef}>
            <Document
                file={file}
                options={DOCUMENT_OPTIONS}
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
