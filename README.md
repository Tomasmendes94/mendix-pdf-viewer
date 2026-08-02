# PDF Viewer (tomasmendes.PDFViewer)

A Mendix pluggable widget that renders a PDF with [react-pdf](https://github.com/wojtekmaj/react-pdf)
(MIT, wrapping Mozilla's `pdf.js`) and draws configurable highlight rectangles over it, with a
navigator for stepping between highlights and a handshake for driving navigation from your own
microflows/nanoflows.

- **Rendering:** continuous or paged scroll, zoom, rotate (highlights rotate with the page),
  selectable text layer, download.
- **Highlights:** percentage-positioned boxes grouped by a primary id, with a flash-and-focus
  navigation model (see [Highlight identity](#highlight-identity-primary-vs-secondary-id)).
- **External control:** point three attributes at the widget and flip a flag to navigate from logic.

## Requirements

- Built with `@mendix/pluggable-widgets-tools` **10.x** (Mendix 10 client API). Runs in Studio Pro
  **11.x** via backward compatibility (developed against 11.12.1).
- Bundles `react-pdf` 10.4.1 and `pdfjs-dist` 5.4.296. **Do not** substitute `@react-pdf-viewer/*` —
  it is commercially licensed; this widget deliberately uses the MIT `react-pdf`.

---

## Document source

Set **Source type** (Document source group) to one of three options. Only the properties for the
selected type are shown in Studio Pro (enforced in `editorConfig.ts`).

### File document (recommended, default)

Point **File source** at a data source that returns **exactly one** `System.FileDocument` (or a
specialization). Optionally set **Changed date** (a DateTime attribute on the same source) to
cache-bust the download when the file is replaced.

At runtime the widget takes the object GUID, builds a same-origin download URL
(`mx.data.getDocumentUrl(guid, changedDateMillis)` when available, otherwise the documented
`/file?guid=…&changedDate=…` fallback), and fetches it with `credentials: "include"` so the Mendix
session cookie is sent. The bytes — not a URL string — are handed to react-pdf, which gives clean
error handling for 403/404 and avoids surprises with pdf.js's own request configuration.

Handled: empty list (shows "No PDF selected"), more than one item (uses the first, logs one warning),
and a failed fetch (shows the error state, fires **On document load error**).

### Base64 string

Point **Base64 attribute** at a String attribute holding the PDF as base64. A
`data:application/pdf;base64,` prefix is tolerated. See [Known limitations](#known-limitations) for why
this suits small documents only.

### URL

Point **URL attribute** at a String attribute holding a URL. It is passed to react-pdf as-is — an
escape hatch for externally-hosted documents. Cross-origin URLs are subject to the browser's CORS and
your app's CSP.

---

## Highlight boxes

Point the **Boxes** data source at the list of highlights, then map its attributes (all scoped to the
Boxes source so Studio Pro only offers attributes of the right entity):

| Property | Type | Notes |
|---|---|---|
| Primary id | Integer / Long / String | **Group id.** Not unique — several boxes may share one. |
| Secondary id | Integer / Long / String | Disambiguates within a group. `(primary, secondary)` is the unique key. |
| Page | Integer / Long | 1-based page number. |
| X (left) | Decimal | Left edge, in the configured coordinate scale. |
| Y (top edge) | Decimal | Top edge, in the configured scale and origin. |
| Width | Decimal | In the configured scale. |
| Height | Decimal | In the configured scale. |
| Label *(optional)* | String | Tooltip + navigator list text. |
| Color *(optional)* | String | Per-box CSS colour override for the idle state. |

Invalid boxes are skipped (not the whole list): a missing primary id, a non-integer or `< 1` page,
non-numeric geometry, non-positive size, or geometry that falls entirely outside the page after
clamping. Each is logged **once** via the deduping logger, so a bad data source doesn't spam the
console.

### Coordinate contract

- Box values are **percentages of the rendered page's width** (X, Width) **and height** (Y, Height).
- **Coordinate scale** (Advanced → Coordinates): `Percent (0–100)` (default) or `Fraction (0–1)`.
  Fractions are multiplied by 100 internally.
- **Coordinate origin** (Advanced → Coordinates): `Top-left` (default) or `Bottom-left` (PDF-native).
  With bottom-left, the CSS top is computed as `100 − Y`.
- The scale is **never auto-detected** — silent magic here produces boxes that look right in testing
  and are wrong in production. Choose it explicitly.

Because everything is percentage-based, boxes stay correct across zoom, resize and responsive layout
with **no recalculation**. Under rotation the box geometry is transformed to match the page.

#### Worked example

Take this incoming box on page 2:

```json
{ "id": 1, "secondaryId": "a7f3", "page": 2, "x0": 28.22, "y0": 34.68, "width": 41.53, "height": 36.9 }
```

With the defaults (**Percent (0–100)**, **Top-left**) it renders on page 2 as:

```
left: 28.22%   top: 34.68%   width: 41.53%   height: 36.9%
```

i.e. its left edge sits 28.22 % across the page, its top edge 34.68 % down, and it spans 41.53 % of
the width and 36.9 % of the height. The bottom edge lands at `34.68 + 36.9 = 71.58 %`.

Two changes to the same numbers:

- **Fraction (0–1) scale** — supply `x0: 0.2822, y0: 0.3468, width: 0.4153, height: 0.369`. Identical
  result.
- **Bottom-left origin** — if `y0 = 34.68` is measured from the page bottom, the CSS top becomes
  `100 − 34.68 = 65.32 %` (the box's top edge is 65.32 % down from the top). Width, height and left are
  unchanged.

### Interaction

Boxes are non-interactive by default (`pointer-events: none`, so the text layer underneath stays
selectable). Configuring the **On box click** action makes boxes clickable; the action runs in that
box's object context.

---

## Highlight identity: primary vs. secondary id

This is the core model — read it before wiring up navigation.

- **Primary id = a logical group.** Several boxes, possibly on different pages, can share one primary
  id. The navigator steps through *groups*, so 11 boxes with 5 distinct primary ids show as 5
  positions ("Highlight 3 of 5").
- **Secondary id = disambiguation within a group.** The pair `(primary, secondary)` is the unique key
  for a single box.

Every navigation resolves to **two effects on two different sets of boxes** — this is deliberate, and
the reason the model has two ids:

1. **The active set** — *every* box sharing the target primary id. All of them take the active styling
   and play the flash pulse, however many there are and whichever pages they sit on. A member on a
   page you haven't scrolled to yet plays its pulse when that page mounts, and keeps the active styling
   until the set is replaced.
2. **The focus target** — *exactly one* box out of that set. Only this box gets page navigation,
   scroll-into-view, keyboard focus, and `aria-current="location"`.

How the focus target is chosen depends on where the navigation came from:

- **Internally** (the navigator's previous/next arrows) there is no secondary id to work with, so the
  focus target is the **first member of the group in document order** (page, then top, then left).
- **Externally** (the handshake below) the focus target is the member whose **secondary id matches**.

The focus target is a member of the active set *and* visually distinct — a stronger outline, not a
different fill — so the group still reads as one unit.

> **Id comparison.** Mendix delivers Integer/Long/Decimal attributes as `Big` objects and String
> attributes as strings, so `1` and `Big(1)` are not `===`-equal. Every id comparison in this widget
> routes through a single `normalizeId()` helper (trims whitespace, does **not** lowercase — the
> secondary id may be case-significant). When wiring up **Current id** / **Primary id** etc., match
> the attribute types so values round-trip cleanly.

---

## Controlling navigation from outside the widget

Three editable attributes in the **External control** group let a microflow/nanoflow drive the viewer:

- **Current id** — the primary id (group) to navigate to. Match the Primary id type.
- **Current secondary id** — the secondary id of the box to focus. Match the Secondary id type.
- **Should navigate** — a Boolean flag; setting it `true` triggers one navigation.

### The handshake

When **Should navigate** turns `true` (and all three attributes are available and the flag is not
read-only), the widget:

1. **Builds the active set** — every box whose primary id equals **Current id**; all flash.
2. **Picks the focus target** — the member whose secondary id equals **Current secondary id**; scroll,
   page switch and keyboard focus apply to that box only.
3. Fires **On box navigated**.
4. Writes **Should navigate** back to `false`.

### Sample microflow

Typical trigger: a user picks a search result / table row that carries a box's ids. A microflow (on a
button, or a data-grid row click) does:

1. **Change** your context/state object: set `CurrentId = <the group's primary id>`,
   `CurrentSecondaryId = <the box's secondary id>`, `ShouldNavigate = true`.
2. **Commit** (with events) or otherwise refresh that object so the widget's attributes update.

That's the whole caller side — no "reset the flag" step. The widget performs the navigation, fires
**On box navigated**, and sets `ShouldNavigate` back to `false` itself. A nanoflow works identically.

### Edge cases (all handled, none throw)

| Situation | Behaviour |
|---|---|
| Primary id matches nothing | No active set, no focus. Fires **On navigation failed**. Flag still reset to `false` (so the next request isn't swallowed). |
| Primary matches, secondary matches no member | Whole active set still flashes. Focus depends on **Focus first when secondary unmatched** (default true → focus first member; false → flash only). Fires **On navigation failed**, resets the flag. |
| Secondary id empty / unavailable | Treated as "matches no member" (not a wildcard). |
| Secondary matches more than one member | Uses the first in document order, logs one warning naming both ids. |
| Attributes are read-only | Navigation still runs; the `false` write-back is skipped with one warning. |
| Boxes still loading when the flag arrives | The request is queued and runs once the boxes load. The flag is not reset until it actually runs. |

> **Write-back on internal navigation.** With **Write ids back on internal navigation** (default on),
> when the user navigates via the widget's own UI, *both* ids are written back — the primary from the
> group and the secondary from the box that actually received focus — so the two attributes always
> describe the same box.

> **Loop guard.** The `false` write-back re-renders the widget and re-runs the effect that watches the
> flag. The widget remembers the last handled `(primary, secondary, flag)` triple and bails on a
> duplicate — this is what prevents an infinite navigation loop. The triple (not just the primary)
> matters: `(4, "a") → (4, "b")` is a real re-navigation (same flash set, different focus) and is not
> swallowed. **Do not remove this guard** (see the comment in `useBoxNavigation.ts`).

---

## Advanced properties

All display toggles default **on**. Highlights are the widget's reason to exist, so the navigator is
on by default too.

- **Toolbar & display:** Show toolbar (master), Show page controls, Show zoom controls, Show rotate
  control, Show download, Show text layer, Scroll mode (continuous | paged), Default/Min/Max zoom.
- **Coordinates:** Coordinate origin, Coordinate scale (see above).
- **Highlight styling:** Highlight color + opacity (idle), Active highlight color (the flash set),
  Focus highlight color (the focus target's outline).
- **Navigation:** Show box navigator, Show box counter (the "Highlight X of N" counter plus region
  info), Wrap around at ends (default off — arrows disable at the ends instead), Focus first when
  secondary unmatched, Write ids back on internal navigation, Flash animation (ms), Active highlight
  timeout (ms; `0` = keep until replaced).

The navigator is previous/next arrows plus the counter — there is no type-an-id field or expandable
highlight list (removed at customer request; jump-to-a-specific-highlight is done via
[external control](#controlling-navigation-from-outside-the-widget)).

`editorConfig.ts` hides sub-toggles when their parent is off (e.g. the navigator's counter when the
navigator is off, the zoom bounds when zoom controls are off).

### Keyboard & accessibility

- Every toolbar control is a real `<button>` or `<input>`, reachable by Tab, with a visible focus ring
  and a meaningful `aria-label`.
- The toolbar is a `role="toolbar"`; the navigator within it is a `role="group"`.
- With the navigator focused, `ArrowLeft` / `ArrowRight` move between highlight groups — keys are not
  hijacked globally.
- On navigation the focus target receives real DOM focus (`tabIndex=-1` + `.focus({preventScroll})`),
  so screen readers and keyboard users follow along. `aria-current="location"` is set on the **focus
  target only**; other active-set members get an `aria-label` stating their position
  ("Highlight 4, region 2 of 3").
- **Reduced motion:** with `prefers-reduced-motion: reduce`, the flash pulse is suppressed and scrolls
  use `behavior: "auto"` — the static active/focus styling still applies.

---

## The pdf.js worker (bundling approach)

`pdf.js` parses in a Web Worker, so `pdfjs.GlobalWorkerOptions.workerSrc` must point at a URL the
browser can actually fetch. Mendix serves widget assets from `/widgets/<package>/<widget>/…`, **not**
the app root, so a naive relative path, `import.meta.url` (which Rollup can't resolve correctly in the
bundle Mendix loads), or a CDN URL (usually blocked by corporate CSP) all break in production.

**Chosen approach — bundle the worker as an emitted asset** (spec §3.2 option 1). A small custom
`rollup.config.mjs` extends the tool's default build and routes
`import "pdfjs-dist/build/pdf.worker.min.mjs"` through the tool's own `url` asset plugin. At build time
this:

1. copies the worker into the widget's `assets/` folder inside the `.mpk`
   (`tomasmendes/pdfviewer/assets/<hash>.mjs`), and
2. rewrites the import to the web-root-relative path Mendix serves it from
   (`widgets/tomasmendes/pdfviewer/assets/<hash>.mjs`).

`src/utils/pdfWorker.ts` assigns that string to `workerSrc` once at module load, before any
`<Document>` renders.

**Why this one:** same-origin (CSP-safe), no path guessing or `import.meta.url`, the worker runs off
the main thread (good performance on large PDFs), and its version always matches the `pdfjs-dist` that
react-pdf bundles because it is imported from that exact package. Verified in a real production build:
the worker asset is present in the `.mpk` and the bundle references the correct path. **Don't change
`rollup.config.mjs` without re-verifying the built `.mpk`.**

---

## Development

1. `npm install` (add `--legacy-peer-deps` if npm complains about peer ranges).
2. `CI=true npm run build` produces `dist/1.0.0/tomasmendes.PDFViewer.mpk`. `CI=true` skips the
   interactive dependency-migration prompt in non-interactive shells (the v10 toolchain is kept
   deliberately).
3. `CI=true npm run lint` must pass. Lint failures are almost always Prettier — fix with
   `npx prettier --write <file>` and re-lint.

`typings/PDFViewerProps.d.ts` is **generated from `src/PDFViewer.xml`** by the build. Never hand-edit
it. Note the type mapping: Integer → `number`; **Long & Decimal → `Big`**; String → `string`;
Boolean → `boolean`. Decimal/Integer properties must be `required="true"` in the XML (Mendix rejects
optional decimals). Convert a `Big` to a number with `toNumber()` from `src/utils/ids.ts`.

---

## Known limitations

- **Deferred toolbar features (spec §8).** To keep the shipped surface honest — no dead toggles — the
  following are **not implemented** and have no property: fit-to-width/fit-to-page controls, a
  thumbnail sidebar, in-document search, print, and fullscreen. Because search isn't shipped, the §8
  rule "force search off when the text layer is off" has nothing to act on.
- **Zoom semantics.** 100 % means *fits the viewer width* (react-pdf multiplies the zoom by
  fit-to-width), **not** 100 % of the PDF's native point size. Default/Min/Max zoom are multipliers on
  top of fit-to-width.
- **Download filename** is a fixed `document.pdf` (there is no filename property). URL sources download
  via the URL directly; byte sources via an object URL.
- **Base64 downsides.** Mendix string attributes have length limits, base64 inflates size ~33 %, and
  the whole document sits in client memory and in the page's data payload. Fine for small documents,
  poor for large ones — prefer the File document source.
- **File document expects one object.** The File source should return exactly one FileDocument; if it
  returns more, the first is used and a warning is logged.
- **Web only.** `supportedPlatform="Web"`; not built for native/offline. The text layer needs the
  pdf.js text-layer CSS, which is imported unconditionally and only takes effect when the text layer is
  rendered.
