import { pdfjs } from "react-pdf";
// See rollup.config.mjs: this import is rewritten to the emitted asset URL,
// e.g. "widgets/tomasmendes/pdfviewer/assets/<hash>.mjs". Same-origin, CSP-safe,
// and the worker version always matches the pdfjs-dist bundled by react-pdf.
import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs";

let configured = false;

/**
 * Point pdf.js at its worker. Idempotent — safe to call from every widget
 * instance; only the first call has an effect.
 */
export function ensurePdfWorker(): void {
    if (configured) {
        return;
    }
    pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;
    configured = true;
}
