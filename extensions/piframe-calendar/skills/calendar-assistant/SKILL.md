---
name: calendar-assistant
description: Workflows and best practices for managing local Markdown calendars and events, checking availability to avoid double-booking, formatting ISO timestamps and exclusive all-day dates, triggering MCP sync, and navigating the Calendar workspace using piframe-calendar tools. Load this skill whenever the user asks about their schedule, meetings, events, availability, recurring events, or calendar sync.
---

# Calendar Assistant Guide (`piframe-calendar`)

Use this skill whenever helping the user inspect, schedule, edit, delete, or sync calendar events. All calendar data is stored locally as plain, git-committable files under `<project>/.pi/piframe-extension-data/piframe-calendar/`.

---

## 1. Always Prefer `calendar_*` Tools Over Raw Remote MCP Tools

- Use `calendar_list_calendars`, `calendar_list_events`, `calendar_get_event`, `calendar_create_event`, `calendar_update_event`, `calendar_delete_event`, and `calendar_sync_now` instead of calling remote Google Calendar MCP tools directly.
- Writing through `calendar_*` keeps local Markdown event files, recurrence expansion, tombstones, and background two-way MCP sync aligned without creating duplicate remote events.
- When the user says *"this event"*, *"this week"*, or *"what I'm looking at"*, call `calendar_get_active_context` first to inspect the active view, anchor date, selected event, and visible calendars.

---

## 2. Check Availability Before Booking

1. Call `calendar_list_calendars` when unsure which `calendarId` to target or which calendars are linked.
2. Always call `calendar_list_events` covering the requested window (`start`, `end`, `expandRecurrence: true`) before proposing or creating new events so you spot conflicts and recurring series immediately.
3. Flag overlapping meetings clearly and offer alternative open slots if there is a conflict.

---

## 3. Date, Timezone & Recurrence Rules

- **Timed events:** Use unambiguous ISO 8601 date-times with explicit timezone offsets (e.g., `2026-12-30T10:00:00+01:00` or `2026-12-30T09:00:00Z`) and include an IANA `timezone` field when helpful.
- **All-day events:** Set `allDay: true`, use `YYYY-MM-DD` date strings, and always use an **exclusive** `end` date (e.g., a single-day event on Dec 30 uses `start: "2026-12-30"`, `end: "2026-12-31"`; a 3-day offsite Dec 30–Jan 1 uses `start: "2026-12-30"`, `end: "2027-01-02"`).
- **Recurring events:** Provide `recurrence: { rrule: "FREQ=WEEKLY;BYDAY=MO,WE" }` without a leading `RRULE:`. Valid `FREQ` values are `DAILY`, `WEEKLY`, `MONTHLY`, and `YEARLY`.

---

## 4. Editing, Deleting & Syncing

- **Partial updates:** `calendar_update_event` updates only provided fields and moves the Markdown file cleanly if the start month changes. Pass `null` to clear optional fields (`location`, `timezone`, `attendees`, `recurrence`).
- **Deletions:** Always delete via `calendar_delete_event` (never `rm` event `.md` files in bash) so previously synced events record an explicit tombstone and propagate deletion cleanly on the next sync cycle.
- **Sync:** Linked calendars push automatically inside `piframe` when `sync.autoPushOnChange` is enabled. Call `calendar_sync_now` when the user explicitly asks to sync right away or verify sync state. In standalone `pi` CLI mode, explain that changes are saved locally and will sync when `piframe` opens.

---

## 5. Summarizing & Navigating

- Confirm changes concisely with the event title, date/time (with timezone), calendar name, location, and recurrence if any.
- Inside `piframe` desktop, call `calendar_navigate` (`{ view?, date?, eventId?, calendarId?, action? }`) when helpful to bring the user straight to the updated day, view, or event dialog.
