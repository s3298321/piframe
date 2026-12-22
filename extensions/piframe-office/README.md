# piframe-office

Standard [Pi](https://github.com/badlogic/pi-mono) + [piframe](https://github.com/sergeikravtsov/piframe) extension providing native Word (`.docx`, `.doc`) and Excel (`.xlsx`, `.xls`) viewers and editors.

## Features

- **Word Editor (`.docx`, `.doc`)**
  - Rich-text TipTap editor with formatting toolbar (headings, inline marks, colors, highlights, alignment, lists, tables with cell shading, links, embedded images, undo/redo, find & replace).
  - Zero-dependency native OOXML ZIP + XML reader/writer preserving structure, margins, tables, and embedded images.
  - Legacy `.doc` support via macOS `textutil`, LibreOffice (`soffice`), or a zero-dependency CFBF/OLE read-only fallback, plus one-click **Convert to `.docx`**.
  - Selection-based floating **Ask about this** chat quoting.
  - Reading scale pill (`A+` / `%` / `A−`) synced with host `textScale` and thin/wide page layout toggle.
- **Spreadsheet Editor (`.xlsx`, `.xls`)**
  - Virtualized grid with formula bar, live Excel formula engine (multi-sheet references, ranges, functions, cycle detection, Excel number/date formats), cell styling, merges, sorting, row/column insert & delete, TSV copy/paste, find, undo/redo, and multi-sheet tabs.
  - Zero-dependency native OOXML `.xlsx` (with in-place archive patching) and legacy MS-CFB/BIFF8 `.xls` reader/writer, plus **Convert to `.xlsx`**.
  - **Ask about selection** toolbar & context menu action for quoting cell ranges into chat.
- **Safety & Host Integration**
  - Strict `realpathSync` vault containment rejecting path traversal (`..`), absolute paths, NUL bytes, `.piframe` access, and escaping symlinks.
  - Atomic file writes with SHA-256 optimistic conflict detection (**Keep my edits** / **Reload from disk**).
  - Debounced autosave, `Cmd/Ctrl+S`, flush on unmount, external disk-change sync, and Bond (dark) / Panda (light) theme sync.
  - CSP-locked PDF export for Word and Excel documents.
- **Vanilla Pi TUI Compatible**
  - `index.ts` has zero runtime npm dependencies and registers `/office`.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

The build emits three self-contained ESM bundles under `dist/piframe/`:
- `dist/piframe/main.mjs` — Node ESM backend (`piframe.main`)
- `dist/piframe/word-editor.mjs` — Browser ESM Word editor (`fileHandlers[0]`)
- `dist/piframe/spreadsheet-editor.mjs` — Browser ESM Spreadsheet editor (`fileHandlers[1]`)
