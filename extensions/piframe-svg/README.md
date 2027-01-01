# piframe-svg

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` file-handler UI for viewing and editing `.svg` files.

- **Vanilla `pi` TUI compatible:** Registers a standard Pi extension entry (`./index.ts`) with a `/svg` command and zero runtime npm dependencies; vanilla `pi` ignores the `"piframe"` manifest field completely.
- **piframe GUI file handler:** Bundles a self-contained ES module (`./dist/piframe/svg-viewer.mjs`) providing:
  - **Rendered image view (default):** Safely renders SVG files via sandboxed `blob:` `<img>` URLs (preventing script execution) with crisp vector scaling at any zoom level
  - **Instant Rendered ↔ Code toggle:** Segmented view switcher in the header (plus `Cmd`/`Ctrl+Shift+V`) to flip between rendered image preview and full syntax-highlighted CodeMirror 6 XML/SVG editing
  - **Zoom, pan & backdrop controls:** Zoom in/out (`25%`–`1600%`), editable zoom percentage, Fit-to-viewport, 100% actual size, `Ctrl`/`Cmd`+wheel zoom, drag-to-pan, double-click Fit/100% toggle, and Checkerboard / Light / Dark canvas backdrops
  - **Live editing & safe saving:** Edits made in Code view immediately reflect in Rendered view, with debounced autosave, `Cmd`/`Ctrl+S`, SHA-256 disk-conflict detection, external file reload, word wrap, reading-scale control, and floating **Ask about this** chat quoting
  - **Graceful error & empty states:** Displays clear XML parse diagnostics with a one-click jump to Code view

## Installation

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-svg
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory.
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-svg
  ```

## Development

```bash
npm install
npm run build      # Bundles src/svg-viewer.ts -> dist/piframe/svg-viewer.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
