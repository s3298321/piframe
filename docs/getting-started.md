# Getting started with piframe

piframe is a local-first Mac desktop workspace built directly on the [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) SDK. It opens ordinary folders on your disk, shares its configuration and sessions with the `pi` CLI, and ships with zero built-in file viewers—you install only the extensions you want.

## Install

1. Download `piframe-mac-arm64.dmg` from [piframe.dev/download](https://piframe.dev/download). piframe runs on Apple silicon Macs with macOS 13 Ventura or later.
2. Open the disk image and drag **piframe** into **Applications**.
3. Open piframe from Applications or Spotlight. Releases are signed and notarized with Apple Developer ID.

## Connect a model provider

If you already use `pi` in the terminal, piframe picks up your existing `~/.pi/agent/auth.json`, `models.json`, and `settings.json` automatically—no second login required.

Otherwise:

1. Open **Settings** (`⌘,`) and go to **Providers**.
2. Sign in with an OAuth/device-code provider, add an API key, or configure a custom OpenAI/Anthropic-compatible endpoint.

Credentials are stored in `~/.pi/agent/auth.json` (`0o600`), the exact file `pi` CLI reads. Plaintext keys stay in the main process and are never exposed to renderer views.

## Open a folder

Choose **Open Folder…** from the welcome window or **File → Open Folder…** to open any directory on your Mac as a workspace (a "vault"). piframe does not import, copy, or lock your files into a proprietary database.

If a folder contains project-level `.pi/` or `.piframe/` configuration, piframe asks whether you trust the project before loading project extensions or project provider overrides. The trust dialog defaults to **Don't trust**, and the decision is stored in Pi's `~/.pi/agent/trust.json`.

## Install your first extensions

piframe intentionally ships with **zero built-in file viewers** and **zero bundled extensions**. Until you install a file-handler extension, selecting a file in the sidebar shows:

> This file format can't be opened

with a shortcut to **Settings → Extensions**.

To add basic Markdown and plain-text/code editing:

1. Open **Settings → Extensions**.
2. Choose **Global** (available in every folder) or **This Vault** (only for the currently open trusted folder).
3. Install `npm:piframe-markdown` and `npm:piframe-text-editor`.

You can do the exact same thing from a terminal using the `pi` CLI:

```bash
pi install npm:piframe-markdown
pi install npm:piframe-text-editor
```

See [Extensions](./extensions.md) for all thirteen first-party extensions, or [Working with piframe](./working-with-piframe.md) for the daily workflow.

## Keep piframe up to date

piframe includes a built-in updater in **Settings → Updates**:

- Press **Check for updates** to check GitHub Releases manually.
- Automatic background checks are **off by default**. While off, piframe never contacts GitHub on its own.
- When a new release is found, an **Update** control appears in the title bar. **Install and restart** downloads `piframe-mac-arm64.dmg`, verifies its SHA-256 digest and code signature, stages the new bundle beside the current app, and swaps on quit.

If a turn is still streaming or a voice/dictation session is active, piframe waits before restarting.
