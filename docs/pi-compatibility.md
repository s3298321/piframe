# Pi compatibility

piframe embeds [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) directly inside the Electron main process. It does not spawn headless `pi` RPC child processes or maintain a forked agent runtime. The goal is 100% bidirectional compatibility with `pi` CLI: anything you configure, install, or run in `pi` works in piframe, and vice versa (except piframe-only GUI or TUI-only extensions).

## Shared configuration (`~/.pi/agent/` and `<project>/.pi/`)

piframe reads and writes Pi's own directories using Pi's own `ModelRuntime`, `DefaultPackageManager`, `SettingsManager`, and `ProjectTrustStore`:

- **Global directory:** `~/.pi/agent/` (or `PI_CODING_AGENT_DIR` when set)
  - `auth.json` (`0o600`). API keys and OAuth/device-code logins
  - `models.json`. Custom OpenAI/Anthropic-compatible provider endpoints
  - `settings.json`. Global settings and installed packages
  - `trust.json`. Approved project folders
  - `mcp.json` / `mcp-auth.json`. MCP servers and auth
  - `extensions/` and `skills/`. Global Pi extensions and skills
- **Project directory:** `<project>/.pi/`
  - `settings.json`, `mcp.json`, `extensions/`, `skills/`

piframe-only UI preferences and window state live separately in `~/.piframe/` and `<project>/.piframe/` so they never pollute Pi's files. See [Storage and privacy](./storage-and-privacy.md) for the full map.

## Tools and built-in extensions

Every piframe session is created with `createAgentSession` using:

- **Pi's seven base tools:** `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`. Core never silently intercepts or wraps base tools on behalf of extensions.
- **Pi's built-in replaceable extensions:** `mcp`, `codemode`, and `tool-search` (`{ builtin: true, replaceable: true }`), honoring `~/.pi/agent/mcp.json`, trusted `<project>/.pi/mcp.json`, and `-builtin:*` overrides in `settings.json`.
- **Installed extensions and skills:** Loaded via an isolated `DefaultResourceLoader` per session so concurrent chats and voice delegations never collide on MCP servers.

In **Settings → MCP**, the tab stays static when opened. piframe never auto-probes or spawns MCP servers until you click **Check** or **Connect**.

## Native JSONL sessions

piframe stores and reads native Pi JSONL session files with exact `pi` CLI precedence:

1. `PI_CODING_AGENT_SESSION_DIR` (expanding `~`)
2. `sessionDir` in Pi's `settings.json`
3. Default `~/.pi/agent/sessions/<encoded-cwd>/`

Because a custom `sessionDir` is flat, piframe filters sessions by header `cwd` matching the open folder. Note that a macOS app launched from Finder does not automatically inherit shell environment variables unless configured in your launch environment.

### Concurrent use with `pi` CLI

- piframe does not create custom session lockfiles.
- One piframe window owns an active chat at a time; switching chats or closing the window releases ownership.
- If you open the same JSONL file in `pi` CLI simultaneously, each process appends from its own current entry ID using Pi's tree structure. Both branches remain on disk.
- piframe detects external writes by comparing the last JSONL entry ID against in-memory `SessionManager.getEntry(id)`, updating the session list and search automatically while keeping your open transcript stable on its active branch.
