# piframe-html

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` file-handler UI for viewing and editing `.html` and `.htm` files.

- **Vanilla `pi` TUI compatible:** Registers a standard Pi extension entry (`./index.ts`) with a `/html` command and zero runtime npm dependencies; vanilla `pi` ignores the `"piframe"` manifest field completely.
- **piframe GUI file handler:** Bundles a self-contained ES module (`./dist/piframe/html-viewer.mjs`) providing:
  - **Rendered HTML view (default):** Renders `.html` and `.htm` files inside a sandboxed `<iframe>` using `piframe-asset://` URLs so relative stylesheets, scripts, and images resolve cleanly without leaving the project
  - **Instant Rendered ↔ Code toggle:** Segmented view switcher in the header (plus `Cmd`/`Ctrl+Shift+V`) to flip between rendered page preview and syntax-highlighted CodeMirror 6 HTML editing (including embedded CSS and JavaScript)
  - **Live editing & safe saving:** Edits made in Code view immediately save and refresh Rendered view, with debounced autosave, `Cmd`/`Ctrl+S`, SHA-256 disk-conflict detection, external file and sibling-asset reload, word wrap, reading-scale control, and floating **Ask about this** chat quoting

## Installation

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-html
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory.
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-html
  ```

## Development

```bash
npm install
npm run build      # Bundles src/html-viewer.ts -> dist/piframe/html-viewer.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
