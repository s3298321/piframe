# Storage and privacy

piframe is local. Your folders stay plain directories on disk, sessions are native Pi JSONL files, and preferences are atomic JSON files. There is no SQLite database, no cloud account, and no telemetry.

## Directory layout

Storage is split strictly across Pi-shared directories (`.pi/`) and piframe-only directories (`.piframe/`). The two extension tiers (`target: 'pi'` and `target: 'piframe'`) are independent and never merged.

```text
~/.pi/agent/                         # Shared with pi CLI (override: PI_CODING_AGENT_DIR)
├── auth.json                        # API keys & OAuth logins (0o600)
├── models.json                      # Custom provider endpoints
├── settings.json                    # Global Pi settings & installed packages
├── trust.json                       # Trusted project folders
├── mcp.json / mcp-auth.json         # Global MCP servers
├── sessions/<encoded-cwd>/*.jsonl   # Native Pi chat sessions
├── extensions/  skills/             # Global Pi extensions & skills
├── piframe-extension-settings/      # Shared-with-pi extension config
├── piframe-extension-secrets/       # Global-only secrets (0o600)
└── piframe-extension-data/<ext-id>/ # Shared-with-pi extension data

<vault>/.pi/                         # Project-scoped Pi files
├── settings.json                    # Project Pi settings & packages (trust-gated)
├── mcp.json                         # Project MCP servers (trust-gated)
├── extensions/  skills/             # Project extensions & skills (trust-gated)
├── piframe-extension-settings/      # Trust-gated shared extension config
└── piframe-extension-data/<ext-id>/ # Git-committable shared extension data

~/.piframe/                          # piframe-only global state (override: PIFRAME_HOME)
├── settings.json                    # Global UI preferences (theme, layout, voice)
├── recent-vaults.json               # Recent folders list
├── updates.json                     # Opt-in update preference (automatic: false)
├── extension-settings/<ext-id>.json # Global piframe-only extension settings
├── extension-secrets/<ext-id>.json  # Global-only secrets (0o600)
└── extension-data/<ext-id>/         # Global piframe-only extension data

<vault>/.piframe/                    # piframe-only per-folder files
├── settings.json                    # Git-committable partial overrides (vault wins)
├── state.json                       # Per-window layout, history, unread (gitignored, written lazily)
├── .gitignore                       # Ignores state.json only
├── extension-settings/<ext-id>.json # Trust-gated per-folder extension settings
└── extension-data/<ext-id>/         # Lazy piframe-only extension runtime data
```

Opening a folder does not immediately write `<vault>/.piframe/state.json`. It is created lazily so browsing a clean Git repository does not dirty it.

If a settings JSON file becomes malformed, **Settings** tells you which file is invalid and leaves it untouched so you can repair or move it safely.

## Security boundaries

- **Electron isolation:** Renderer processes run with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- **Main-only secrets:** Plaintext API keys (`auth.json`) and extension secrets (`0o600`, supporting Pi's `$ENV_VAR` and `!command` indirection) are resolved only in the main process and Pi runtime. Never passed to the renderer.
- **Path containment:** All vault paths are canonicalized against the open folder; directory traversal and symlinks escaping the folder are blocked. Extension file helpers also block access to `.pi/` and `.piframe/`.
- **Image staging:** Images dropped or pasted into chat are staged in a per-process `0o700` temporary directory outside your folder and removed once Pi embeds previews or the session/app closes.
- **Private files (`piframe-private`):** When installed, `piframe-private` encrypts marked files and folders locally using `node:crypto` (`scrypt` + `HKDF-SHA-512` + `AES-256-GCM`), decrypting only in main-process memory with zero disk cache and zero Pi tools.

## Network connections

piframe sends no usage analytics and phones home to no server of its own. The only network connections the app makes are:

1. **Model, voice, and dictation providers you configure** in **Settings → Providers** or **Settings → Chat** (your prompts, tool outputs, and audio go directly to those providers under their policies).
2. **MCP servers and package installs you trigger** (via `npm` / `git` in **Settings → Extensions** or first-run onboarding, or MCP servers you connect).
3. **First-run extension catalog lookup.** On first launch before opening a vault, piframe queries the public npm registry (`registry.npmjs.org`) once to list official `piframe-*` extensions and their topic tags so you can pick extensions for your workflow. You can skip onboarding or run completely offline.
4. **GitHub Releases for app updates.** Only when you click **Check for updates** in **Settings → Updates**, or periodically if you explicitly turn on **Check for updates automatically**.
