# piframe-calendar

A local-first, Markdown-backed [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` Calendar workspace and optional two-way MCP synchronization that reuses your existing Pi MCP logins.

- **Vanilla `pi` CLI compatible:** Registers `./dist/piframe/pi-extension.mjs` (zero external runtime npm dependencies, Node built-ins only) and ships an on-demand Pi skill under `./skills/calendar-assistant`.
- **Git-committable project storage:** Writes calendars and events lazily under `<project>/.pi/piframe-extension-data/piframe-calendar/` (`calendars.json`, optional `tombstones.json`, and `events/YYYY-MM/<slug>--<id>.md` with YAML frontmatter + Markdown notes). Runtime sync cursors, hashes, outbox operations, and logs live separately in the auto-gitignored `<project>/.piframe/extension-data/piframe-calendar/sync-state.json`.
- **Project-only optional MCP sync:** Sync is strictly disabled by default and gated per project (`sync.enabled` and `sync.linkedCalendars` live in `'project'` scope only — never inherited from Global). When enabled, background sync reuses Pi's existing `mcp.json` / `mcp-auth.json` credentials via `ctx.mcp` with auto-detected presets:
  - `composio-google-calendar` (direct `GOOGLECALENDAR_*` tools)
  - `composio-tool-router` (`COMPOSIO_SEARCH_TOOLS` + `COMPOSIO_MULTI_EXECUTE_TOOL`)
  - `custom` (user-mapped tool names for any MCP calendar server)
- **Calendar workspace (`./dist/piframe/workspace.mjs`):** Month, Week, Day, and Agenda views, multi-calendar sidebar with color/visibility controls, recurring event expansion (RFC 5545 `RRULE` subset + `exdates` + detached exceptions), Markdown event notes, `Ask Pi` quoting, live reactivity on Pi tool and sync updates, and Bond (dark) / Panda (light) theme support.
- **Settings tab (`./dist/piframe/settings.mjs`):** Static-on-open MCP server picker (no auto-probing until you click **Test & Discover**), preset/custom tool mapping, project-only linked calendars, polling interval, conflict policy (`last-write-wins`, `prefer-remote`, `prefer-local`), and display preferences.

## Pi Tools

- `calendar_list_calendars`
- `calendar_create_calendar`
- `calendar_list_events`
- `calendar_get_event`
- `calendar_create_event`
- `calendar_update_event`
- `calendar_delete_event`
- `calendar_get_active_context`
- `calendar_sync_now`
- `calendar_navigate`

## Installation

- **In piframe:** Open **Settings → Extensions** and install `npm:piframe-calendar`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-calendar
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/{workspace,settings,main,pi-extension}.mjs
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT
