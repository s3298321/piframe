# Working with piframe

piframe is arranged around four pieces: a left ribbon for spaces, a folder tree, the main content pane, and a toggleable side chat backed by Pi.

## Folders and files

Opening a folder shows its real directory tree on the left.

- **Dotfiles:** Visibility is controlled solely by **Show hidden files**. Core does not hide `.git`, `.piframe`, or `.DS_Store` behind special-case filters.
- **No forced extensions:** Creating a file with no extension keeps it extensionless; piframe never silently appends `.md`.
- **Open with…:** When more than one installed extension matches a file's extension (for example, `piframe-markdown` and `piframe-text-editor` on `.md`), right-click the file and choose **Open with…** to switch handlers or set a default for that folder.
- **Unhandled files:** When no installed extension claims a file type, piframe tells you plainly and links straight to **Settings → Extensions**.

## Side chat and selection quotes

Toggle the Pi side chat from the top-right title bar button. Every chat runs an embedded `@earendil-works/pi-coding-agent` session scoped to the open folder, with Pi's base tools (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`), built-in extensions (`mcp`, `codemode`, `tool-search`), and any tools provided by installed extensions.

- **Ask about this:** File-handler extensions such as `piframe-markdown`, `piframe-pdf`, `piframe-office`, and `piframe-text-editor` expose a selection quote action. Highlighting text sends a structured quote card into the side chat composer, carrying the file path and context so Pi knows what you are pointing at without cluttering your chat history.
- **Images:** Paste or attach images into the composer. Images are staged in a private temporary directory (`0o700`) outside your folder until Pi embeds previews in the JSONL session.

## Sessions and running `pi` CLI side-by-side

Chats are native Pi JSONL files stored in Pi's own session directory (see [Pi compatibility](./pi-compatibility.md)).

- One piframe window owns an open chat at a time; switching chats or closing the window releases it.
- You can still open the exact same session file in `pi` from a terminal. Because Pi appends to JSONL via tree branches, both branches stay intact on disk without custom lockfiles.
- External edits appear automatically in the session list and search while your open transcript remains on its current branch.

## Voice mode and dictation

Configure voice or dictation providers in **Settings → Chat** (or per-folder overrides in `<project>/.piframe/settings.json`, which require project trust). Voice sessions run with an isolated Pi session and microphone lease so concurrent chats do not collide on MCP servers.

## Integrated terminal

Open a local login shell inside the workspace with **View → Terminal**. Terminals use `node-pty` + `xterm.js`, resolve your macOS login-shell `PATH` (so Homebrew, `nvm`, `pi`, and local tools work even when launched from Finder), and clean up automatically when you close a tab, switch folders, or quit.

## Appearance and parked workspaces

Switch between **Bond** (dark), **Panda** (light), or **Match macOS** in **Settings → Appearance**.

When you install workspace extensions (such as `piframe-calendar`, `piframe-email`, or `piframe-opencourse`), their icons appear in the left ribbon. Switching between **Files** and other ribbon spaces parks inactive views in memory instead of unmounting them. Your scroll position, open editors, and zoom level stay exactly where you left them.

## Project trust

Before loading project-scoped extensions (`.pi/extensions/`), project MCP servers (`.pi/mcp.json`), project extension settings, or folder-level voice/dictation/title overrides, piframe checks Pi's `~/.pi/agent/trust.json`. The trust status for the open folder is shown in a single banner inside **Settings → Extensions**.
