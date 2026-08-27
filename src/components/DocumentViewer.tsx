import { CSSProperties, ReactElement, ReactNode, createElement, useCallback, useEffect, useRef, useState } from "react";
import { Document, Page } from "react-pdf";
import type { PDFPageProxy } from "pdfjs-dist";
import { PdfFile } from "../hooks/usePdfSource";

// react-pdf's text layer needs pdf.js's stylesheet to position the (transparent)
// text spans over the canvas. Imported unconditionally; it only has an effect
// when the text layer is actually rendered.
import "react-pdf/dist/Page/TextLayer.css";

export type ScrollMode = "continuous" | "paged";

// How many pages to render above and below the visible range so scrolling reveals
// an already-rendered page rather than a placeholder. Larger = smoother scroll but
// more canvases in memory.
const OVERSCAN = 4;

// Pages initially mounted before the IntersectionObserver first reports (so the
// top of the document renders immediately on open / after a new document loads).
const INITIAL_WINDOW_END = 1;

// Fallback page aspect ratio (height / width ≈ A4 portrait) used only until a
// page's intrinsic dimensions become available from pdf.js.
const DEFAULT_ASPECT = 1.414;

// How long after the last scroll event the scrollbar is considered idle. While
// the user is actively dragging we defer mounting page canvases (see below).
const SCROLL_IDLE_MS = 150;

// Focus navigation must not depend solely on pdf.js render events: complex pages
// can spend a long time loading without producing one. Retry independently and
// only finish after the target has held its position through layout settling.
const FOCUS_RETRY_MS = 250;
const FOCUS_SETTLE_MS = 500;
const FOCUS_POSITION_EPSILON = 1;

// pdf.js document options. Kept at module scope so the reference is stable — an
// inline object would make react-pdf reload the whole document on every render.
// Disabling both streaming and auto-fetch keeps large remote PDFs on demand.
// Keep chunks small: non-linearized PDFs can reference tiny objects throughout
// the file, and large chunks amplify those scattered reads into huge transfers.
const DOCUMENT_OPTIONS = {
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize:  2 * 1024 * 1024
} as const;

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
    /** Changes only for explicit page-control navigation, not observer updates. */
    pageNavigationToken: number;
    /** Reports the loaded page count once the document opens. */
    onNumPages?: (numPages: number) => void;
    /** Continuous mode only: reports the most-visible page as the user scrolls. */
    onVisiblePageChange?: (page: number) => void;
}

/**
 * Scrolls `el` to the centre of `container` WITHOUT scrolling the browser
 * window (which native scrollIntoView would do to ancestor scrollers).
 */
function scrollWithinContainer(container: HTMLElement, el: HTMLElement): void {
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const top = elRect.top - containerRect.top + container.scrollTop - (container.clientHeight - elRect.height) / 2;
    const left = elRect.left - containerRect.left + container.scrollLeft - (container.clientWidth - elRect.width) / 2;
    container.scrollTo({ top, left, behavior: "auto" });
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
    pageNavigationToken,
    onNumPages,
    onVisiblePageChange
}: DocumentViewerProps): ReactElement {
    const [numPages, setNumPages] = useState(0);
    const containerRef = useRef<HTMLDivElement>(null);
    const currentPageRef = useRef(currentPage);
    currentPageRef.current = currentPage;
    const [pageWidth, setPageWidth] = useState<number | undefined>(undefined);
    // Bumped whenever a page finishes rendering its canvas. The focus effect
    // depends on it so a scroll requested before the target's page was laid out
    // retries once the page actually has a size (see the zero-size guard below).
    const [renderTick, setRenderTick] = useState(0);
    const [focusRetryTick, setFocusRetryTick] = useState(0);
    // Windowing: only the pages in [start, end] (1-based, inclusive) mount a real
    // <Page>; the rest render as fixed-height placeholders so the scroll column
    // keeps its geometry. Driven by the IntersectionObserver below. Starts at the
    // top so the document's first pages render before the observer first fires.
    const [win, setWin] = useState<{ start: number; end: number }>({ start: 1, end: INITIAL_WINDOW_END });
    // Measured wrapper heights per page (px), used to size placeholders so the
    // scrollbar stays stable. Reset when scale/rotate/width change (heights become
    // stale) and when a new document loads.
    const pageHeightsRef = useRef<Map<number, number>>(new Map());
    // Intrinsic page metadata from pdf.js. Keeping this per page preserves mixed
    // portrait/landscape documents and gives virtualization accurate placeholders.
    const pageRotationsRef = useRef<Map<number, number>>(new Map());
    const pageAspectsRef = useRef<Map<number, number>>(new Map());
    const visiblePageRef = useRef<number | undefined>(undefined);
    // The last navigation token we successfully focused. Lets the focus effect
    // fire once per navigation and ignore incidental currentPage changes (e.g.
    // the user working the page switcher), so it doesn't drag the view back to
    // the stale focus box. See the focus effect below.
    const focusedTokenRef = useRef<number | undefined>(undefined);
    const focusPositionRef = useRef<
        { token: number | undefined; top: number; stableSince: number } | undefined
    >(undefined);
    // Explicit page jump awaiting its target canvas. Observer page reports never
    // create this state, so scrolling cannot feed back into navigation.
    const pendingPageJumpRef = useRef<number | undefined>(undefined);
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
                if (best > 0 && best !== visiblePageRef.current && pendingPageJumpRef.current === undefined) {
                    visiblePageRef.current = best;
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

    // Only explicit page-control commands enter this effect. Observer updates to
    // currentPage deliberately do not change pageNavigationToken.
    useEffect(() => {
        if (scrollMode !== "continuous" || numPages === 0) {
            return;
        }
        const container = containerRef.current;
        const target = Math.min(Math.max(currentPageRef.current, 1), numPages);
        const pageEl = container?.querySelector<HTMLElement>(`[data-page-number="${target}"]`);
        if (!container || !pageEl) {
            return;
        }
        pendingPageJumpRef.current = target;
        isScrollingRef.current = false;
        pendingWinRef.current = undefined;
        if (scrollIdleTimerRef.current) {
            clearTimeout(scrollIdleTimerRef.current);
            scrollIdleTimerRef.current = undefined;
        }
        setWin({ start: Math.max(1, target - OVERSCAN), end: Math.min(numPages, target + OVERSCAN) });
        programmaticScrollRef.current = true;
        scrollPageToTop(container, pageEl, false);
    }, [pageNavigationToken, scrollMode, numPages]);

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
        const cancelPendingJump = (): void => {
            pendingPageJumpRef.current = undefined;
            programmaticScrollRef.current = false;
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
        container.addEventListener("wheel", cancelPendingJump, { passive: true });
        container.addEventListener("touchstart", cancelPendingJump, { passive: true });
        container.addEventListener("pointerdown", cancelPendingJump, { passive: true });
        container.addEventListener("scroll", onScroll, { passive: true });
        return () => {
            container.removeEventListener("wheel", cancelPendingJump);
            container.removeEventListener("touchstart", cancelPendingJump);
            container.removeEventListener("pointerdown", cancelPendingJump);
            container.removeEventListener("scroll", onScroll);
            if (scrollIdleTimerRef.current) {
                clearTimeout(scrollIdleTimerRef.current);
                scrollIdleTimerRef.current = undefined;
            }
        };
    }, [scrollMode, numPages]);

    // Scroll the focus target into the centre of the viewer and focus it. Runs on
    // token change so re-navigating to the same box works too, and on currentPage
    // so that in paged mode the target is queried after its page has mounted, and
    // on renderTick so a target whose page has just entered the window is retried.
    useEffect(() => {
        if (!focusKey) {
            focusPositionRef.current = undefined;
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
        const scheduleRetry = (): ReturnType<typeof setTimeout> =>
            setTimeout(() => setFocusRetryTick(tick => tick + 1), FOCUS_RETRY_MS);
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
            focusPositionRef.current = undefined;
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
            const retryTimer = scheduleRetry();
            return () => clearTimeout(retryTimer);
        }

        const targetRect = target.getBoundingClientRect();
        const containerRect = container.getBoundingClientRect();
        const position = focusPositionRef.current;
        const positionHeld =
            position !== undefined &&
            position.token === focusToken &&
            Math.abs(position.top - targetRect.top) <= FOCUS_POSITION_EPSILON;
        const visible = targetRect.bottom > containerRect.top && targetRect.top < containerRect.bottom;
        const now = Date.now();

        if (positionHeld && visible && now - position.stableSince >= FOCUS_SETTLE_MS) {
            target.focus({ preventScroll: true });
            focusedTokenRef.current = focusToken;
            focusPositionRef.current = undefined;
            return;
        }

        if (!positionHeld || !visible) {
            scrollWithinContainer(container, target);
            focusPositionRef.current = {
                token: focusToken,
                top: target.getBoundingClientRect().top,
                stableSince: now
            };
        }
        target.focus({ preventScroll: true });
        const retryTimer = scheduleRetry();
        return () => clearTimeout(retryTimer);
    }, [focusKey, focusPage, focusToken, numPages, currentPage, scrollMode, renderTick, focusRetryTick]);

    const handleLoadSuccess = useCallback(
        ({ numPages: loadedPages }: { numPages: number }) => {
            pageHeightsRef.current = new Map();
            pageRotationsRef.current = new Map();
            pageAspectsRef.current = new Map();
            setWin({ start: 1, end: Math.min(INITIAL_WINDOW_END, loadedPages) });
            setNumPages(loadedPages);
            visiblePageRef.current = undefined;
            pendingPageJumpRef.current = undefined;
            onNumPages?.(loadedPages);
            onLoaded?.();
        },
        [onLoaded, onNumPages]
    );

    const handlePageLoadSuccess = useCallback((page: PDFPageProxy) => {
        const intrinsicRotation = page.rotate % 360;
        const viewport = page.getViewport({ scale: 1, rotation: intrinsicRotation });
        pageRotationsRef.current.set(page.pageNumber, intrinsicRotation);
        pageAspectsRef.current.set(page.pageNumber, viewport.height / viewport.width);
    }, []);

    const handlePageRenderSuccess = useCallback(
        (pageNumber: number) => {
            // Measure the rendered page so out-of-window placeholders can reserve the
            // right height. The wrapper is fit-content around the canvas, so its
            // offsetHeight is the true page height at the current scale/rotation.
            const pageEl = containerRef.current?.querySelector<HTMLElement>(`[data-page-number="${pageNumber}"]`);
            const measured = pageEl?.offsetHeight;
            if (measured && measured > 0) {
                pageHeightsRef.current.set(pageNumber, measured);
            }
            if (pendingPageJumpRef.current === pageNumber) {
                const container = containerRef.current;
                if (container && pageEl) {
                    programmaticScrollRef.current = true;
                    scrollPageToTop(container, pageEl, false);
                }
                pendingPageJumpRef.current = undefined;
                visiblePageRef.current = pageNumber;
                onVisiblePageChange?.(pageNumber);
            }
            setRenderTick(t => t + 1);
        },
        [onVisiblePageChange]
    );

    const handleLoadError = useCallback(
        (error: Error) => {
            setNumPages(0);
            onLoadError?.(error);
        },
        [onLoadError]
    );

    const colWidth = pageWidth ? pageWidth - 24 : undefined;

    // Estimated height (px) for a page that isn't rendered. Once pdf.js has
    // loaded that page, use its own intrinsic aspect ratio; toolbar rotation
    // swaps the ratio without discarding the PDF's native orientation.
    const estimatePageHeight = (pageNumber: number): number => {
        const measured = pageHeightsRef.current.get(pageNumber);
        if (measured !== undefined) {
            return measured;
        }
        const intrinsicAspect = pageAspectsRef.current.get(pageNumber) ?? DEFAULT_ASPECT;
        const effectiveAspect = rotate % 180 === 0 ? intrinsicAspect : 1 / intrinsicAspect;
        return colWidth ? colWidth * scale * effectiveAspect : 800 * scale;
    };

    // The wrapper div is ALWAYS rendered (lightweight), keeping the page in the
    // flow so the IntersectionObserver, scroll-to-page and offsets keep working.
    // Only pages inside the window (or the single page in paged mode) mount the
    // expensive <Page>; the rest are fixed-height placeholders.
    const renderPage = (pageNumber: number): ReactElement => {
        const mounted = scrollMode === "paged" || (pageNumber >= win.start && pageNumber <= win.end);
        const intrinsicRotation = pageRotationsRef.current.get(pageNumber);
        const effectiveRotation = intrinsicRotation === undefined ? undefined : (intrinsicRotation + rotate) % 360;
        const placeholderStyle: CSSProperties = { height: estimatePageHeight(pageNumber), width: colWidth };
        const loadingStyle: CSSProperties = { minHeight: estimatePageHeight(pageNumber), width: colWidth };
        return (
            <div
                className="pdfviewer-page"
                data-page-number={pageNumber}
                key={`page_${pageNumber}`}
                style={pageHeightsRef.current.has(pageNumber) ? undefined : mounted ? loadingStyle : placeholderStyle}
            >
                {mounted && (
                    <Page
                        pageNumber={pageNumber}
                        width={colWidth}
                        scale={scale}
                        rotate={effectiveRotation}
                        renderTextLayer={renderTextLayer}
                        renderAnnotationLayer={false}
                        onLoadSuccess={handlePageLoadSuccess}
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
