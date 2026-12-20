# piframe

piframe is a local-first desktop workspace for markdown notes and documents, with an AI agent built in. It is an Electron app on top of the upstream [pi](https://github.com/earendil-works/pi) agent SDK.

You open a folder (a "vault"), edit its files, and chat with an agent about them. The agent sees only the files and folders you explicitly add to its context.

Status: initial version (0.1.0). macOS on Apple Silicon is the only supported platform for now.

## Features

### Workspace

- File tree sidebar with create, rename, move, delete, drag-and-drop import, and reveal in Finder. The tree updates on file system changes.
- Editors and viewers by file type:
  - Markdown (`.md`, `.markdown`): CodeMirror-based editor that renders formatting, KaTeX math, Shiki code highlighting, pasted images, and inline vector sketches.
  - Code and plain text: CodeMirror with language support for JS/TS, Python, C/C++, CSS, HTML, and markdown.
  - Jupyter notebooks (`.ipynb`): cell editing and execution on a persistent Python kernel.
  - Word (`.docx`, `.doc`): rich text editor (TipTap), PDF export, conversion of `.doc` to `.docx`.
  - Spreadsheets (`.xlsx`, `.xls`): grid editor with formulas (multi-sheet references, cycle detection, Excel number formats), clipboard, undo/redo.
  - PDF: virtualized viewer with zoom and selectable text.
  - Images and video.
- Saves are atomic and refuse to overwrite a file that changed on disk since it was opened (SHA-256 check).
- "Ask about this": select text in any document or PDF and send it to the chat as a quote.
- Themes: Bond (dark), Panda (light), and System. Adjustable reading size.

### Agent

- Side chat with multiple sessions per vault: create, rename, delete, full-text search.
- Model and thinking-level selection. Providers come from upstream pi (API keys and OAuth logins), plus:
  - custom OpenAI-compatible endpoints (Ollama, LM Studio, vLLM, SGLang, others) with model discovery;
  - a local llama.cpp router (`llama serve`), with loading and unloading of GGUF models.
- Tools available to the agent:
  - upstream pi tools (`read`, `write`, `edit`, `bash`, `grep`, `find`, `ls`), restricted to the context scope;
  - workspace tools: `get_active_file`, `get_navigation_history`, `list_context_scope`;
  - browser tools on Electron's Chromium: `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_screenshot` (http and https URLs only);
  - `ask_questions`, which shows the user a multi-step questionnaire in the chat and waits for the answers.
- Vault plugins: pi extensions (`.ts`, `.js`, `.mjs`, or a folder with an `index` file) placed in `<vault>/.piframe/plugins/` are loaded into the vault's sessions.

### Voice

- Dictation into the chat composer.
- Voice mode: a voice-to-voice conversation (OpenAI Realtime over WebRTC) that hands tasks to the pi agent and keeps the transcript in the chat session.

## Context isolation

Problem: a vault often holds private files next to the ones you want the agent to work on. If the agent can run `bash` or `grep` on the vault, it can read everything.

Example: you add `notes/project/` to the context, but `journal/` sits in the same vault. Without isolation, `grep -r password .` run by the agent would search `journal/` too.

Solution: everything in a vault is excluded by default. You add files or folders to the context explicitly (children inherit from folders; assets referenced by an included markdown file are included automatically). Every agent tool enforces this list:

- File tools (`read`, `write`, `edit`, `grep`, `find`, `ls`) and the workspace tools see only included paths. Excluded names never appear in results.
- `bash` runs in a shadow workspace: only included paths are copied into a temporary root (APFS copy-on-write clones), the command runs under a macOS Seatbelt profile (`sandbox-exec`) that denies access to the real vault and sensitive home folders, and allowed changes are synced back afterwards.
- Browser tools accept only http and https URLs, so the browser cannot be used to open vault files.

## Python

Notebooks run on a bundled CPython build (python-build-standalone, pinned in `python-runtime.lock.json` with SHA-256 checksums). `npm run prepare:python` downloads and verifies it into `resources/python/` (cached in `.cache/python/`); `dev`, `build`, and `preview` run it automatically.

Each notebook is bound to a virtual environment registered in the vault. piframe can create and repair these environments. Each notebook gets its own kernel process (`resources/notebook/worker.py`), and cells run in order.

## Data storage

All piframe data for a vault lives inside the vault, in `<vault>/.piframe/`:

| Path | Contents |
| --- | --- |
| `piframe.db` | SQLite (`node:sqlite`): vault settings, context allowlist, navigation history, session metadata, registered environments |
| `sessions/` | pi chat sessions (JSONL) |
| `auth.json` | provider API keys and OAuth credentials for this vault |
| `models.json` | custom providers and endpoints |
| `plugins/` | vault plugins |

Pasted images and sketches go to `<vault>/.assets/` by default (configurable). Sketches are self-contained SVG files with their editable data embedded.

## Repository layout

piframe is a standalone Electron app depending on the published `@earendil-works/pi-coding-agent`, `@earendil-works/pi-ai`, and `@earendil-works/pi-agent-core` packages.

```
src/
  core/       pure logic shared by main and renderer (markdown, notebook format, spreadsheet engine, sketch, theme)
  main/       Electron main process
    pi/       agent sessions, context-isolated tools, auth, custom providers, llama.cpp, plugins, browser tools
    vault/    vault manager, SQLite, file operations, context scope, assets, office formats (docx, doc, xlsx, xls)
    python/   bundled Python, virtual environments, notebook kernels
    voice/    dictation and voice mode providers
  preload/    typed `window.piframe` bridge
  renderer/   React UI (workspace editors, sidebar, side chat, notebook, settings, voice)
  shared/     IPC channel registry and shared types
resources/    app icon, entitlements, notebook worker
scripts/      Python runtime preparation
tests/        Vitest suites
```

## Development

Requirements: macOS on Apple Silicon, Node.js 22.19 or later, Xcode command line tools. Electron 44 is installed as a dev dependency.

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

`electron-builder.yml` describes the macOS arm64 DMG (unsigned, with microphone permission). `electron-builder` is not a pinned dependency yet; run it after `npm run build`.
