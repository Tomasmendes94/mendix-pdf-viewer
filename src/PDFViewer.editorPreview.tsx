import { CSSProperties, ReactElement, createElement } from "react";
import { PDFViewerPreviewProps } from "../typings/PDFViewerProps";

const chip: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    height: 20,
    padding: "0 8px",
    borderRadius: 4,
    border: "1px solid #c3c7cf",
    background: "#fff",
    fontSize: 11,
    color: "#2b2f38"
};

/**
 * Design-time canvas preview. Not a live render (Studio Pro has no PDF or data),
 * but it reflects the toolbar toggles and shows a mock page with a highlight so
 * the widget reads as what it is on the page.
 */
export function preview(props: PDFViewerPreviewProps): ReactElement {
    const highlightColor = props.activeHighlightColor || "#ff9800";

    return (
        <div
            style={{
                display: "flex",
                flexDirection: "column",
                border: "1px solid #ced0d3",
                borderRadius: 4,
                overflow: "hidden",
                minHeight: 200,
                background: "#f8f8f8",
                color: "#6c7180",
                fontFamily: "sans-serif"
            }}
        >
            {props.showToolbar && (
                <div
                    style={{
                        display: "flex",
                        flexWrap: "wrap",
                        alignItems: "center",
                        gap: 6,
                        padding: "6px 10px",
                        background: "#f4f5f7",
                        borderBottom: "1px solid #d5d8de"
                    }}
                >
                    {props.showPageControls && <span style={chip}>‹ 1 / 3 ›</span>}
                    {props.showZoomControls && <span style={chip}>− 100% +</span>}
                    {props.showRotateControl && <span style={chip}>⟳</span>}
                    {props.showDownload && <span style={chip}>⭳</span>}
                    {props.showBoxNavigator && <span style={chip}>Highlight 1 of 3</span>}
                </div>
            )}
            <div
                style={{
                    flex: "1 1 auto",
                    display: "flex",
                    justifyContent: "center",
                    padding: 16,
                    background: "#525659"
                }}
            >
                <div
                    style={{
                        position: "relative",
                        width: 150,
                        height: 190,
                        background: "#fff",
                        boxShadow: "0 1px 4px rgba(0,0,0,0.35)"
                    }}
                >
                    <div
                        style={{
                            position: "absolute",
                            left: "18%",
                            top: "26%",
                            width: "55%",
                            height: "14%",
                            background: highlightColor,
                            opacity: 0.5,
                            borderRadius: 2
                        }}
                    />
                    <div style={{ position: "absolute", bottom: 8, width: "100%", textAlign: "center", fontSize: 10 }}>
                        PDF Viewer
                    </div>
                </div>
            </div>
        </div>
    );
}

export function getPreviewCss(): string {
    return require("./ui/PDFViewer.scss");
}
