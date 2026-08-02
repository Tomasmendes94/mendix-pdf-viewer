import { ReactElement, createElement, useCallback, useEffect, useMemo, useState } from "react";
import classNames from "classnames";

import { PDFViewerContainerProps } from "../typings/PDFViewerProps";
import { ensurePdfWorker } from "./utils/pdfWorker";
import { executeAction } from "./utils/actions";
import { usePdfSource } from "./hooks/usePdfSource";
import { useBoxes, Box } from "./hooks/useBoxes";
import { useBoxNavigation } from "./hooks/useBoxNavigation";
import { DocumentViewer } from "./components/DocumentViewer";
import { BoxOverlay } from "./components/BoxOverlay";
import { Navigator } from "./components/Navigator";
import { ViewerControls } from "./components/ViewerControls";
import { warn } from "./utils/logger";
import { toNumber } from "./utils/ids";

import "./ui/PDFViewer.scss";

// Point pdf.js at its bundled worker once, at module load, before any <Document>
// renders. See utils/pdfWorker.ts and rollup.config.mjs for the URL strategy.
ensurePdfWorker();

const ZOOM_STEP = 1.25;

/** Coerce a possibly-NaN millisecond value to a non-negative integer, else fallback. */
function clampInt(value: number, fallback: number, min: number): number {
    if (!Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(min, Math.round(value));
}

/** Coerce a possibly-NaN number into [min, max], else fallback. */
function clampNum(value: number, fallback: number, min: number, max: number): number {
    const n = Number.isFinite(value) ? value : fallback;
    return Math.max(min, Math.min(max, n));
}

export function PDFViewer(props: PDFViewerContainerProps): ReactElement {
    const {
        class: className,
        style,
        tabIndex,
        onDocumentLoaded,
        onDocumentLoadError,
        onBoxClick,
        onBoxNavigated,
        onNavigationFailed
    } = props;
    const source = usePdfSource(props);
    const boxIndex = useBoxes(props);

    // Integer/decimal props arrive as Big; convert once with sane fallbacks.
    const animationDurationMs = clampInt(toNumber(props.animationDurationMs), 1200, 0);
    const activeTimeoutMs = clampInt(toNumber(props.activeHighlightTimeoutMs), 0, 0);

    // Zoom bounds. minZoom must stay below maxZoom; guard against bad config.
    const minZoom = clampNum(toNumber(props.minZoom), 0.25, 0.05, 100);
    const maxZoom = Math.max(minZoom, clampNum(toNumber(props.maxZoom), 4, 0.05, 100));
    const defaultZoom = clampNum(toNumber(props.defaultZoom), 1, minZoom, maxZoom);

    // --- Viewer state (page / zoom / rotation) ---
    const [numPages, setNumPages] = useState(0);
    const [currentPage, setCurrentPage] = useState(1);
    const [scale, setScale] = useState(defaultZoom);
    const [rotation, setRotation] = useState(0);

    const scrollMode = props.scrollMode;

    const handleNumPages = useCallback((n: number) => {
        setNumPages(n);
        setCurrentPage(1);
    }, []);

    const handlePageChange = useCallback((page: number) => {
        setCurrentPage(prev => {
            const clamped = Math.max(1, page);
            return clamped === prev ? prev : clamped;
        });
    }, []);

    const handleVisiblePageChange = useCallback((page: number) => setCurrentPage(page), []);

    const canZoomIn = scale < maxZoom - 1e-6;
    const canZoomOut = scale > minZoom + 1e-6;
    const zoomIn = useCallback(() => setScale(s => Math.min(maxZoom, s * ZOOM_STEP)), [maxZoom]);
    const zoomOut = useCallback(() => setScale(s => Math.max(minZoom, s / ZOOM_STEP)), [minZoom]);
    const rotate = useCallback(() => setRotation(r => (r + 90) % 360), []);

    const fireNavigated = useCallback(() => executeAction(onBoxNavigated), [onBoxNavigated]);
    const fireFailed = useCallback(() => executeAction(onNavigationFailed), [onNavigationFailed]);

    const nav = useBoxNavigation(boxIndex, {
        wrapAround: props.navigatorWrapAround,
        activeTimeoutMs,
        focusFirstWhenSecondaryUnmatched: props.focusFirstWhenSecondaryUnmatched,
        syncCurrentIdOnInternalNavigation: props.syncCurrentIdOnInternalNavigation,
        currentId: props.currentIdAttribute,
        currentSecondaryId: props.currentSecondaryIdAttribute,
        shouldNavigate: props.shouldNavigateAttribute,
        fireNavigated,
        fireFailed
    });

    const { activeGroupId, focusKey, token } = nav;

    // Paged mode: the focus target may live on a page that isn't mounted, so
    // switch to it on each navigation. Continuous mode keeps all pages mounted,
    // so DocumentViewer's focus effect handles scrolling without a page switch.
    useEffect(() => {
        if (scrollMode !== "paged" || !focusKey) {
            return;
        }
        const focusBox = boxIndex.boxes.find(b => b.key === focusKey);
        if (focusBox) {
            setCurrentPage(focusBox.page);
        }
        // Re-run on every navigation (token), not on incidental currentPage changes.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, scrollMode]);

    const handleLoaded = useCallback(() => executeAction(onDocumentLoaded), [onDocumentLoaded]);
    const handleLoadError = useCallback(
        (error: Error) => {
            warn("Document failed to load:", error.message);
            executeAction(onDocumentLoadError);
        },
        [onDocumentLoadError]
    );

    // Boxes only respond to clicks when an On box click action is configured.
    const interactive = !!onBoxClick;
    const handleBoxClick = useCallback(
        (box: Box) => {
            if (!onBoxClick) {
                return;
            }
            executeAction(onBoxClick.get(box.item));
        },
        [onBoxClick]
    );

    // Download the current source. Blob for bytes, direct href for a URL source.
    const canDownload = source.status === "ready";
    const handleDownload = useCallback(() => {
        if (source.status !== "ready") {
            return;
        }
        const file = source.file;
        const anchor = document.createElement("a");
        let objectUrl: string | undefined;
        if (typeof file === "string") {
            anchor.href = file;
        } else {
            // Cast: TS's DOM lib narrows BlobPart to ArrayBuffer-backed views, but
            // our bytes are a plain Uint8Array which Blob accepts fine at runtime.
            objectUrl = URL.createObjectURL(new Blob([file.data as BlobPart], { type: "application/pdf" }));
            anchor.href = objectUrl;
        }
        anchor.download = "document.pdf";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        if (objectUrl) {
            URL.revokeObjectURL(objectUrl);
        }
    }, [source]);

    const defaultColor = props.highlightColor || "#ffd54a";
    const activeColor = props.activeHighlightColor || "#ff9800";
    const focusColor = props.focusHighlightColor || "#e53935";
    // highlightOpacity arrives as a Big; fall back to 0.35 and clamp to 0–1.
    const rawOpacity = toNumber(props.highlightOpacity);
    const opacity = Number.isFinite(rawOpacity) ? Math.max(0, Math.min(1, rawOpacity)) : 0.35;

    const renderOverlay = useCallback(
        (pageNumber: number): ReactElement | null => {
            const pageBoxes = boxIndex.boxesByPage.get(pageNumber);
            // TEMP DEBUG (remove before shipping): overlay lookup per rendered page.
            // If a page renders 0 boxes but you expected some, the box's Page value
            // doesn't match the rendered page number (e.g. 0-based vs 1-based).
            // eslint-disable-next-line no-console
            console.info(`[PDFViewer] overlay page ${pageNumber}: ${pageBoxes?.length ?? 0} box(es).`);
            if (!pageBoxes || pageBoxes.length === 0) {
                return null;
            }
            return (
                <BoxOverlay
                    boxes={pageBoxes}
                    defaultColor={defaultColor}
                    opacity={opacity}
                    activeColor={activeColor}
                    focusColor={focusColor}
                    animationDurationMs={animationDurationMs}
                    rotate={rotation}
                    activeGroupId={activeGroupId}
                    focusKey={focusKey}
                    token={token}
                    interactive={interactive}
                    onBoxClick={handleBoxClick}
                />
            );
        },
        [
            boxIndex,
            defaultColor,
            opacity,
            activeColor,
            focusColor,
            animationDurationMs,
            rotation,
            activeGroupId,
            focusKey,
            token,
            interactive,
            handleBoxClick
        ]
    );

    const ready = source.status === "ready";
    const navigatorVisible = props.showBoxNavigator && ready && boxIndex.status === "available" && nav.total > 0;
    const viewerControlsVisible =
        ready &&
        (props.showPageControls ||
            props.showZoomControls ||
            props.showRotateControl ||
            (props.showDownload && canDownload));
    const toolbarVisible = props.showToolbar && (viewerControlsVisible || navigatorVisible);

    const zoomPercent = useMemo(() => Math.round(scale * 100), [scale]);

    return (
        <div className={classNames("pdfviewer-widget", className)} style={style} tabIndex={tabIndex}>
            {toolbarVisible && (
                <div className="pdfviewer-toolbar" role="toolbar" aria-label="PDF viewer toolbar">
                    {viewerControlsVisible && (
                        <ViewerControls
                            showPageControls={props.showPageControls}
                            showZoomControls={props.showZoomControls}
                            showRotateControl={props.showRotateControl}
                            showDownload={props.showDownload}
                            currentPage={currentPage}
                            numPages={numPages}
                            onPageChange={handlePageChange}
                            zoomPercent={zoomPercent}
                            canZoomIn={canZoomIn}
                            canZoomOut={canZoomOut}
                            onZoomIn={zoomIn}
                            onZoomOut={zoomOut}
                            onRotate={rotate}
                            onDownload={canDownload ? handleDownload : undefined}
                        />
                    )}
                    {navigatorVisible && <Navigator nav={nav} showCounter={props.showBoxCounter} />}
                </div>
            )}
            {source.status === "loading" && <div className="pdfviewer-status">Loading…</div>}
            {source.status === "empty" && <div className="pdfviewer-status">No PDF selected.</div>}
            {source.status === "error" && (
                <div className="pdfviewer-status pdfviewer-status-error">
                    Could not load the document: {source.error.message}
                </div>
            )}
            {ready && (
                <DocumentViewer
                    file={source.file}
                    onLoaded={handleLoaded}
                    onLoadError={handleLoadError}
                    renderOverlay={renderOverlay}
                    focusKey={focusKey}
                    focusToken={token}
                    scale={scale}
                    rotate={rotation}
                    renderTextLayer={props.showTextLayer}
                    scrollMode={scrollMode}
                    currentPage={currentPage}
                    onNumPages={handleNumPages}
                    onVisiblePageChange={handleVisiblePageChange}
                />
            )}
        </div>
    );
}
