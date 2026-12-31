# piframe Agent Guidelines

`piframe` is a minimal, local Electron workspace and extension platform built directly on the `@earendil-works/pi-coding-agent` SDK.

---

## 1. Core Architecture & Pi Parity

- **Embed Pi SDK directly in Electron Main:** Use `@earendil-works/pi-coding-agent` directly — never run headless `pi` RPC child processes, Electron `utilityProcess`, or a custom Pi fork.
- **100% bidirectional compatibility with `pi` CLI / TUI:** Anything configured, installed, or generated in `pi` must work in `piframe` and vice versa (except piframe-only UI or TUI-only extensions). Share `~/.pi/agent/` (or `PI_CODING_AGENT_DIR`) and `<vault>/.pi/`.
- **Zero built-in file viewers and zero bundled extensions:** Core ships with no file viewers/editors and no bundled extensions. Unhandled files show `"This file format can't be opened"` with a shortcut to **Settings → Extensions**.
- **Strict core agnosticism:** `src/` must NEVER hardcode knowledge, wording, buttons, or hooks for any individual extension. Core exposes generic interfaces only (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`, `fileLayer`, `VaultTreeNode.badge`, `FileTreeContextAction`, `FileWriteContext.sourceFilePath`, `ctx.files`, `ctx.settings`, `ctx.backend`).
- **Extension-to-extension decoupling:** Extensions must not couple to each other's internals (e.g., file viewers must know nothing about `piframe-private` encryption).
- **Base Pi tools only in core; don't intercept them:** Core exposes only Pi's base tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`). Do not add `tool_result` hooks that silently intercept built-in Pi tools on behalf of extensions — let the model choose between default and extension-provided tools.
- **Built-in Pi extensions parity:** Pass Pi's built-in replaceable extensions (`mcp`, `codemode`, `tool-search` with `{ builtin: true, replaceable: true }`) plus piframe's built-in replaceable workspace extensions (`awareness`: `get_active_file`, `get_navigation_history`, `get_active_workspace`, `/awareness`; `navigation`: `list_workspaces`, `open_file`, `open_workspace`) to `DefaultResourceLoader` so SDK sessions match `pi` CLI while exposing core workspace awareness and navigation. Give each `AgentSession` (including voice delegation) its own `DefaultResourceLoader` so concurrent sessions don't collide on MCP servers.

---

## 2. Dependency Policy (Strict Audit & Build-From-Scratch Default)

- **Audit every dependency before adding or keeping it:** Only use dependencies that are **well-maintained, regularly updated, robust, and effectively industry standard** for the task at hand (strong ecosystem adoption, active maintenance, clean security and license posture — no dubious, abandoned, or single-maintainer wrapper packages).
- **Implement from scratch by default:** If no dependency clearly meets that bar — or for build wrappers, parsers, format codecs, crypto, or focused utilities — **code it from scratch**, even when complex. Examples already self-implemented in this repo:
  - Custom Vite Electron dev/build runner (`scripts/electron.mjs`, replacing `electron-vite`)
  - Zero-dependency `.docx`/`.doc`/`.xlsx`/`.xls` (ZIP/OOXML/CFB/BIFF8) I/O, formula engine, and PDF export (`piframe-office`)
  - Zero-dependency post-quantum encryption via `node:crypto` (`piframe-private`)
  - Stdlib-only persistent Python kernel (`piframe-notebook/resources/worker.py`)
  - Zero-SQLite atomic JSON state/settings stores (`PiframeStateStore`)
- **Ask when truly huge:** If coding from scratch would be *extremely* complex (e.g., a massive spec or rendering engine with high maintenance cost), ask the user whether implementing from scratch is worth it before committing to a dependency.
- **Electron `dependencies` vs. `devDependencies`:**
  - Root `dependencies` MUST contain **only** runtime-externalized Electron Main packages (`@earendil-works/pi-*`, `node-pty`). Native modules must be unpacked in `electron-builder.yml` (`asarUnpack`).
  - All Vite-bundled renderer/extension packages (`react`, `react-dom`, `dompurify`, `katex`, `markdown-it`, `shiki`, `@xterm/*`, `@codemirror/*`, `@tiptap/*`, `pdfjs-dist`, etc.) belong in `devDependencies` so `electron-builder` does not duplicate raw `node_modules` inside the packaged app.
- **Keep trees minimal & clean:**
  - Do not install `@types/*` packages when the upstream library ships first-party TypeScript types (e.g., `dompurify`, `katex`, `markdown-it`).
  - Do not install redundant sub-packages already re-exported by umbrella kits (e.g., `@tiptap/starter-kit`, `@tiptap/extension-table`, `@tiptap/extension-text-style`).
  - Keep Pi extension entries (`pi.extensions`) **zero-runtime-dependency** (either pure TS/Node stdlib or a pre-bundled zero-dep ESM file) so they run cleanly in vanilla `pi` CLI.
- **Never bundle or download Python:** Python extensions (`piframe-notebook`, `piframe-opencourse`) must only discover and use existing Python 3 environments on the user's machine; disable execution when none is selected.

---

## 3. Storage Layout, Sessions & Security
  
- **Strict `.pi/` vs. `.piframe/` boundary (two-tier extension storage):**
  - `~/.pi/agent/` (or `PI_CODING_AGENT_DIR`): standard Pi global files (`auth.json` `0o600`, `models.json`, `settings.json`, `trust.json`, `mcp.json`, `mcp-auth.json`, `extensions/`, `skills/`), plus Pi-shared extension tiers (`target: 'pi'`) strictly for features active in both vanilla `pi` and `piframe`: `piframe-extension-settings/`, global-only `piframe-extension-secrets/` (`0o600`), and `piframe-extension-data/<ext-id>/`.
  - `<vault>/.pi/`: Pi project files (`settings.json`, `mcp.json`, `extensions/`, `skills/`), plus Pi-shared extension tiers (`target: 'pi'`): trust-gated `piframe-extension-settings/` and git-committable `piframe-extension-data/<ext-id>/`. Never store extension data inside `.pi/extensions/`.
  - `~/.piframe/` (`PIFRAME_HOME` override): piframe-only global `settings.json`, `recent-vaults.json`, plus piframe-only extension tiers (`target: 'piframe'`, default for `ctx.settings`): `extension-settings/`, global-only `extension-secrets/` (`0o600`), and `extension-data/<ext-id>/`.
  - `<vault>/.piframe/`: piframe-only vault files ONLY — git-committable partial override `settings.json` (vault wins over global; sensitive provider overrides require Pi project trust), auto-gitignored `state.json` (per-window UI layout, navigation history, unread flags; write lazily so opening a folder doesn't dirty it; core `.piframe/.gitignore` covers `state.json` only, and extensions manage their own `.gitignore` under `extension-data/<ext-id>/`), trust-gated `extension-settings/<ext-id>.json` (store in-vault Python paths vault-relative), and `extension-data/<ext-id>/` (piframe-only runtime state/assets, written lazily).
  - `'piframe'` and `'pi'` targets are independent, non-merged channels (never merged across tiers). Vault trust detection (`src/main/pi/trust.ts`) gates `.pi/piframe-extension-settings/`, `.piframe/extension-settings/`, and provider overrides in `.piframe/settings.json` using upstream `trust.json`.
  - Never reintroduce SQLite (`node:sqlite`); use atomic JSON writes.
- **Native Pi JSONL sessions:**
  - Resolve session dir with exact Pi CLI precedence: `PI_CODING_AGENT_SESSION_DIR` (expanding `~`) → `sessionDir` in Pi settings → `~/.pi/agent/sessions/<encoded-cwd>/`. Always filter by header `cwd` matching the open vault (custom `sessionDir` is flat).
  - Never add custom session lockfiles (Pi appends JSONL concurrently via tree branches).
  - Detect external session edits by comparing the last JSONL entry ID against in-memory `SessionManager.getEntry(id)` — never rely on `mtime` alone (breaks on compaction and idle `appendEntry`).
  - Stage chat images in a per-process `0o700` temp directory (never inside the vault) and keep them until Pi embeds previews or the session/app closes.
- **Path & Electron security:**
  - Validate and canonicalize all vault paths; block traversal and escaping symlinks (resolve closest existing ancestor when targets don't exist yet).
  - Core vault operations must NOT hard-code excluding `.piframe`, `.git`, or `.DS_Store` — dotfile visibility is controlled solely by **Show hidden files**. Extension path guards MUST block `.pi/` and `.piframe/`.
  - Keep `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Plaintext API keys and secrets (`resolveSecret`) stay in Main/Pi runtime only — never pass them to the renderer.
  - `piframe-private` encryption must remain post-quantum (`node:crypto` `scrypt` + `HKDF-SHA-512` + `AES-256-GCM`), decrypting only in Main memory with zero disk cache and zero Pi tools.

---

## 4. Design System (`@piframe/ui`) & UI/UX Standards

- **Use `@piframe/ui` primitives first:** Both the host app and extensions must use `@piframe/ui` (`@piframe/ui/react`, `@piframe/ui/dom`, `@piframe/ui/core`, tokens) instead of inventing custom buttons, inputs, dialogs, menus, or badges. Respect **Bond** (dark) and **Panda** (light) CSS variables.
- **Filled buttons must have visible borders:**
  - Apply `border: 1px solid var(--border)` (or `var(--err-border)` for danger) and `background-clip: padding-box` across the app and all extensions. Never match border color to accent fill.
  - Disabled filled buttons keep full-opacity borders (`opacity: 1`) and dim fill/text via `color-mix(...)` rather than blanket `opacity: 0.5`.
  - Ghost buttons use `1px solid transparent`; quiet inline disclosure toggles (e.g., chat tool-call summary) stay backgroundless and brighten text/icon on hover.
- **Unified pane headers & control sizing:**
  - Sidebar header, chat headers, workspace extension top bars, and file-handler extension headers share `var(--pane-heading-height, 40px)` (unified with `--pill-header-height`), symmetric `6px` top/bottom padding, `box-sizing: border-box`, and `border-bottom: 1px solid var(--pane-divider)` (no duplicate `border-top` on adjacent toolbars). File/pane titles use `14px` (`font-weight: 600`).
  - Inline buttons, inputs, and selects align at `28px` height (`0.78rem`). Use `font-weight: 500` (avoid `550`, which macOS snaps to 600).
- **Settings modal invariants:**
  - Canonical tab order: `Providers` → `Chat` → `Appearance` → `Dictionary` → `Extensions` → `MCP` → `Codemode` → extension `settingsTabs` (alphabetical by label) → `Updates` → `About`. Extensions cannot modify built-in tabs.
  - Scoped tabs use `<SettingsHeader>` with right-aligned `<SettingsScopeSwitch />` labeled **`This Vault`** (`folder` icon, listed first and default when a trusted vault is open) and **`Global`** (`globe` icon). Keep `scrollbar-gutter: stable` on `.settings-modal-content`.
  - Trust banner belongs in **Settings → Extensions** only (thin single-row green/red banner). Initial focus on `VaultTrustDialog` starts on **`Don't trust`**.
  - **MCP Settings tab must stay static on open** — never auto-probe or spawn MCP servers until the user clicks Check/Connect.
- **Parked workspace state preservation:**
  - Switching left-ribbon spaces or internal views MUST preserve exact route, scroll offset, editors, and zoom. Park inactive views with `position: absolute; inset: 0; visibility: hidden; pointer-events: none` + `inert` + `aria-hidden="true"` — never unmount or use `display: none`.
  - Any `document`/`window` listener (`keydown`, `mouseup`, etc.) inside a parked view MUST bail out when inactive or inside `[inert]`.
- **File tree, menus & layout details:**
  - Never auto-append `.md` to extensionless filenames. Show **Open with…** only when `>1` handler matches.
  - Use concise action labels (`Delete`, `Duplicate`, `Make Private` / `Make Non-Private`, no redundant `Save now` items when autosave + `Cmd/Ctrl+S` exist).
  - Multi-select: `Cmd/Ctrl`+click must NOT automatically pull in the currently open file; only `Shift`+click may use it as a range anchor.
  - Pane resizing must use drag deltas (`startWidth + (move.clientX - startX)`), never raw `clientX`.
  - Keep **View → Terminal** minimal (no TitleBar button; gate empty-tab auto-spawn strictly on `visible` transitioning `false → true`).

---

## 5. Extension Authoring & Renderer Gotchas

- **Dual-mode Pi + piframe manifest:** Standard Pi package (`"pi": { "extensions": [...] }`) plus optional `"piframe"` (`apiVersion: 1`) manifest. Load UI modules directly as native ESM via `piframe-ext://<id>/<path>` (`export default function mount(container, ctx) => cleanup`), not iframes. Prefer packaging domain workflow prompts as on-demand Pi Skills (`"pi": { "skills": ["./skills"] }`) rather than unconditional system prompt injection.
- **Extension SVG icons in `<img>`:** `LeftRibbon` and `SettingsModal` render icons via `<img>`, where `stroke="currentColor"` turns black. Hardcode `width="16" height="16"` and `stroke="#8a8a94"`.
- **Style hot-reload cleanup:** Ref-count injected `<style id="...">` tags on mount, overwrite `existing.textContent` on acquire (so Extension Reload picks up CSS edits), remove on final unmount, and wrap base element resets in `:where(...)`.
- **Pure-ESM `main.mjs`:** When bundling any CJS dependency into an extension's `main.mjs`, inject `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);` via Rollup/Vite banner.
- **Prototype-preserving `fileLayer` proxy:** Never shallow-spread (`{ ...layer }`) an extension-supplied class instance; wrap with a `Proxy` preserving prototype methods and `this` binding.
- **Extension view-state across file switches:** `<ExtensionMount>` keys on file path and unmounts on switch. Persist extension prefs via `ctx.settings` (project scope with user fallback + sync `localStorage` cache) and non-dirtying per-file view state (e.g., active Excel sheet) in `localStorage` without writing the file.
- **Rich chat quotes (`Ask about this`):** Populate `quote.meta.label` (card header) and `quote.meta.context` (IDs + tool hints) so `SideChatPanel` renders meaningful labels and Pi receives structured context that stays hidden in displayed history.
- **Live UI reactivity on Pi tool & external mutations:** Every Pi tool mutation MUST emit a change event to the renderer (`ctx.emit(...)` / `globalThis.__PIFRAME__?.emit(...)`), and every mounted view/modal (not just top-level lists) MUST subscribe and reflect updates immediately without requiring an extension reload. File handlers MUST subscribe to `ctx.onExternalChange` and auto-reload when clean (or show a conflict banner when dirty). Never let a parallel status/metadata RPC returning an unchanged state (e.g., an already-locked privacy check resolving faster than a disk-backed snapshot read) bump sequence/epoch counters and drop an in-flight data refresh — only invalidate epochs on actual state transitions (e.g., unlocked → locked). Add a regression test simulating out-of-order RPC resolution while an item/view is open.
- **CodeMirror 6 block widgets:** Keep `margin: 0` on all CM6 block widgets (use inner padding/flex sizing) and register `lineNumberWidgetMarker` to prevent gutter line-number drift.

---

## 6. Electron & macOS Lifecycle Rules

- **macOS traffic lights:** Never set custom `trafficLightPosition` on 38px `titleBarStyle: 'hiddenInset'` windows.
- **Smooth Welcome → Workspace transition:** Never resize the welcome window in place. Spawn a hidden workspace window, hydrate theme/vault/extensions, coordinate reveal via `createWindowRevealGate` (`ready-to-show` + 2 `rAF`s), then show workspace and destroy welcome. Keep welcome windows solid-opaque (never `vibrancy: 'under-window'`).
- **Prevent macOS Dock zombie processes (`src/main/shutdown.ts`):** Handle `SIGTERM`, `SIGINT`, and `SIGHUP` with bounded `shutdownServices()` (1500ms timeout) followed by `app.exit(0)`. Isolate each disposer in `try/catch`, emit `session_shutdown` before `session.dispose()` (prevents leaked stdio MCP child processes), dispose window PTYs on close/reload/vault switch/quit, and resolve macOS login-shell `PATH` (`resolveHostPath()`) for Finder-launched binaries.

---

## 7. Development, Build & Verification

- **Node.js `>= 22.19.0` required:** Verify `node -v` before running Vite 8 / Vitest 5 / TypeScript; if the default shell resolves an older Node (e.g., v18), prepend Node 22+ (e.g., from `nvm`) to `PATH`.
- **Verification commands:**
  - After editing `packages/piframe-ui`: `npm run build:ui && npm run test:ui`
  - After editing `packages/piframe-navigation`: `npm run build:navigation && npm run test:navigation`
  - Root app: `npm run typecheck && npm test && npm run build`
  - After editing any extension (`extensions/<ext>`): run `npm run typecheck && npm test && npm run build` inside that extension directory. Extension UIs load gitignored `dist/piframe/*.mjs` bundles; reload via **Settings → Extensions → Reload** (restart Electron for `out/main/` changes).
- **Repo & test hygiene:**
  - Always delete merged feature branches on GitHub (`--delete-branch` or `git push origin --delete <branch>`) and locally after merging a PR.
  - Never run `git checkout` on older commits to inspect history (other concurrent threads may share the worktree) — use `git show <commit>:<path>`.
  - Vitest returns `""` for `.css?inline` imports; read CSS files via `fs.readFileSync` in tests asserting stylesheet rules.
  - If `rg` is unavailable/blocked in the shell sandbox, use `grep` or `git grep`.
