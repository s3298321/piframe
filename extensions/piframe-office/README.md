# piframe-office

Standard [Pi](https://github.com/earendil-works/pi) + [piframe](https://github.com/s3298321/piframe) extension providing native Word (`.docx`, `.doc`) and Excel (`.xlsx`, `.xls`) viewers and editors.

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
  - Strict `realpathSync` project containment rejecting path traversal (`..`), absolute paths, NUL bytes, `.piframe` access, and escaping symlinks.
  - Atomic file writes with SHA-256 optimistic conflict detection (**Keep my edits** / **Reload from disk**).
  - Debounced autosave, `Cmd/Ctrl+S`, flush on unmount, external disk-change sync, and Bond (dark) / Panda (light) theme sync.
  - CSP-locked PDF export for Word and Excel documents.
- **Pi Agent Tools (works in PiFrame & standalone `pi` CLI)**
  - `excel_read`: Inspect `.xlsx`/`.xls` workbooks (`overview`, A1-indexed `table` with `Row | A | B | C` headers, JSON `cells`, pagination, hidden row control, and cross-sheet `search`). Automatically detects and defaults to the sheet currently open in the piframe Spreadsheet Editor UI.
  - `excel_edit`: Transactional multi-operation batch editing & creation (`setCells`, `setRange`, `appendRows`, `fillRange` with relative formula shifting, `clearRange`, `styleRange`, `mergeCells`/`unmergeCells`, `insertRows`/`deleteRows`, `insertCols`/`deleteCols`, `setColWidths` + `autoFit`, `setRowHeights`, sheet CRUD, `sort`, and `setAutoFilter`), with automatic formula recalculation, error reporting, `dryRun`, and in-place OOXML patching.
  - `excel_open_sheet`: Open an `.xlsx`/`.xls` workbook in piframe and switch directly to a specific sheet tab without modifying the file on disk.
  - `word_read`: Inspect `.docx`/`.doc` documents as block-indexed Markdown, heading/table outline, or sanitized HTML, with pagination and search.
  - `word_edit`: Transactional multi-operation batch editing & creation using Markdown or HTML (`replaceAll`, formatting-preserving `replaceText`, `insertBlocks` including `underHeading`, `replaceBlock`, `deleteBlocks`, `updateTableCell`, `appendTableRow`, `deleteTableRow`, and `setPageMargins`), with `dryRun` and SHA-256 conflict protection.
  - Registers `/office` slash command with zero runtime npm dependencies.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

The build emits four self-contained ESM bundles under `dist/piframe/`:
- `dist/piframe/main.mjs` — Node ESM backend (`piframe.main`)
- `dist/piframe/pi-extension.mjs` — Node ESM Pi extension & agent tools (`pi.extensions`)
- `dist/piframe/word-editor.mjs` — Browser ESM Word editor (`fileHandlers[0]`)
- `dist/piframe/spreadsheet-editor.mjs` — Browser ESM Spreadsheet editor (`fileHandlers[1]`)
