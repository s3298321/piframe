# piframe

piframe is a minimal, local-first Electron workspace and extension platform powered directly by the [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) SDK.

It behaves as a standard `pi` installation—managing global logins, custom providers, settings, packages, and project trust directly in `~/.pi/agent/` (or `PI_CODING_AGENT_DIR`) and `<vault>/.pi/`—so `piframe` and the `pi` CLI work seamlessly side-by-side.

## Architecture

### Zero Built-in File Viewers
piframe intentionally ships with **zero** built-in file viewers or editors. Selecting a file in the sidebar delegates rendering to whichever installed Pi extension registers a `fileHandler` for that file extension; otherwise piframe displays `"This file format can't be opened"` with a shortcut to **Settings → Extensions**.

Extensions receive format-agnostic vault primitives (`stat`, `readText`, `readBytes`, `writeText`, `writeBytes`, `getAssetUrl`) over `window.piframe.files`.

### Embedded Pi SDK (Full TUI Parity via GUI)
- **Global `~/.pi/agent/` compatibility:** API keys, OAuth/device-code logins, custom compatible endpoints (`models.json`), global packages (`settings.json`), and project trust (`trust.json`) are managed in **Settings → Providers** and **Settings → Extensions** using `pi`'s own `ModelRuntime`, `DefaultPackageManager`, `SettingsManager`, and `ProjectTrustStore`.
- **Base Pi tools & built-in extensions:** Sessions run via `createAgentSession` with base Pi tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), Pi's built-in replaceable extensions (`mcp`, `codemode`, `tool-search` — honoring `~/.pi/agent/mcp.json`, trusted `<vault>/.pi/mcp.json`, and `-builtin:*` overrides in `settings.json`), plus any tools registered by installed Pi extensions.

### Sessions and windows

piframe uses native Pi JSONL files. It checks `PI_CODING_AGENT_SESSION_DIR`, then `sessionDir` in Pi settings, then Pi’s default `~/.pi/agent/sessions/<encoded-cwd>/`. A macOS app launched from Finder may lack shell environment variables. Only sessions whose header identifies the open folder appear, even when two folders share a session directory.

One piframe window can own a chat at a time. Switch chats or close the window to release it. A separate Pi terminal can still open that file. Each process continues from its own current entry. Both branches stay on disk. The list and search reflect disk changes while the open transcript stays on its current branch. Reopening an idle chat follows Pi’s last entry in file order.

If a session disappears, piframe releases the claim, clears unread and search state, and blocks further edits. Pi can still write during a running turn, so wait for it to finish before deleting the file externally.

Images are staged in a private temporary directory. Drafts and failed submissions keep their images for retry. Once Pi supplies an embedded preview, piframe releases the temporary copy. Reopened chats read the images from JSONL.

### Settings and storage

- Global preferences and recent folders live in `~/.piframe/settings.json` and `~/.piframe/recent-vaults.json`. Set `PIFRAME_HOME` to change the directory.
- Folder overrides in `<vault>/.piframe/settings.json` take precedence over global preferences. Open With defaults and ribbon visibility apply to that folder. Voice, dictation and automatic title overrides require project approval in Pi. Unapproved folders use the global provider settings.
- Settings changes update open windows while each keeps its own pane layout. `<vault>/.piframe/state.json` stores layout, navigation history and unread flags. `<vault>/.piframe/.gitignore` excludes `state.json` from Git (extensions manage their own `.gitignore` under `extension-data/<ext-id>/` for generated or ephemeral files).
- If a settings file contains invalid JSON, Settings identifies the file. Repair or move it and retry the change. piframe leaves the damaged file intact.
- Extension storage is split cleanly into two independent tiers:
  - **Shared with vanilla `pi`** (for features active in both `pi` CLI and `piframe`): `<agentDir>/piframe-extension-{data,settings,secrets}/` and `<vault>/.pi/piframe-extension-{data,settings}/`.
  - **Piframe-only** (for UI/backend features only used by `piframe`): `~/.piframe/extension-{data,settings,secrets}/` and `<vault>/.piframe/extension-{data,settings}/`.

### Unified Pi + piframe Extensions
There is only one extension ecosystem: standard Pi extensions (in `~/.pi/agent/extensions/`, `<vault>/.pi/extensions/`, or installed via `pi install` / **Settings → Extensions**).

To progressively enhance `piframe` while remaining 100% compatible with vanilla `pi` TUI, a Pi extension simply adds an optional `"piframe"` field in its `package.json` (or sibling `piframe.json`) — completely ignored by vanilla `pi` TUI:

```json
{
  "name": "my-pi-extension",
  "pi": {
    "extensions": ["./index.ts"]
  },
  "piframe": {
    "apiVersion": 1,
    "main": "./piframe/main.mjs",
    "fileHandlers": [
      { "id": "md", "label": "Markdown", "extensions": [".md"], "entry": "./piframe/editor.mjs" }
    ],
    "workspaces": [
      { "id": "courses", "label": "Courses", "icon": "./piframe/icon.svg", "entry": "./piframe/workspace.mjs" }
    ],
    "chatBlocks": [
      {
        "id": "ask-questions",
        "toolNames": ["ask_questions"],
        "requestTypes": ["ask_questions.prompt"],
        "entry": "./piframe/questions.mjs"
      }
    ],
    "settingsTabs": [
      {
        "id": "my-settings",
        "label": "My Extension",
        "icon": "./piframe/icon.svg",
        "entry": "./piframe/settings.mjs"
      }
    ]
  }
}
```

- **Renderer UI (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`)**: Native ES modules served via `piframe-ext://<extensionId>/<path>` and mounted directly into the DOM via `export default function mount(container, ctx) { ... return () => cleanup() }`. Extension `settingsTabs` appear alphabetically after the built-in extension tabs (**MCP**, **Codemode**) and before **About** in Settings (extensions cannot modify built-in tabs).
- **Extension Settings & Secrets (`ctx.settings`)**: Host-managed two-tier per-extension storage with independent, non-merged targets:
  - Default `'piframe'` target (piframe-only UI/backend config): global settings in `~/.piframe/extension-settings/<ext-id>.json`, trusted vault overrides in `<vault>/.piframe/extension-settings/<ext-id>.json`, and global-only secrets (`0o600`, supporting Pi's `$ENV_VAR` and `!command` indirection) in `~/.piframe/extension-secrets/<ext-id>.json`.
  - Shared `'pi'` target (for features active in both vanilla `pi` and `piframe`): global settings in `~/.pi/agent/piframe-extension-settings/<ext-id>.json`, trusted vault overrides in `<vault>/.pi/piframe-extension-settings/<ext-id>.json`, and global-only secrets (`0o600`) in `~/.pi/agent/piframe-extension-secrets/<ext-id>.json`.
- **Pi Runtime Hooks**: Inside `index.ts`, check `ctx.ui?.piframe?.requestChatBlock(...)` for rich interactive chat blocks (falling back to standard `ctx.ui.*` in TUI), `globalThis.__PIFRAME__?.registerBackend(...)` for backend RPC handlers, and `globalThis.__PIFRAME__?.getSettings(extensionId)` for settings & secret resolution.

## Development

Requirements: Node.js 22.19 or later.

```bash
npm install
npm run dev        # Electron app with hot reload
npm run typecheck  # TypeScript checks (main/preload + renderer)
npm test           # Vitest suite
npm run build      # Production build into out/
```
