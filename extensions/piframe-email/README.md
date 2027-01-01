# piframe-email

A local-first, gitignored multi-account email [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` Email workspace, interactive Draft Preview chat cards, and generic MCP synchronization that reuses your existing Pi MCP logins.

- **Vanilla `pi` CLI compatible:** Registers `./dist/piframe/pi-extension.mjs` (zero external runtime npm dependencies, Node built-ins only) and ships an on-demand Pi skill under `./skills/email-assistant`.
- **Private project-local storage:** Stores cached accounts, message index, message bodies, drafts, and sync state strictly under the auto-gitignored `<project>/.piframe/extension-data/piframe-email/` directory (writes `.gitignore` with `*` lazily on first write). Nothing is stored under `.pi/`.
- **Project-only optional MCP sync:** Sync is strictly disabled by default and gated per project (`sync.enabled` and `sync.accounts` live in `'project'` scope only — never inherited from Global). Reuses Pi's existing `mcp.json` / `mcp-auth.json` credentials via `ctx.mcp` with soft-trash-only automatic matching and fail-closed account routing:
  - `composio-gmail` (direct `GMAIL_*` tools)
  - `composio-outlook` (direct `OUTLOOK_*` tools)
  - `composio-tool-router` (`COMPOSIO_SEARCH_TOOLS` + `COMPOSIO_MULTI_EXECUTE_TOOL`, including multi-toolkit discovery for Gmail, Outlook, and other Composio mail toolkits)
  - `custom` (user-mapped tool names for any MCP email server)
- **Email workspace (`./dist/piframe/workspace.mjs`):** Unified multi-account inbox, unread, starred, sent, drafts, archive, and trash views, sanitized HTML/plain-text reading pane with remote-image blocking, local draft editor, Compose dialog, remote search fallback, `Ask Pi` quoting, live reactivity on Pi tool and sync updates, and Bond (dark) / Panda (light) theme support.
- **Interactive draft chat block (`./dist/piframe/draft-block.mjs`):** Renders live-updating Draft Preview cards for `email_create_draft` and `email_update_draft` with inline Edit, Open in Email, Discard, and Send actions.
- **Settings tab (`./dist/piframe/settings.mjs`):** Static-on-open MCP server picker (never auto-probes until you click **Test & Discover**), multi-account Composio discovery with one-click Add Account per toolkit, custom MCP tool mapping, per-account test/authorize/enable/remove controls, polling interval, lookback window, sync logs, and reading/compose preferences.

## Pi Tools

- `email_list_accounts`
- `email_list_messages`
- `email_search_remote`
- `email_get_message`
- `email_get_thread`
- `email_list_drafts`
- `email_get_draft`
- `email_create_draft`
- `email_update_draft`
- `email_delete_draft`
- `email_send`
- `email_mark_read`
- `email_toggle_star`
- `email_archive`
- `email_trash`
- `email_move`
- `email_get_active_context`
- `email_sync_now`
- `email_navigate`

## Installation

- **In piframe:** Open **Settings → Extensions** and install `npm:piframe-email`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-email
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/{workspace,settings,draft-block,main,pi-extension}.mjs
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT
