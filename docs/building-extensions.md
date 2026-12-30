# Building extensions

A piframe extension is a standard Pi extension package (`"pi": { "extensions": [...] }`) with an optional `"piframe"` field in `package.json` (or a sibling `piframe.json`). Vanilla `pi` TUI ignores `"piframe"` completely, so one package works in both environments.

## Manifest structure

```json
{
  "name": "my-piframe-extension",
  "version": "0.1.0",
  "type": "module",
  "pi": {
    "extensions": ["./index.ts"],
    "skills": ["./skills"]
  },
  "piframe": {
    "apiVersion": 1,
    "topics": ["Science", "Writing"],
    "main": "./dist/piframe/main.mjs",
    "fileHandlers": [
      {
        "id": "my-viewer",
        "label": "My Viewer",
        "extensions": [".myext"],
        "entry": "./dist/piframe/viewer.mjs"
      }
    ],
    "workspaces": [
      {
        "id": "my-space",
        "label": "My Space",
        "icon": "./resources/icon.svg",
        "entry": "./dist/piframe/workspace.mjs"
      }
    ],
    "chatBlocks": [
      {
        "id": "my-block",
        "toolNames": ["my_tool"],
        "requestTypes": ["my_ext.prompt"],
        "entry": "./dist/piframe/block.mjs"
      }
    ],
    "settingsTabs": [
      {
        "id": "my-settings",
        "label": "My Extension",
        "icon": "./resources/icon.svg",
        "entry": "./dist/piframe/settings.mjs"
      }
    ],
    "titleBarItems": [
      {
        "id": "my-widget",
        "label": "My Widget",
        "entry": "./dist/piframe/titlebar-widget.mjs",
        "windows": "all",
        "order": 10
      }
    ]
  }
}
```

### Surfaces

- **`fileHandlers`:** Opens matching files in the main pane. Supports `extensions`, `filenames`, `extensionless: true`, and `priority` (`"default"` or `"fallback"`).
- **`workspaces`:** Adds a top-level space icon to the left ribbon (with optional numeric `order`). Inactive workspaces stay parked in memory.
- **`chatBlocks`:** Renders custom interactive cards inside the Pi side chat for specific `toolNames` or `requestTypes`.
- **`settingsTabs`:** Adds a tab to Settings alphabetically after **Codemode** and before **Updates** / **About**. Extensions cannot modify built-in tabs.
- **`titleBarItems`:** Mounts a compact widget in the title bar's left zone (between the window controls and centered title). Supports `windows: "main"` (default; moves automatically if the primary window closes) or `"all"` (projected across every open workspace window, synced via your `main` backend and `ctx.emit`), plus optional numeric `order`.
- **`fileLayer`:** Transparently intercepts vault file reads/writes in the main process (used by `piframe-private`).
- **`main`:** Optional pure-ESM Node module loaded in the Electron main process for privileged work (local Python kernels, binary parsers, crypto).
- **`topics`:** Optional string array of work-type tags (for example `"Science"`, `"Study"`, `"Coding"`, `"Office"`, `"Writing"`, `"Analysis"`, `"Planning"`, `"Privacy"`). Official `piframe-*` packages use these tags to populate the first-run onboarding topic cloud and `/extensions` directory search.

## Renderer module contract

Renderer UI modules are loaded directly as native ES modules over `piframe-ext://<extensionId>/<path>`. No iframes. Export a default `mount` function returning a cleanup callback:

```ts
export default function mount(container: HTMLElement, ctx: FileHandlerContext) {
  const root = document.createElement('div')
  root.textContent = ctx.filePath ?? 'Ready'
  container.appendChild(root)

  return () => {
    root.remove()
  }
}
```

Each surface receives its own typed context (`FileHandlerContext`, `WorkspaceExtensionContext`, `ChatBlockContext`, `SettingsTabExtensionContext`, `TitleBarItemExtensionContext`, or `FileLayerPromptContext`). Key host primitives:

- **`ctx.files`:** Format-agnostic vault operations (`stat`, `readText`, `readBytes`, `writeText`, `writeBytes`, `getAssetUrl`). Core enforces path canonicalization and blocks `.pi/` and `.piframe/`.
- **`ctx.settings`:** Two-tier per-extension settings and secret management (`target: 'piframe'` by default, or `target: 'pi'` for settings shared with vanilla `pi` CLI). Plaintext secrets stay in main memory and are never sent to renderer modules.
- **`ctx.rpc`:** Typed RPC bridge (`ctx.rpc.call`, `ctx.rpc.onEvent`) to handlers registered by your `main` entry.
- **`ctx.chat.askAbout(quote)`:** Sends structured selection quotes (`quote.meta.label` + hidden `quote.meta.context`) into the side chat composer (available on `FileHandlerContext` and `WorkspaceExtensionContext`).

## Design system and renderer rules

- **Use `@piframe/ui` primitives and CSS variables:** Respect **Bond** (dark) and **Panda** (light) tokens (`--fg`, `--muted`, `--bg`, `--card`, `--border`, `--accent`, etc.) so your UI switches themes cleanly.
- **Icons in `<img>`:** Ribbon and Settings render icons via `<img>`, where `stroke="currentColor"` renders black. Set explicit `width="16" height="16"` and `stroke="#8a8a94"` in SVG icons.
- **Hot-reload safe styles:** Reference-count injected `<style id="...">` elements on mount, overwrite `existing.textContent` on acquire (so **Settings → Extensions → Reload** picks up CSS edits), and remove the tag on final unmount.
- **Parked views:** Any `window` or `document` listener inside a workspace must bail out when inactive or inside `[inert]`.
- **Live UI updates on agent & external changes:** When a Pi tool mutates extension data, always emit a change event to the renderer (`ctx.emit(...)` / `globalThis.__PIFRAME__?.emit(...)`), and make sure *every* mounted view and detail modal subscribes and derives displayed fields from the latest state so changes appear immediately (especially in Voice Mode) without needing an extension reload. For `fileHandlers`, subscribe to `ctx.onExternalChange` and reload cleanly on hash changes when not dirty (or surface a conflict banner when dirty). Avoid parallel status/metadata checks cancelling in-flight data refreshes when state hasn't actually transitioned (only bump invalidation epochs on real transitions such as unlocked → locked).

## Keeping vanilla `pi` CLI compatibility

- Keep your `pi.extensions` entry (`./index.ts` or pre-bundled ESM) free of runtime npm dependencies so `pi` CLI loads it cleanly without a build step.
- Guard piframe-only chat interactions with `ctx.ui?.piframe?.requestChatBlock(...)`, falling back to standard `ctx.ui.*` prompts in TUI.
- Package domain workflow instructions as on-demand Pi skills (`"pi": { "skills": ["./skills"] }`) instead of injecting large blocks into every system prompt.

## Optional directory screenshots

Extensions listed in `extensions/` can optionally include a preview screenshot that the site picks up automatically during build and displays on the `/extensions` directory card. Skip this for headless or background extensions (such as `piframe-private` or `piframe-ask-questions`).

- **Convention (no manifest change needed):** place `screenshot.png` (or `.webp` / `.jpg`) at the extension root, or provide a theme pair as `screenshot-dark.png` and `screenshot-light.png`.
- **Manifest override:** declare `"screenshot"` under `"piframe"` in `package.json` as a relative path string (`"./screenshot.png"`) or an object (`{ "dark": "./screenshot-dark.png", "light": "./screenshot-light.png", "alt": "..." }`).

Keep screenshot files outside the npm `"files"` allowlist so published packages stay lightweight.

See [Storage and privacy](./storage-and-privacy.md) for how extension settings, data, and secrets are laid out on disk.
