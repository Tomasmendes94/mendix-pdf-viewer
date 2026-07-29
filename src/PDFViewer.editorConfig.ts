import { hidePropertyIn } from "@mendix/pluggable-widgets-tools";
import { PDFViewerPreviewProps } from "../typings/PDFViewerProps";

export type Platform = "web" | "desktop";

export type Properties = PropertyGroup[];

type PropertyGroup = {
    caption: string;
    propertyGroups?: PropertyGroup[];
    properties?: Property[];
};

type Property = {
    key: string;
    caption: string;
    description?: string;
    objectHeaders?: string[];
    objects?: ObjectProperties[];
    properties?: Properties[];
};

type ObjectProperties = {
    properties: PropertyGroup[];
    captions?: string[];
};

export type Problem = {
    property?: string;
    severity?: "error" | "warning" | "deprecation";
    message: string;
    studioMessage?: string;
    url?: string;
    studioUrl?: string;
};

export function getProperties(values: PDFViewerPreviewProps, defaultProperties: Properties): Properties {
    // Only show the source properties that match the selected source type.
    if (values.sourceType !== "fileDocument") {
        hidePropertyIn(defaultProperties, values, "fileSource");
        hidePropertyIn(defaultProperties, values, "changedDateAttribute");
    }
    if (values.sourceType !== "base64") {
        hidePropertyIn(defaultProperties, values, "base64Attribute");
    }
    if (values.sourceType !== "url") {
        hidePropertyIn(defaultProperties, values, "urlAttribute");
    }

    // When the toolbar is off, none of its sub-toggles do anything, so hide them.
    if (!values.showToolbar) {
        for (const key of [
            "showPageControls",
            "showZoomControls",
            "showRotateControl",
            "showDownload",
            "showBoxNavigator",
            "showBoxCounter",
            "showBoxList"
        ] as const) {
            hidePropertyIn(defaultProperties, values, key);
        }
    }

    // The zoom bounds only constrain the interactive zoom buttons. defaultZoom
    // still applies as the fixed render scale, so it stays visible.
    if (!values.showToolbar || !values.showZoomControls) {
        hidePropertyIn(defaultProperties, values, "minZoom");
        hidePropertyIn(defaultProperties, values, "maxZoom");
    }

    // The counter and list live inside the navigator; hide them when it is off.
    if (values.showToolbar && !values.showBoxNavigator) {
        hidePropertyIn(defaultProperties, values, "showBoxCounter");
        hidePropertyIn(defaultProperties, values, "showBoxList");
    }

    // NOTE: spec §8 also asks that showSearch be forced off when showTextLayer is
    // false. In-document search is not part of the shipped feature set (see the
    // Phase 5 scope decision), so there is no showSearch property to hide here.

    return defaultProperties;
}

export function check(values: PDFViewerPreviewProps): Problem[] {
    const errors: Problem[] = [];

    if (values.sourceType === "fileDocument" && !values.fileSource) {
        errors.push({
            property: "fileSource",
            severity: "error",
            message: "No PDF source selected: choose a data source that returns the File document to display."
        });
    }
    if (values.sourceType === "base64" && !values.base64Attribute) {
        errors.push({
            property: "base64Attribute",
            severity: "error",
            message: "No PDF source selected: choose the String attribute that holds the base64-encoded PDF."
        });
    }
    if (values.sourceType === "url" && !values.urlAttribute) {
        errors.push({
            property: "urlAttribute",
            severity: "error",
            message: "No PDF source selected: choose the String attribute that holds the PDF URL."
        });
    }

    return errors;
}
