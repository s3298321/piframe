# Extensions

There is only one extension ecosystem: standard Pi extensions. Any Pi package works in piframe, and any piframe extension can add optional GUI surfaces (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`, `fileLayer`) via a `"piframe"` field in its `package.json`. Vanilla `pi` TUI ignores that field completely.

## Installing extensions

You can install extensions either inside piframe or from the terminal with `pi`:

- **In piframe:** Open **Settings → Extensions**, pick **This Vault** (trusted project scope, saved in `<vault>/.pi/settings.json`) or **Global** (saved in `~/.pi/agent/settings.json`), and enter a package spec such as `npm:piframe-markdown`.
- **In `pi` CLI:**
  ```bash
  pi install npm:piframe-markdown
  ```
  Use `pi install -l npm:piframe-markdown` for the current folder only.

After installing or updating UI extensions, click **Reload** in **Settings → Extensions** to hot-reload renderer modules without restarting the app.

## First-party extensions

The `piframe` repository ships fifteen modular extensions under `extensions/`, published to npm as standalone packages so you install only what you need. Workspace awareness (`get_active_file`, `get_navigation_history`, `get_active_workspace`, `/awareness`) and UI navigation (`list_workspaces`, `open_file`, `open_workspace`) are built into piframe core as replaceable Pi extensions.

### File handlers

| Package | Formats | What it adds |
| --- | --- | --- |
| `piframe-markdown` | `.md`, `.markdown`, `.mdx`, `.mkd`, `.mdown` | Live-preview CodeMirror 6 Markdown editor with KaTeX math, GFM tables, YAML frontmatter bar, task checkboxes, image paste/drop, inline SVG vector sketches, and a **Markdown** settings tab. |
| `piframe-text-editor` | `.txt`, `.ts`, `.js`, `.py`, `.rs`, `.go`, `.json`, `.yaml`, `Makefile`, `Dockerfile`, extensionless files, and more | Plain-text and source code viewer/editor (`priority: "fallback"` so specialized handlers take precedence when installed). |
| `piframe-pdf` | `.pdf` | Local PDF viewer powered by PDF.js with selection quoting into side chat. |
| `piframe-office` | `.docx`, `.doc`, `.xlsx`, `.xls` | Zero-dependency Word and Excel viewer/editor with OOXML/CFB/BIFF8 I/O, formula evaluation, and PDF export. |
| `piframe-notebook` | `.ipynb` | Jupyter notebook viewer, editor, and persistent Python kernel runner. Uses existing Python 3 environments on your machine only. Never bundles or downloads Python. |
| `piframe-svg` | `.svg` | SVG visual preview and source code editor. |
| `piframe-image` | `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.avif`, `.bmp`, `.ico`, `.apng`, `.jfif` | Fast read-only raster image viewer with zoom, fit/100%, checkerboard/light/dark backdrops, drag-to-pan, and live reload. |
| `piframe-html` | `.html`, `.htm` | Vault-isolated HTML viewer and CodeMirror 6 code editor with live sibling-asset reload, conflict detection, and zero external web or out-of-vault access. |

### Workspaces

| Package | Ribbon space | What it adds |
| --- | --- | --- |
| `piframe-organizer` | **Organizer** | Local-only, file-backed Purposes, Strategic Goals, and Tacticals Kanban workspace with on-demand Pi skills. |
| `piframe-opencourse` | **OpenCourse** | Local-only, file-backed learning workspace for courses, PDFs, FSRS flashcards, Python notebooks (using existing local Python 3), exercises, and projects, plus inline flashcard proposal chat blocks. |
| `piframe-opencourse-creator` | **Course Creator** | Local OpenCourse authoring studio with manual and AI-assisted editing, live preview, versioning, ZIP export, and authoring skills. |
| `piframe-calendar` | **Calendar** | Local-first, Markdown-backed calendar workspace (Month, Week, Day, and Agenda views, recurring events, and a **Calendar** settings tab) with optional vault-scoped two-way MCP sync reusing Pi's MCP logins, plus Pi CLI tools and an on-demand calendar skill. |
| `piframe-email` | **Email** | Local-first, gitignored multi-account email workspace with generic Composio/custom MCP sync, interactive draft preview chat blocks, Pi tools, and an on-demand email assistant skill. |

### Chat blocks and agent tools

| Package | Surfaces | What it adds |
| --- | --- | --- |
| `piframe-ask-questions` | Pi tool + inline chat block | Structured `ask_questions` tool rendering interactive option cards in side chat (and falling back to standard TUI prompts in `pi` CLI). |

### File layer (encryption)

| Package | Surfaces | What it adds |
| --- | --- | --- |
| `piframe-private` | `fileLayer` + **Private Files** settings tab | Post-quantum local encryption (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`) for individual files or folders. Decrypts only in main-process memory with zero disk cache and zero Pi tools, keeping private files unreadable by Pi sessions and external apps. |

## Installing from a local checkout (development)

If you are developing or modifying an extension from a clone of `s3298321/piframe`:

```bash
npm run build:ui
cd extensions/piframe-markdown
npm install
npm run build
pi install .
```

Pure-TypeScript extensions with no browser UI do not require a build step and can be installed directly by local path.

See [Building extensions](./building-extensions.md) to write your own.
