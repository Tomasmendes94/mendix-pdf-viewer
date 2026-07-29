/**
 * The pdf.js worker is not JavaScript we import for its exports — the custom
 * Rollup config (see rollup.config.mjs) intercepts this import and turns it into
 * a URL string pointing at the emitted asset. Declare it as a string module so
 * TypeScript is happy under `strict`.
 */
declare module "pdfjs-dist/build/pdf.worker.min.mjs" {
    const workerSrc: string;
    export default workerSrc;
}

/**
 * react-pdf ships plain .css files for its text and annotation layers. Allow
 * importing them for their side effect (they are injected by postcss at build).
 */
declare module "react-pdf/dist/Page/TextLayer.css";
declare module "react-pdf/dist/Page/AnnotationLayer.css";
