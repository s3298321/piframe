# piframe-pdf

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` file-handler UI for viewing `.pdf` documents using [PDF.js](https://mozilla.github.io/pdf.js/).

- **Vanilla `pi` TUI compatible:** Registers a standard Pi extension entry (`./index.ts`) with a `/pdf` command and zero runtime npm dependencies; vanilla `pi` ignores the `"piframe"` manifest field completely.
- **piframe GUI file handler:** Bundles a self-contained ES module (`./dist/piframe/pdf-viewer.mjs`) alongside a local PDF.js worker (`./dist/piframe/pdf.worker.mjs`, loaded over `piframe-ext://` with zero external CDN requests), providing:
  - Multi-page scrolling viewer with `IntersectionObserver` lazy page rendering and crisp HiDPI canvas output
  - Selectable PDF.js `TextLayer` with a floating **Ask about this** button to quote passages (with page numbers) directly into Pi side chat
  - Zoom controls (zoom in/out, fit width, editable zoom percentage, and `Ctrl`/`Cmd`+wheel zoom) with scroll-position anchoring
  - Page navigation (previous/next, jump-to-page input, current/total page indicator) and in-PDF text search (`Cmd`/`Ctrl+F`)
  - Automatic reload on external file changes while preserving reading position
  - Live Bond (dark) & Panda (light) theme synchronization and clean loading, empty, and error states

## Installation

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-pdf
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory (or its npm spec once published).
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-pdf
  ```

## Development

```bash
npm install
npm run build      # Bundles src/pdf-viewer.ts -> dist/piframe/pdf-viewer.mjs + pdf.worker.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
