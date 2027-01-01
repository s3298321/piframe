---
name: email-assistant
description: Workflows and best practices for triaging multi-account email, drafting and revising emails with the interactive Draft Preview chat card, sending only when explicitly instructed, searching remote mail, and navigating the Email workspace using piframe-email tools. Load this skill whenever the user asks about emails, inbox triage, replies, drafts, follow-ups, or email sync.
---

# Email Assistant Guide (`piframe-email`)

Use this skill whenever helping the user read, triage, search, draft, reply to, send, or organize emails. All cached messages, local drafts, and sync state live locally under gitignored `<project>/.piframe/extension-data/piframe-email/`.

---

## 1. Always Prefer `email_*` Tools Over Raw Remote MCP Tools

- Use `email_list_accounts`, `email_list_messages`, `email_search_remote`, `email_get_message`, `email_get_thread`, `email_list_drafts`, `email_get_draft`, `email_create_draft`, `email_update_draft`, `email_delete_draft`, `email_send`, `email_mark_read`, `email_toggle_star`, `email_archive`, `email_trash`, `email_move`, and `email_sync_now` instead of calling remote Gmail/Outlook/Composio MCP tools directly.
- Working through `email_*` keeps the local cache, outbox sync, thread metadata, and interactive Draft Preview chat cards aligned.
- `email_trash` and `email_move(..., { folder: "trash" })` always perform **soft-trash** (moving to Trash / Deleted Items) and never permanently delete messages.

---

## 2. Draft-First With Intent Interpretation

- **Default to drafts:** Whenever the user asks to write, draft, compose, reply, or follow up (e.g., *"write an email to Alice"*, *"draft a reply"*, *"reply to Alex about Friday"*, *"follow up with billing"*), call **`email_create_draft`**. This renders the interactive **Email Draft Preview** card right in chat where the user can inspect, edit, open in Mail, discard, or click **Send**.
- **Revisions:** When the user asks to tweak tone, recipients, subject, or wording on an existing draft, call **`email_update_draft`** instead of creating duplicate drafts. Every rendered Draft Preview card updates live.
- **Immediate send only on explicit instruction:** Call **`email_send`** immediately **only** when the user unambiguously asks to send right now (e.g., *"write and send it"*, *"send this email now"*, *"reply and send"*). Otherwise stay draft-first.
- Outgoing messages are plain text (`text/plain`). In standalone `pi` CLI mode, `email_send` and `email_search_remote` require `piframe` desktop; explain that clearly if unavailable.

---

## 3. Context Awareness, Multi-Account Selection, Remote Search & Navigation

- **Active context:** Whenever the user says *"this email"*, *"this thread"*, *"this draft"*, or *"reply to them"*, call **`email_get_active_context`** first to inspect the active folder, selected accounts, thread/message/draft IDs, subject, sender, and search query.
- **Multiple accounts:** Call **`email_list_accounts`** when multiple accounts exist or you are unsure which `accountId` to send or filter from. When replying, default to the account that received the message (`replyToMessageId` resolves it automatically).
- **Older mail outside the local cache:** `email_list_messages` searches cached metadata and full `textBody`. If asked about older emails or when local results come up short, call **`email_search_remote`** to query the connected server(s) and cache matching hits locally.
- **Workspace navigation:** Inside `piframe` desktop, call **`email_navigate`** (`{ folder?, accountId?, threadId?, messageId?, draftId?, searchQuery?, action?, prefill? }`) to jump the user straight to a relevant thread, draft, folder, or Compose dialog.
