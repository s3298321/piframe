# piframe-image

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` file-handler UI for viewing common raster image formats.

- **Vanilla `pi` TUI compatible:** Registers a standard Pi extension entry (`./index.ts`) with an `/image` command and zero runtime npm dependencies; vanilla `pi` ignores the `"piframe"` manifest field completely.
- **piframe GUI file handler:** Bundles a self-contained ES module (`./dist/piframe/image-viewer.mjs`) providing:
  - **Common raster formats:** `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.bmp`, `.ico`, `.apng`, and `.jfif` (preserving animated GIF, WebP, and APNG playback natively)
  - **Zoom, pan & backdrop controls:** Zoom in/out (`10%`–`1600%`), editable zoom percentage, Fit-to-viewport (capped at `100%` so small images stay crisp), `100%` actual size, `Ctrl`/`Cmd`+wheel zoom, drag-to-pan, double-click Fit/100% toggle, keyboard shortcuts (`⌘+`, `⌘−`, `⌘0`, `⌘1`), and Checkerboard / Light / Dark canvas backdrops
  - **Fast streaming & live reload:** Streams bytes via `piframe-asset://` (compatible with `piframe-private` encrypted files) with dimensions and file size readout, SHA-256 cache-busting on external disk changes, and clean empty/error state cards

## Installation

Install from npm:

- **In piframe:** Open **Settings → Extensions** and enter `npm:piframe-image`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-image
  ```

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-image
npm install
npm run build
pi install .
```

## Development

```bash
npm install
npm run build      # Bundles src/image-viewer.ts -> dist/piframe/image-viewer.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
