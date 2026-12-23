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
- **Vault-local sessions:** Chat transcripts are saved as JSONL in `<vault>/.piframe/sessions/` with full-text search, renaming, deletion, model/thinking selectors, queue modes, image attachments, and compaction.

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
- **Extension Settings & Secrets (`ctx.settings`)**: Host-managed per-extension storage: global settings in `~/.pi/agent/extension-settings/<ext-id>.json`, trusted vault overrides in `<vault>/.pi/extension-settings/<ext-id>.json`, and global-only secrets (`0o600`, supporting Pi's `$ENV_VAR` and `!command` indirection) in `~/.pi/agent/extension-secrets/<ext-id>.json`.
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
