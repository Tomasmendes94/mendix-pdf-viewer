| Value | Your answer |
|---|---|
| Mendix major version (Studio Pro) | 11.12.1 |
| Widget name / package name | `<<pdf-viewer>>` |
| Internet access available for `npm install`? | yes |

---

## 1. How I want you to work

1. **Explore before writing.** Read `package.json`, `tsconfig.json`, the existing `src/**` scaffold, and
   the `@mendix/pluggable-widgets-tools` version. Report what you found and what Mendix client API
   version it implies.
2. **Plan, then stop.** Give me a short implementation plan plus a list of every assumption you are
   making. Wait for my go-ahead before writing code.
3. **Work in the phases in section 9.** Stop after each phase for review. Do not run ahead.
4. **Never invent Mendix APIs.** If you are not certain a Mendix client API exists with a given
   signature, say so explicitly and propose the documented fallback instead of guessing. Same for
   library APIs — check the installed version's types, don't rely on memory.
5. **Ask before adding any dependency** beyond the ones named in section 3.
6. If something in this spec is wrong or impossible, tell me instead of silently working around it.

---

## 2. Context: what a Mendix pluggable widget is

A Mendix *pluggable widget* is a React component packaged so it can be dropped onto a page in Mendix
Studio Pro (the low-code IDE) and configured by a non-developer. The moving parts:

- `src/<Name>.xml` — the **property definitions**. Everything the Studio Pro user can configure
  (attributes, data sources, booleans, actions) is declared here. This file drives the UI in Studio Pro.
- `typings/<Name>Props.d.ts` — TypeScript types **generated from the XML** by the build. Never edit by hand.
- `src/<Name>.tsx` — the runtime React component. Receives the props defined in the XML.
- `src/<Name>.editorPreview.tsx` — what the widget looks like on the design-time canvas in Studio Pro.
- `src/<Name>.editorConfig.ts` — controls which properties are **visible/hidden** in the Studio Pro
  property panel, based on other property values.
- `src/ui/<Name>.scss` — styling.
- Build tooling: `@mendix/pluggable-widgets-tools` (rollup under the hood). `npm run build` produces
  an `.mpk` file that gets imported into a Mendix project.

Key runtime detail: Mendix does not hand you plain values. It hands you **wrapper objects** with a
loading state:

- `EditableValue<T>` — has `.status` (`"loading" | "available" | "unavailable"`), `.value`,
  `.readOnly`, and `.setValue(v)`.
- `ListValue` — has `.status`, `.items` (each item is an `ObjectItem` with an `.id` GUID), `.totalCount`.
- `ListAttributeValue<T>` — call `attr.get(item).value` to read an attribute off a list item.
- Mendix `Decimal` attributes arrive as **`Big`** objects (big.js), not `number`. Convert with
  `Number(big)` / `big.toNumber()`.

**Always guard on `.status === ValueStatus.Available` before reading anything.** Half the bugs in
Mendix widgets are reading a value that hasn't loaded yet.

---

## 3. Goal

A PDF viewer widget that renders a document and draws configurable highlight rectangles over it, with
a navigator UI for jumping between those rectangles, plus programmatic navigation driven from Mendix
logic (microflows/nanoflows).

### 3.1 PDF library choice

Use **`react-pdf`** (the `wojtekmaj/react-pdf` package), which wraps Mozilla's `pdf.js`.

Rationale — and I want you to sanity-check this rather than accept it blindly:

- MIT licensed. This ships inside a corporate internal app, so a commercial licence is a blocker.
  **Do not use `@react-pdf-viewer/*`** — it is commercially licensed.
- It is deliberately thin: it gives you `<Document>` and `<Page>` and nothing else. We are building our
  own toolbar anyway (see section 8), so a batteries-included viewer would fight us.
- Each `<Page>` renders into a sized container, which makes an absolutely-positioned overlay trivial.

If `react-pdf` cannot be installed in this environment, **stop and tell me**. Do not silently switch to
a different viewer.

### 3.2 The pdf.js worker — expect this to be the hard part

`pdf.js` runs its parser in a Web Worker, and you must point `pdfjs.GlobalWorkerOptions.workerSrc` at a
URL the browser can actually fetch. Mendix serves widget assets from a path like
`/widgets/<package>/...`, not from the app root, so a naive relative path or a CDN URL will break in
production (CDN is also usually blocked by corporate CSP).

Options, in order of preference:

1. Bundle the worker as an asset emitted next to the widget and resolve its URL at runtime relative to
   the widget's own script location.
2. Inline the worker (`workerSrc` from a blob built out of the bundled worker source) — bigger bundle,
   but zero path resolution problems.
3. Last resort: `disableWorker` / fake worker — main-thread parsing, poor performance on large PDFs.

Prototype this **early** (phase 1), verify it in an actual built `.mpk`, and write down the chosen
approach and why in the README. Do not leave it as "works in dev".

---

## 4. Getting the document into the widget

Add an enumeration property `sourceType` with three options. Only one set of source properties should
be visible at a time (enforced in `editorConfig.ts`).

### 4.1 `fileDocument` (preferred, make this the default)

- Property `fileSource`: type `datasource` (a list), expected to return **exactly one** object that is a
  `System.FileDocument` specialization. Also expose an optional `changedDateAttribute`
  (`type="attribute"`, `dataSource="fileSource"`, DateTime) for cache-busting.
- At runtime: take `fileSource.items[0].id` (the object GUID) and build the download URL with the
  Mendix client API `mx.data.getDocumentUrl(guid, changedDateEpochMillis)`.
  - `mx` is a global injected by the Mendix client. It is not typed — declare a minimal local interface
    for the one function used; do not sprinkle `any`.
  - **Verify this API exists and has this signature in the target Mendix version before relying on it.**
    If it doesn't, fall back to constructing `/file?guid=<guid>&changedDate=<ts>` and document that.
- Fetch same-origin with `credentials: "include"` so the Mendix session cookie is sent, then hand the
  `ArrayBuffer`/`Uint8Array` to `react-pdf`. Fetching yourself (rather than passing a URL string) gives
  clean error handling and avoids surprises with pdf.js's own request configuration.
- Handle: empty list, more than one item (use the first, log a warning), object that isn't a file,
  403/404 from the file endpoint.

### 4.2 `base64`

- Property `base64Attribute`: `type="attribute"`, String.
- Decode to `Uint8Array`. Tolerate a `data:application/pdf;base64,` prefix.
- Document the downside in the README: Mendix string attributes have length limits, base64 inflates
  size ~33%, and the whole document sits in the client's memory and in the page's data payload. Fine
  for small documents, bad for large ones.

### 4.3 `url`

- Property `urlAttribute`: `type="attribute"`, String. Passed through as-is. Escape hatch for
  externally-hosted documents.

---

## 5. Bounding boxes

### 5.1 Properties

A `datasource` property `boxes`, plus these `type="attribute"` properties all linked to it via
`dataSource="boxes"` so Studio Pro only offers attributes of the right entity:

| Property key | Mendix type | Notes |
|---|---|---|
| `boxIdAttribute` | Integer/Long *or* String | **Primary id.** Not unique — several boxes may share one |
| `boxSecondaryIdAttribute` | Integer/Long *or* String | **Secondary id.** Together with the primary id, identifies exactly one box |
| `boxPageAttribute` | Integer/Long | 1-based page number |
| `boxX0Attribute` | Decimal | left edge |
| `boxY0Attribute` | Decimal | top edge (see origin below) |
| `boxWidthAttribute` | Decimal | width |
| `boxHeightAttribute` | Decimal | height |
| `boxLabelAttribute` *(optional)* | String | tooltip / navigator list text |
| `boxColorAttribute` *(optional)* | String | per-box CSS colour override |

Example of one incoming box:

```json
{ "id": 1, "secondaryId": "a7f3", "page": 2, "x0": 28.22, "y0": 34.68, "width": 41.53, "height": 36.9 }
```

### 5.1.1 Identity semantics — read this before implementing anything that compares ids

The two ids are **not** interchangeable and the primary id is **not** a unique key:

- **Primary id** identifies a logical group. Several boxes — possibly on different pages — can share the
  same primary id. Highlighting operates on the *group*.
- **Secondary id** disambiguates within that group. The pair `(primaryId, secondaryId)` is the unique
  key for a single box. Assume nothing about the secondary id's format; it exists for reasons outside
  this widget.

Two consequences to build in from the start:

1. Index the box list as `Map<primaryId, Box[]>`, with each group's members kept in **document order**:
   page ascending, then `y0` ascending, then `x0` ascending. Recompute only when the datasource changes.
2. **Never compare ids with `===` on raw Mendix values.** Mendix delivers Integer, Long and Decimal
   attributes as `Big` objects (big.js), and String attributes as strings, so `1` from one attribute and
   `Big(1)` from another will not compare equal. Write one `normalizeId(value): string | undefined`
   helper — handles `Big`, `number`, `string`, `undefined` — and route every single id comparison in the
   codebase through it. Trim whitespace; do not lowercase (the secondary id may be case-significant).

### 5.2 Coordinate contract — state this loudly in the README

- Values are **percentages of the rendered page's width (x, width) and height (y, height)**.
- Default scale is **0–100**, default origin is **top-left**.
- Because PDF's own coordinate system is bottom-left origin, add two advanced properties so integrators
  can't get silently-wrong output:
  - `coordinateOrigin`: enum `topLeft` (default) | `bottomLeft`
  - `coordinateScale`: enum `percent0to100` (default) | `fraction0to1`
- Never auto-detect the scale. Silent magic here produces boxes that are right in testing and wrong in
  production.

### 5.3 Rendering

- Wrap each `<Page>` in a `position: relative` container and render boxes as absolutely positioned
  `div`s using percentage `left/top/width/height`. Because everything is percentage-based, boxes stay
  correct across zoom, rotation-free resize, and responsive layout with **no recalculation on resize**.
- `pointer-events: none` by default; enable pointer events only if an `onBoxClick` action is configured.
- Only render overlays for pages that are currently mounted.
- Clamp/skip invalid geometry: negative sizes, `NaN`, boxes on pages that don't exist, boxes extending
  past 100%. Log once per invalid box, don't spam the console.

---

## 6. The box navigator

Sits next to the page controls in the toolbar.

The navigator steps through **primary-id groups**, not individual boxes. If eleven boxes carry five
distinct primary ids, the navigator shows five positions.

- Shows the position and total, e.g. `Highlight 3 of 5`. If the current group has more than one box,
  also show that, e.g. `(2 regions, pages 2–3)`.
- Previous / next arrow buttons (wrap-around configurable, default off — disable at the ends instead).
- A text input to type a **primary** id and jump directly. On unknown id: don't navigate, show an
  inline non-blocking validation state on the input. The secondary id is never typed by hand.
- Optional expandable list of groups (primary id + label + page range), clicking one navigates. Behind
  the `showBoxList` toggle.
- Keyboard: when the navigator has focus, `ArrowLeft`/`ArrowRight` move between groups, `Enter` in the
  id field jumps. Don't hijack keys globally.

### 6.1 Navigation behaviour — two distinct effects

Every navigation resolves to two things, and they do **not** apply to the same set of boxes:

- **The active set** — every box sharing the target primary id. All of them flash and take the active
  styling, however many there are and whichever pages they sit on.
- **The focus target** — exactly one box out of that set. Only this one gets page navigation,
  scroll-into-view, keyboard focus and `aria-current`.

For navigation started **inside** the widget (arrows, id input, group list) there is no secondary id to
work with, so the focus target is the **first member of the group in document order**. For navigation
forced from **outside** the widget, the focus target is chosen by secondary id — see section 7.

Given an active set *S* and a focus target *F*:

1. Every box in *S* gets the active styling and plays the highlight pulse: outline and fill animate up
   and settle, roughly 2 pulses over ~1.2s, driven by a CSS keyframe class added and removed on
   `animationend`. Duration configurable via `animationDurationMs`.
2. Ensure page `F.page` is rendered/visible (switch page in paged mode, or scroll to it in continuous mode).
3. `scrollIntoView({ behavior: "smooth", block: "center", inline: "center" })` on *F*'s element, scoped
   to the viewer's scroll container — **do not scroll the whole browser window**.
4. Apply focus: `tabIndex={-1}` on *F* and `.focus({ preventScroll: true })` after the scroll settles,
   so screen readers and keyboard users follow along.
5. Respect `@media (prefers-reduced-motion: reduce)`: no pulse, `behavior: "auto"` scroll, just the
   static styling.
6. Three visual states must be distinguishable: idle, in-active-set, and focus-target. The focus target
   is a member of the active set *and* visually distinct from its siblings — a stronger border or an
   added focus ring, not a different fill colour, so the group still reads as one unit.
7. `aria-current="location"` goes on the focus target **only**. Give active-set members an
   `aria-label` that states the group and their position within it, e.g. "Highlight 4, region 2 of 3".
8. **The active set is state, not a one-shot.** If a member sits on a page that isn't mounted yet, it
   plays its pulse when it mounts (the user pages to it) and keeps the active styling until the set is
   cleared. Clear the active set when a new navigation occurs, when the user navigates internally, or
   after `activeHighlightTimeoutMs` if that is non-zero (default `0` = keep until replaced).

---

## 7. Controlling navigation from outside the widget

Three editable attributes:

- `currentIdAttribute` — `type="attribute"`, editable, Integer/Long or String (match `boxIdAttribute`).
- `currentSecondaryIdAttribute` — `type="attribute"`, editable, Integer/Long or String (match
  `boxSecondaryIdAttribute`).
- `shouldNavigateAttribute` — `type="attribute"`, editable, Boolean.

### 7.1 The contract

When `shouldNavigate` turns `true`, all three attributes are `Available`, and
`shouldNavigate.readOnly === false`:

1. **Build the active set:** every box whose primary id equals `currentId`. All of them flash, per
   section 6.1 — regardless of how many there are or which pages they live on.
2. **Pick the focus target:** the single member of that set whose secondary id also equals
   `currentSecondaryId`. Scroll, page navigation and keyboard focus apply to that box **only**.
3. Fire `onBoxNavigated`.
4. Call `shouldNavigateAttribute.setValue(false)`.

Both comparisons go through `normalizeId()` from section 5.1.1. Do not compare raw values.

### 7.2 Edge cases — handle every one of these explicitly

| Situation | Behaviour |
|---|---|
| Primary id matches nothing | No active set, no focus. Fire `onNavigationFailed`. Still reset `shouldNavigate` to `false` — otherwise the flag sticks and the *next* legitimate request is swallowed. |
| Primary matches, secondary matches no member | Still flash the whole active set. Focus depends on `focusFirstWhenSecondaryUnmatched` (advanced boolean, default **true**): true → focus the first member in document order; false → flash only, no scroll or focus. Either way fire `onNavigationFailed` and reset the flag. |
| Secondary id is empty / `unavailable` | Same as "matches no member" above. Do not treat empty as a wildcard match. |
| Secondary matches more than one member | Data error upstream. Use the first in document order and log one warning naming both ids. Do not throw. |
| Attributes are read-only | Perform the navigation, skip the `setValue(false)` write-back, log a single warning. Do not throw. |
| Boxes datasource still loading when the flag arrives | Queue the request in a ref and execute it once the datasource reaches `Available`. Do not drop it, and do not reset the flag until it has actually run. |

### 7.3 The loop guard

The `setValue(false)` write-back causes a re-render, which re-runs the effect that watches these
attributes. Track the last handled **triple** `(currentId, currentSecondaryId, shouldNavigate)` in a ref
and bail out if it is unchanged. **Write a comment explaining why the guard exists** — this is the line
a future maintainer deletes while "cleaning up", producing an infinite render loop.

Note that the triple matters, not just the primary id: navigating from `(4, "a")` to `(4, "b")` is a
real navigation — same flash set, different focus target — and must not be swallowed as a duplicate.

### 7.4 Write-back and actions

- `syncCurrentIdOnInternalNavigation` (boolean, default **true**): when the user navigates via the
  widget's own UI, write **both** ids back — `currentId` from the group, `currentSecondaryId` from the
  box that actually received focus. Writing only the primary would leave the two attributes describing
  different boxes.
- Action properties: `onBoxClick`, `onBoxNavigated`, `onNavigationFailed`, `onDocumentLoaded`,
  `onDocumentLoadError`.

---

## 8. Advanced section — feature toggles

Group these under an "Advanced" tab/group in the XML. **All booleans default to `true`.**

| Property | Controls |
|---|---|
| `showToolbar` | master toggle for the whole toolbar |
| `showPageControls` | page number field, prev/next page, total pages |
| `showZoomControls` | zoom in/out, zoom % |
| `showFitControls` | fit-to-width / fit-to-page |
| `showRotateControl` | rotate 90° |
| `showThumbnailSidebar` | page thumbnail sidebar |
| `showTextLayer` | render the selectable text layer (needed for search/copy) |
| `showSearch` | in-document text search |
| `showDownload` | download button |
| `showPrint` | print button |
| `showFullscreen` | fullscreen toggle |
| `showBoxNavigator` | the whole box navigator block |
| `showBoxCounter` | the "3 of 5" counter alone |
| `showBoxList` | the expandable list of groups |
| `focusFirstWhenSecondaryUnmatched` | see 7.2 — focus the first group member when the secondary id doesn't match |

Non-boolean advanced properties: `defaultZoom` (decimal, 1.0), `minZoom`, `maxZoom`,
`scrollMode` (enum: `continuous` default | `paged`), `highlightColor`, `highlightOpacity`,
`activeHighlightColor` (active set), `focusHighlightColor` (focus target),
`animationDurationMs`, `activeHighlightTimeoutMs` (0 = keep until replaced),
plus `coordinateOrigin` and `coordinateScale` from 5.2.

If `showTextLayer` is false, `showSearch` must be forced off/hidden — handle that in `editorConfig.ts`.

---

## 9. Phases — stop for review after each

1. **Skeleton + document loading.** XML properties for source, component renders a PDF from all three
   source types. Worker strategy proven in a real build. No overlays yet.
2. **Overlays.** Box datasource properties, geometry mapping, rendering, invalid-data handling.
3. **Navigator UI.** Group indexing, counter, arrows, primary-id input, active-set flash vs focus-target
   scroll + focus + animation, reduced-motion handling.
4. **External control.** `currentId` / `currentSecondaryId` / `shouldNavigate` contract, every edge case
   in 7.2, loop guard, dual write-back, actions.
5. **Advanced toggles + `editorConfig.ts`** property visibility rules + `editorPreview`.
6. **Polish.** README, accessibility pass, error states, empty states, cleanup.

---

## 10. Non-goals

No annotation creation/editing, no form filling, no OCR, no server-side PDF processing, no box editing
or drag-resize in the UI, no persistence of viewer state.

---

## 11. Definition of done

- `npm run lint` and `npm run build` both pass; a valid `.mpk` is produced.
- `typings/<Name>Props.d.ts` is regenerated from the XML and committed; no hand edits.
- TypeScript `strict` clean. No `any` except a single documented declaration for the `mx` global.
- Graceful behaviour for: no document, failed document load, zero boxes, boxes list still loading,
  box on a non-existent page, unknown `currentId`, read-only attributes, and **every row of the table
  in section 7.2**.
- Verified by hand in a running app: a primary id with a single box, a primary id with several boxes on
  one page, and a primary id with boxes spread across pages — in the last case, every member flashes
  (including on pages reached later) and only the secondary-id match is scrolled to and focused.
- No id comparison anywhere in the codebase uses `===` on a raw Mendix value; all go through
  `normalizeId()`.
- Keyboard accessible: toolbar controls reachable by Tab, visible focus rings, meaningful
  `aria-label`s, `aria-current` on the focus target only.
- README covers: how to configure each source type, the coordinate contract (with a worked example),
  the primary/secondary id model and why the flash set and the focus target differ, the
  `currentId`/`currentSecondaryId`/`shouldNavigate` handshake with a sample microflow description, the
  worker bundling approach, and known limitations.
- Every non-obvious decision you made that departs from this spec is listed in your final message.