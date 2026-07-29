import { ChangeEvent, FormEvent, ReactElement, createElement, useEffect, useState } from "react";

export interface ViewerControlsProps {
    showPageControls: boolean;
    showZoomControls: boolean;
    showRotateControl: boolean;
    showDownload: boolean;

    currentPage: number;
    numPages: number;
    onPageChange: (page: number) => void;

    /** Current zoom as a percentage (e.g. 100 for 1×). */
    zoomPercent: number;
    canZoomIn: boolean;
    canZoomOut: boolean;
    onZoomIn: () => void;
    onZoomOut: () => void;

    onRotate: () => void;

    /** Present only when a download is possible for the current source. */
    onDownload?: () => void;
}

/**
 * Generic viewer chrome: page navigation, zoom, rotate and download. Each block
 * is independently toggleable; the box navigator is a separate component.
 */
export function ViewerControls({
    showPageControls,
    showZoomControls,
    showRotateControl,
    showDownload,
    currentPage,
    numPages,
    onPageChange,
    zoomPercent,
    canZoomIn,
    canZoomOut,
    onZoomIn,
    onZoomOut,
    onRotate,
    onDownload
}: ViewerControlsProps): ReactElement {
    // Local edit buffer for the page input so typing doesn't fight the counter.
    const [pageInput, setPageInput] = useState(String(currentPage));
    useEffect(() => {
        setPageInput(String(currentPage));
    }, [currentPage]);

    const commitPage = (): void => {
        const parsed = Number.parseInt(pageInput, 10);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= numPages) {
            onPageChange(parsed);
        } else {
            setPageInput(String(currentPage));
        }
    };

    const onPageSubmit = (e: FormEvent): void => {
        e.preventDefault();
        commitPage();
    };

    const onPageInputChange = (e: ChangeEvent<HTMLInputElement>): void => setPageInput(e.target.value);

    return (
        <div className="pdfviewer-controls">
            {showPageControls && numPages > 0 && (
                <div className="pdfviewer-control-group">
                    <button
                        type="button"
                        className="pdfviewer-nav-btn"
                        aria-label="Previous page"
                        disabled={currentPage <= 1}
                        onClick={() => onPageChange(currentPage - 1)}
                    >
                        {"‹"}
                    </button>
                    <form className="pdfviewer-page-form" onSubmit={onPageSubmit}>
                        <input
                            className="pdfviewer-page-input"
                            type="text"
                            inputMode="numeric"
                            aria-label="Page number"
                            value={pageInput}
                            onChange={onPageInputChange}
                            onBlur={commitPage}
                        />
                        <span className="pdfviewer-page-total">/ {numPages}</span>
                    </form>
                    <button
                        type="button"
                        className="pdfviewer-nav-btn"
                        aria-label="Next page"
                        disabled={currentPage >= numPages}
                        onClick={() => onPageChange(currentPage + 1)}
                    >
                        {"›"}
                    </button>
                </div>
            )}

            {showZoomControls && (
                <div className="pdfviewer-control-group">
                    <button
                        type="button"
                        className="pdfviewer-nav-btn"
                        aria-label="Zoom out"
                        disabled={!canZoomOut}
                        onClick={onZoomOut}
                    >
                        {"−"}
                    </button>
                    <span className="pdfviewer-zoom-value" aria-live="polite">
                        {zoomPercent}%
                    </span>
                    <button
                        type="button"
                        className="pdfviewer-nav-btn"
                        aria-label="Zoom in"
                        disabled={!canZoomIn}
                        onClick={onZoomIn}
                    >
                        {"+"}
                    </button>
                </div>
            )}

            {showRotateControl && (
                <button type="button" className="pdfviewer-nav-btn" aria-label="Rotate 90 degrees" onClick={onRotate}>
                    {"⟳"}
                </button>
            )}

            {showDownload && onDownload && (
                <button type="button" className="pdfviewer-nav-btn" aria-label="Download document" onClick={onDownload}>
                    {"⭳"}
                </button>
            )}
        </div>
    );
}
