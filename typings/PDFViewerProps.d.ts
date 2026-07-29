/**
 * This file was generated from PDFViewer.xml
 * WARNING: All changes made to this file will be overwritten
 * @author Mendix Widgets Framework Team
 */
import { CSSProperties } from "react";
import { ActionValue, EditableValue, ListValue, ListActionValue, ListAttributeValue } from "mendix";
import { Big } from "big.js";

export type SourceTypeEnum = "fileDocument" | "base64" | "url";

export type ScrollModeEnum = "continuous" | "paged";

export type CoordinateOriginEnum = "topLeft" | "bottomLeft";

export type CoordinateScaleEnum = "percent0to100" | "fraction0to1";

export interface PDFViewerContainerProps {
    name: string;
    class: string;
    style?: CSSProperties;
    tabIndex?: number;
    sourceType: SourceTypeEnum;
    fileSource?: ListValue;
    changedDateAttribute?: ListAttributeValue<Date>;
    base64Attribute?: EditableValue<string>;
    urlAttribute?: EditableValue<string>;
    boxes?: ListValue;
    boxIdAttribute?: ListAttributeValue<Big | string>;
    boxSecondaryIdAttribute?: ListAttributeValue<Big | string>;
    boxPageAttribute?: ListAttributeValue<Big>;
    boxX0Attribute?: ListAttributeValue<Big>;
    boxY0Attribute?: ListAttributeValue<Big>;
    boxWidthAttribute?: ListAttributeValue<Big>;
    boxHeightAttribute?: ListAttributeValue<Big>;
    boxLabelAttribute?: ListAttributeValue<string>;
    boxColorAttribute?: ListAttributeValue<string>;
    currentIdAttribute?: EditableValue<Big | string>;
    currentSecondaryIdAttribute?: EditableValue<Big | string>;
    shouldNavigateAttribute?: EditableValue<boolean>;
    onBoxClick?: ListActionValue;
    onBoxNavigated?: ActionValue;
    onNavigationFailed?: ActionValue;
    onDocumentLoaded?: ActionValue;
    onDocumentLoadError?: ActionValue;
    showToolbar: boolean;
    showPageControls: boolean;
    showZoomControls: boolean;
    showRotateControl: boolean;
    showDownload: boolean;
    showTextLayer: boolean;
    scrollMode: ScrollModeEnum;
    defaultZoom: Big;
    minZoom: Big;
    maxZoom: Big;
    coordinateOrigin: CoordinateOriginEnum;
    coordinateScale: CoordinateScaleEnum;
    highlightColor: string;
    highlightOpacity: Big;
    activeHighlightColor: string;
    focusHighlightColor: string;
    showBoxNavigator: boolean;
    showBoxCounter: boolean;
    showBoxList: boolean;
    navigatorWrapAround: boolean;
    focusFirstWhenSecondaryUnmatched: boolean;
    syncCurrentIdOnInternalNavigation: boolean;
    animationDurationMs: number;
    activeHighlightTimeoutMs: number;
}

export interface PDFViewerPreviewProps {
    /**
     * @deprecated Deprecated since version 9.18.0. Please use class property instead.
     */
    className: string;
    class: string;
    style: string;
    styleObject?: CSSProperties;
    readOnly: boolean;
    renderMode: "design" | "xray" | "structure";
    translate: (text: string) => string;
    sourceType: SourceTypeEnum;
    fileSource: {} | { caption: string } | { type: string } | null;
    changedDateAttribute: string;
    base64Attribute: string;
    urlAttribute: string;
    boxes: {} | { caption: string } | { type: string } | null;
    boxIdAttribute: string;
    boxSecondaryIdAttribute: string;
    boxPageAttribute: string;
    boxX0Attribute: string;
    boxY0Attribute: string;
    boxWidthAttribute: string;
    boxHeightAttribute: string;
    boxLabelAttribute: string;
    boxColorAttribute: string;
    currentIdAttribute: string;
    currentSecondaryIdAttribute: string;
    shouldNavigateAttribute: string;
    onBoxClick: {} | null;
    onBoxNavigated: {} | null;
    onNavigationFailed: {} | null;
    onDocumentLoaded: {} | null;
    onDocumentLoadError: {} | null;
    showToolbar: boolean;
    showPageControls: boolean;
    showZoomControls: boolean;
    showRotateControl: boolean;
    showDownload: boolean;
    showTextLayer: boolean;
    scrollMode: ScrollModeEnum;
    defaultZoom: number | null;
    minZoom: number | null;
    maxZoom: number | null;
    coordinateOrigin: CoordinateOriginEnum;
    coordinateScale: CoordinateScaleEnum;
    highlightColor: string;
    highlightOpacity: number | null;
    activeHighlightColor: string;
    focusHighlightColor: string;
    showBoxNavigator: boolean;
    showBoxCounter: boolean;
    showBoxList: boolean;
    navigatorWrapAround: boolean;
    focusFirstWhenSecondaryUnmatched: boolean;
    syncCurrentIdOnInternalNavigation: boolean;
    animationDurationMs: number | null;
    activeHighlightTimeoutMs: number | null;
}
