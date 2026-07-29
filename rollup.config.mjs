/* eslint-disable @typescript-eslint/explicit-function-return-type */
/*
 * Custom Rollup config that EXTENDS the default one produced by
 * @mendix/pluggable-widgets-tools. The tool detects this file (see
 * configs/rollup.config.mjs, "existingConfigPath") and calls us with the
 * default config array in `args.configDefaultConfig`.
 *
 * Why this file exists: pdf.js runs its parser in a Web Worker and needs
 * `pdfjs.GlobalWorkerOptions.workerSrc` pointed at a URL the browser can fetch.
 * In Mendix, widget assets are served from `/widgets/<package>/<widget>/...`,
 * NOT the app root, so a relative path or `import.meta.url` (which Rollup can't
 * resolve correctly in the AMD output) breaks in production, and a CDN URL is
 * usually blocked by corporate CSP.
 *
 * The tool already ships a `url` asset plugin (rollup-plugin-assets) that emits
 * a hashed file into the widget's `assets/` folder and returns a web-root
 * relative path of the exact form Mendix serves. We reuse it for the pdf.js
 * worker: `import workerSrc from "pdfjs-dist/build/pdf.worker.min.mjs"` then
 * resolves to e.g. "widgets/tomasmendes/pdfviewer/assets/<hash>.mjs". Same origin
 * (CSP-safe), no path guessing, worker runs off the main thread.
 */
import { join } from "node:path";
import url from "@mendix/pluggable-widgets-tools/configs/rollup-plugin-assets.mjs";
import { sourcePath, widgetName, widgetPackage } from "@mendix/pluggable-widgets-tools/configs/shared.mjs";

export default async args => {
    const configs = args.configDefaultConfig;

    const outDir = join(sourcePath, "dist", "tmp", "widgets");
    const outWidgetDir = join(widgetPackage.replace(/\./g, "/"), widgetName.toLowerCase());
    const outAssetsDir = join(outWidgetDir, "assets");

    const makeWorkerAssetPlugin = () =>
        url({
            include: ["**/pdf.worker.min.mjs"],
            limit: 0, // always emit as a file, never inline as a data URI
            publicPath: `${join("widgets", outAssetsDir)}/`,
            destDir: join(outDir, outWidgetDir, "assets")
        });

    for (const config of configs) {
        const format = config.output && config.output.format;
        // Only the client bundles ("amd" is what Mendix loads at runtime, "es"
        // is the sibling ESM build). Skip the preview/editorConfig (commonjs).
        if (format === "amd" || format === "es" || format === "esm") {
            // Unshift so this load hook runs before node-resolve/commonjs try to
            // pull the ~1 MB worker in as a JS module.
            config.plugins.unshift(makeWorkerAssetPlugin());
        }
    }

    return configs;
};
