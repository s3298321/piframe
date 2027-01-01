# piframe-markdown

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` live-preview Markdown file handler and custom **Markdown** Settings tab.

- **Vanilla `pi` TUI compatible:** Registers `./index.ts` with a `/markdown` command (zero runtime npm dependencies); vanilla `pi` ignores the `"piframe"` manifest field completely.
- **Live enhanced Markdown editor (`./dist/piframe/editor.mjs`):**
  - CodeMirror 6 live-preview rendering for headings (with aligned line-number gutter), bold, italic, strikethrough, inline code, fenced code blocks, blockquotes, lists, links, and horizontal rules — revealing raw syntax only while the cursor is inside the element
  - Inline (`$...$`) and block (`$$...$$`) LaTeX math rendered to native MathML via KaTeX
  - GFM tables (including inline math with pipe protection) rendered live when inactive
  - Collapsible YAML frontmatter properties bar
  - Interactive task checkboxes (`[ ]` / `[x]`) clickable directly in the editor
  - Inline image previews plus clipboard paste and drag-and-drop image saving into the project assets folder
  - Inline SVG vector sketch editor (`Cmd/Ctrl+E` or Note options → **Insert sketch**) with brush, rectangle, circle, arrow, eraser, thickness, undo/redo, and resize controls saved as immutable `.sketch.svg` assets
  - Debounced autosave (`500ms`), `Cmd/Ctrl+S` manual save, flush-on-unmount, SHA-256 conflict resolution, and live external-change updates
  - Thin (centered `680px` reading column) / Wide text layout toggle, line numbers toggle, Bond (dark) & Panda (light) theme sync, inherited floating reading-size (`50%–200%`) controls, and floating **Ask about this** selection quoting into Pi side chat
- **Custom Settings tab (`./dist/piframe/settings.mjs`):**
  - Configures the project assets folder (default `.assets`), default text layout, line numbers, and default inline sketch dimensions & keyboard shortcut via piframe's extension settings store.

## Installation

When installing from a local source checkout, build the browser bundles first:

```bash
cd extensions/piframe-markdown
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory.
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-markdown
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/editor.mjs and dist/piframe/settings.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
