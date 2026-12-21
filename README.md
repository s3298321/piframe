# piframe

piframe is a standalone, local-first desktop workspace for enhanced markdown notes, code, notebooks, and office documents, with an optional chat client wired to an independently installed [pi](https://github.com/earendil-works/pi) CLI.

You open any folder as a **vault**, work with its files independently, and—when `pi` is installed on your machine—chat with a headless `pi --mode rpc` process running directly in your vault folder.

Status: initial version (0.1.0). macOS on Apple Silicon is the primary supported platform.

## Features

### Standalone Workspace (no `pi` required)

- File tree sidebar with create, rename, move, delete, drag-and-drop import, and reveal in Finder. Updates automatically on filesystem changes.
- Editors and viewers by file type:
  - **Markdown** (`.md`, `.markdown`): CodeMirror 6 editor with live preview formatting, KaTeX math, Shiki code highlighting, pasted images, and inline vector sketches.
  - **Code & plain text**: CodeMirror 6 with language support for JS/TS, Python, C/C++, CSS, HTML, and Markdown.
  - **Jupyter notebooks** (`.ipynb`): cell editing and execution on a persistent Python kernel backed by a bundled CPython runtime and vault-registered virtual environments.
  - **Word** (`.docx`, `.doc`): TipTap rich text editor, PDF export, and `.doc` → `.docx` conversion.
  - **Spreadsheets** (`.xlsx`, `.xls`): grid editor with formulas (multi-sheet references, cycle detection, Excel number formats), clipboard, and undo/redo.
  - **PDF**: virtualized PDF.js viewer with zoom, search, and selectable text.
  - **Images & video**: native media viewer served over the `piframe-asset://` byte-range protocol.
- Atomic saves with SHA-256 disk-conflict detection.
- **"Ask about this"**: highlight text in any editor, PDF, Word doc, or notebook cell to attach a formatted quote to chat.
- Themes: Bond (dark), Panda (light), and System, plus adjustable reading scale.

### Optional Headless `pi` Chat (`pi --mode rpc`)

- **Zero bundled `pi` dependency:** install and manage `pi` independently (`npm install -g @earendil-works/pi-coding-agent`). Your global logins (`~/.pi/agent/auth.json`), custom endpoints (`models.json`), extensions, skills, MCP servers, and system prompts remain owned by `pi`.
- **Automatic discovery + custom path:** probes your login shell `PATH` and common install locations, or lets you pick a `pi` executable in **Settings → Pi**.
- **Hybrid process pool:** keeps one warm `pi --mode rpc` process per vault (reused via `switch_session` when idle), spawns additional processes on demand when multiple chats stream concurrently, reads `.jsonl` transcripts directly for instant history browsing, and auto-reaps idle background processes.
- **Vault-local sessions:** passes `--session-dir <vault>/.piframe/sessions` so chat transcripts travel with the vault, with full-text search, renaming, deletion, and unread indicators.
- **Project Trust UI:** detects trust-gated `<vault>/.pi/` (and `.agents/skills`) resources and asks once whether to trust (`--approve`) or ignore (`--no-approve`), persisting trust decisions strictly in Electron `userData` (never inside the vault).
- **Live RPC controls:** switch models, thinking levels, steering/follow-up queue modes, auto-compaction, manual compaction, image attachments, slash command autocomplete, and `extension_ui_request` dialogs directly from the UI.

## Python

Notebooks run on a bundled CPython build (`python-build-standalone`, pinned in `python-runtime.lock.json` with SHA-256 checksums). `npm run prepare:python` downloads and verifies it into `resources/python/` (cached in `.cache/python/`); `dev`, `build`, and `preview` run it automatically.

Each notebook binds to a vault-registered virtual environment and runs its own persistent detached kernel (`resources/notebook/worker.py`) over `fd 3`/`fd 4`.

## Data storage

Opening a clean folder as a vault creates only `<vault>/.piframe/piframe.db`. Everything else is created lazily when used:

| Path | Contents |
| :--- | :--- |
| `<vault>/.piframe/piframe.db` | SQLite (`node:sqlite`): vault UI settings, navigation history, session metadata cache, registered Python venvs & notebook bindings |
| `<vault>/.piframe/sessions/` | Vault-local `pi` chat sessions (JSONL, created on first chat) |
| `<vault>/.piframe/chat-media/` | Staged chat image attachments (created on first image attach) |
| `<vault>/.assets/` | Pasted images and inline editable SVG sketches (configurable, created on first asset) |
| `<userData>/recent-vaults.json` | Recently opened vaults list |
| `<userData>/piframe-config.json` | App-level `pi` binary path override and per-vault `.pi/` trust decisions |

## Repository layout

```text
src/
  core/       pure logic shared by main and renderer (markdown, notebook format, spreadsheet engine, sketch, theme)
  main/       Electron main process
    app-config.ts  app-level config & vault trust persistence in Electron userData
    pi/       headless `pi --mode rpc` discovery, trust, JSONL session store, hybrid process pool, image staging
    vault/    vault manager, SQLite, atomic file operations, assets, piframe-asset:// protocol, native Office I/O
    python/   bundled Python, virtual environments, persistent notebook kernels
  preload/    typed `window.piframe` contextBridge
  renderer/   React 19 UI (workspace editors, file tree sidebar, side chat, notebook, settings)
  shared/     IPC channel registry and shared types
resources/    app icon, entitlements, bundled Python, notebook worker
scripts/      Python runtime preparation
tests/        Vitest suites
```

## Development

Requirements: macOS on Apple Silicon, Node.js 22.19 or later, Xcode command line tools.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Run:

   ```bash
   npm run dev        # app with hot reload
   npm run typecheck  # main/preload and renderer TypeScript projects
   npm test           # Vitest
   npm run build      # production build into out/
   ```
