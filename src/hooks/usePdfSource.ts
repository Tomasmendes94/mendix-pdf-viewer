import { useEffect, useState } from "react";
import { ValueStatus } from "mendix";
import { PDFViewerContainerProps } from "../../typings/PDFViewerProps";
import { getDocumentUrl } from "../utils/mx";
import { warnOnce } from "../utils/logger";

/** What we hand to react-pdf's <Document file> prop. */
export type PdfFile = string | { data: Uint8Array };

export type PdfSourceState =
    | { status: "loading" }
    /** Nothing to show yet: no source configured, empty list, empty attribute. */
    | { status: "empty" }
    | { status: "error"; error: Error }
    | { status: "ready"; file: PdfFile };

function decodeBase64(input: string): Uint8Array {
    const trimmed = input.trim();
    // Tolerate a data:application/pdf;base64, prefix.
    const commaIndex = trimmed.indexOf(",");
    const raw = trimmed.startsWith("data:") && commaIndex >= 0 ? trimmed.slice(commaIndex + 1) : trimmed;
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

/**
 * Resolves the configured document source into a value react-pdf can render.
 *
 * - fileDocument: build a same-origin download URL from the object GUID and
 *   fetch it with `credentials: "include"` so the Mendix session cookie is sent,
 *   then hand the bytes to react-pdf (clean error handling for 403/404).
 * - base64: decode the string (tolerating a data: prefix) to a Uint8Array.
 * - url: pass the string through as-is.
 */
export function usePdfSource(props: PDFViewerContainerProps): PdfSourceState {
    const { sourceType, fileSource, changedDateAttribute, base64Attribute, urlAttribute } = props;

    const [state, setState] = useState<PdfSourceState>({ status: "loading" });

    // --- Derive stable primitives so the effect only re-runs on real changes. ---

    // fileDocument
    const fileStatus = fileSource?.status;
    const fileItem =
        sourceType === "fileDocument" && fileSource?.status === ValueStatus.Available
            ? fileSource.items?.[0]
            : undefined;
    const fileGuid = fileItem?.id;
    const fileCount = fileSource?.items?.length ?? 0;
    const changedValue = fileItem && changedDateAttribute ? changedDateAttribute.get(fileItem).value : undefined;
    const changedMillis = changedValue ? changedValue.getTime() : 0;

    // base64
    const base64Status = base64Attribute?.status;
    const base64Value =
        sourceType === "base64" && base64Attribute?.status === ValueStatus.Available
            ? base64Attribute.value
            : undefined;

    // url
    const urlStatus = urlAttribute?.status;
    const urlValue =
        sourceType === "url" && urlAttribute?.status === ValueStatus.Available ? urlAttribute.value : undefined;

    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();

        async function resolve(): Promise<void> {
            if (sourceType === "fileDocument") {
                if (!fileSource || fileStatus === ValueStatus.Loading) {
                    setState({ status: "loading" });
                    return;
                }
                if (fileStatus !== ValueStatus.Available) {
                    setState({ status: "empty" });
                    return;
                }
                if (!fileItem || !fileGuid) {
                    setState({ status: "empty" });
                    return;
                }
                if (fileCount > 1) {
                    warnOnce(
                        `multi-file-${fileGuid}`,
                        `File source returned ${fileCount} objects; using the first (guid ${fileGuid}).`
                    );
                }
                try {
                    const url = getDocumentUrl(fileGuid, changedMillis);
                    const response = await fetch(url, {
                        credentials: "include",
                        signal: controller.signal
                    });
                    if (!response.ok) {
                        throw new Error(`Document request failed with HTTP ${response.status}`);
                    }
                    const buffer = await response.arrayBuffer();
                    if (cancelled) {
                        return;
                    }
                    setState({ status: "ready", file: { data: new Uint8Array(buffer) } });
                } catch (error) {
                    if (cancelled || (error instanceof DOMException && error.name === "AbortError")) {
                        return;
                    }
                    setState({ status: "error", error: error instanceof Error ? error : new Error(String(error)) });
                }
                return;
            }

            if (sourceType === "base64") {
                if (base64Status === ValueStatus.Loading) {
                    setState({ status: "loading" });
                    return;
                }
                if (!base64Value) {
                    setState({ status: "empty" });
                    return;
                }
                try {
                    const data = decodeBase64(base64Value);
                    setState({ status: "ready", file: { data } });
                } catch (error) {
                    setState({
                        status: "error",
                        error: error instanceof Error ? error : new Error("Invalid base64 string")
                    });
                }
                return;
            }

            // sourceType === "url"
            if (urlStatus === ValueStatus.Loading) {
                setState({ status: "loading" });
                return;
            }
            if (!urlValue) {
                setState({ status: "empty" });
                return;
            }
            setState({ status: "ready", file: urlValue });
        }

        // resolve() handles its own errors, so the promise never rejects.
        resolve();

        return () => {
            cancelled = true;
            controller.abort();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [sourceType, fileStatus, fileGuid, fileCount, changedMillis, base64Status, base64Value, urlStatus, urlValue]);

    return state;
}
