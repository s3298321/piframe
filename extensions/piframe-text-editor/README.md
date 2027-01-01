# piframe-text-editor

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` file-handler UI for viewing and editing plain-text and source code files using CodeMirror 6.

- **Vanilla `pi` TUI compatible:** Registers a standard Pi extension entry (`./index.ts`) with a `/text-editor` command; vanilla `pi` ignores the `"piframe"` manifest field completely.
- **piframe GUI file handler:** Bundles a self-contained ES module (`./dist/piframe/editor.mjs`, built automatically on `prepack` for npm releases) providing:
  - CodeMirror 6 syntax highlighting (Python, JavaScript/TypeScript/JSX/TSX/JSON, C/C++, HTML, CSS, and plain text)
  - Automatic indentation detection (`tabs` vs `N` spaces)
  - Live Bond (dark) & Panda (light) theme synchronization and floating text-size (`50%–200%`) controls
  - Debounced autosave (`500ms`), `Cmd/Ctrl+S` manual save, and flush-on-close
  - SHA-256 optimistic conflict detection with **Keep my edits** / **Reload from disk** resolution and live external-change updates
  - Floating **Ask about this** selection button to quote line ranges directly into Pi side chat
  - Large-file (>5 MB) and binary-content safety warnings with opt-in UTF-8 override

## Installation

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-text-editor
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory (or its npm spec once published).
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-text-editor
  ```

## Development

```bash
npm install
npm run build      # Bundles src/editor.ts -> dist/piframe/editor.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
