---
name: organizer-planning
description: Conceptual model, personal strategic planning best practices, review cadences, and Pi tool workflows for piframe Organizer (Purposes, Strategic Goals, Tacticals, journals, and cross-extension associations). Load this skill whenever the user wants to structure life projects, steer Purposes, plan or refine Strategic Goals, break goals into Tacticals, run weekly/quarterly reviews, diagnose stuck work, or manage Organizer items.
---

# Organizer Planning & Execution Guide

Use this skill whenever you help the user plan, review, coach, or manage their work in **Organizer** — a local, file-backed personal planning system built around three tiers (**Purposes → Strategic Goals → Tacticals**), a Personal Kanban board, chronological journals, and cross-extension associations.

---

## 1. The Three-Tier Model

Organizer maps directly onto proven personal planning altitudes (combining GTD's *Horizons of Focus*, outcome-driven *Strategic Goals / OKR Rocks*, and *Personal Kanban*):

### Tier 1: Purpose (*Why* — enduring life compass)
- **What it is:** A stable, overarching life purpose (most people have **2–4**). It gives global meaning to what you do and why. Purposes do not "finish."
- **What belongs here:** High-level philosophy, guiding principles, and broad thematic directions.
- **How to work with it:** Interact with Purposes regularly to steer your life — use the Purpose **Journal** for ongoing reflections ("what matters right now?", "where am I drifting?", "which Strategic Goals should I start, pause, or pivot?"). Broad directions that lack a finish line stay as Purpose steering reflections rather than turning into vague projects.

### Tier 2: Strategic Goal (*What & measurable outcome* — medium-to-long-term commitment)
- **What it is:** A concrete, achievable, measurable long-term goal nested under a Purpose (typically **1–12 months**, often framed in quarterly/13-week horizons).
- **Required clarity:**
  - **Definition:** Scope, strategy, key constraints, and what is explicitly *out of scope*.
  - **Result:** Observable, measurable finish condition (an outcome you can verify, not vague effort). Update it with the actual outcome when completed or pivoted.
  - **Target Date:** Concrete target horizon. Moderate tolerance for adjusting the timeline or **deliberately pivoting** as reality evolves — always log pivot rationale in the Goal's journal so pivots are intentional rather than silent drift.
  - **Status:** `active` or `archived`. Archive finished or intentionally shelved goals to keep the board clean while preserving history.
- **WIP discipline:** Limit active Strategic Goals ("Rocks") to **2–4 across all Purposes** at a time. Too many parallel strategic goals dilute energy and stall execution.
- **Risk Anticipation (Premortem & WOOP):** Before committing to a new Strategic Goal, run a quick **Premortem** (*"Imagine it is the target date and this goal failed — what went wrong?"*) and **Mental Contrasting (WOOP: Wish, Outcome, Obstacle, Plan)**. Capture key failure modes, internal obstacles, and **If-Then** mitigation rules in the Goal's `definition` or initial journal entry so you proactively prevent undesired failure while leaving room for desired pivots.

### Tier 3: Tactical (*How & concrete delivery* — short-horizon execution)
- **What it is:** A concrete deliverable to produce or recurring practice to maintain, with a **clear, rigid timeline** (days to a few weeks).
- **Two kinds:**
  - **Goal-linked Tactical** (`strategicGoalId` set): Directly advances a Strategic Goal. Should almost always have a concrete `targetDate`.
  - **Standalone Tactical** (`strategicGoalId: null`): Small throwaway tasks, errands, or one-off projects that don't belong to a long-term strategy. `targetDate` is optional.
- **Fields:**
  - **Objective:** Crisp definition of what to deliver or practice. If you cannot tell what the first concrete action is, the tactical is too vague.
  - **Result:** Concrete deliverable proof or milestone outcome once completed.
  - **Target Date:** Hard commitment date. Columns sort automatically by **nearest (lowest) target date** at the top. Repeatedly pushing a tactical's date is a signal to split, re-scope, or bench it — not silently reschedule forever.
  - **Associations:** Link vault files/folders (`source: "filesystem"`) or resources from other extensions (e.g., `piframe-opencourse` courses or documents) *to* the Tactical. Keep files organized naturally in the vault; attach paths to Organizer items, never vice versa.
  - **Actions:** Lightweight per-tactical scheduled or planned steps (`{ label, dueAt, status }`, where `dueAt` is optional `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` and `status` is `planned`, `done`, or `cancelled`). Actions never auto-change the Tactical's Kanban state; planned actions surface an at-a-glance urgency dot on the card (green = undated/future, yellow = <24h, red = past).

---

## 2. Kanban States & Flow Discipline

Every Tactical sits in one of six states (the board shows the four active columns by default and hides `benched` and `done` behind the column options menu to preserve focus):

| State | Meaning | Best Practices |
| --- | --- | --- |
| `requires_action` | Concrete work to execute ASAP. | Enforce a tight personal WIP limit (**2–5 cards max**). Pull new work only as capacity opens. If a card lingers past its date, break it into a smaller deliverable or diagnose the blocker. |
| `action_planned` | Next action is scheduled for a future date and nothing needs doing until then. | Add the scheduled step(s) in the Tactical's **Actions** with a `dueAt` date/datetime so the card urgency dot flags when it approaches (<24h yellow) or passes (red). Move back to `requires_action` yourself when it's time to act. |
| `requires_routine` | Repeated action required regularly to reach an objective (e.g., gym, language practice, weekly study). | State the exact cadence, **If-Then** trigger cue (time/place/preceding habit), and review horizon in `objective`. Track check-ins and adjustments in its journal. |
| `waiting` | Blocked on something strictly external and independent of you (reply, delivery, review, scheduled event). | Note *who/what* you are waiting on and set a follow-up `targetDate` so external blockers never silently expire. |
| `benched` | Parked because next steps are uncertain or there is nothing to do right now. | Revisit during reviews: clarify and promote to `requires_action`, or delete if no longer relevant. Do not let `benched` become a guilt graveyard. |
| `done` | Completed and verified. | Record the actual deliverable/outcome in `result` and a brief closing note in the journal before marking `done`. |

---

## 3. Journaling Best Practices

Every Purpose, Strategic Goal, and Tactical has a chronological plain-text **Journal**. Use it as a lightweight steering and decision log rather than rewriting fields from scratch:
- **Purpose journal:** Periodic steering reflections, why priorities shifted, why a Strategic Goal was launched, paused, or pivoted.
- **Strategic Goal journal:** Premortem risks, milestone progress checks, timeline/scope adjustments, pivot rationale, and retrospective lessons.
- **Tactical journal:** Working notes, obstacles encountered, routine check-ins, external follow-ups, and completion takeaways.

Prefer appending concise timestamped entries (`organizer_add_journal_entry`) over overwriting older entries so the decision trail remains intact.

---

## 4. Recommended Review Cadences

When the user asks to "do a review", "plan my week", or "check my goals", follow the matching cadence:

### Daily Check-in (2–5 min)
1. Inspect `requires_action` (sorted by nearest target date) and `requires_routine`.
2. Pick **1–3 priority actions** for today rather than trying to touch every card.
3. Flag any `waiting` item whose follow-up date has arrived.

### Weekly Review (20–45 min — core alignment loop)
1. **Audit `waiting`:** Follow up on stalled external dependencies or move unblocked items back to `requires_action`.
2. **Audit `requires_action` & `requires_routine`:** Move finished work to `done` (filling in `result`), check overdue target dates, and split any card that stayed stuck all week.
3. **Scan `benched`:** Promote anything that now has clarity and capacity; delete stale items that no longer matter.
4. **Check Strategic Goal coverage:** Verify every `active` Strategic Goal has at least one live Tactical (`requires_action`, `requires_routine`, or `waiting`) advancing it. If a goal has zero active tacticals, help the user define the next concrete deliverable or ask whether to archive the goal.
5. **Log brief journal updates** on active Strategic Goals that moved (or stalled).

### Monthly / Quarterly Strategic Reset (45–60 min)
1. **Revisit Purposes:** Read each Purpose's definition and recent journal entries; capture a steering reflection.
2. **Evaluate Strategic Goals:** Compare each active goal against its measurable `result` and `targetDate`. Decide explicitly to **continue**, **adjust/pivot** (document why), or **archive**.
3. **Select next Rocks:** Keep total active Strategic Goals focused (typically 2–4).
4. **Run a Premortem** on new Strategic Goals and decompose each into its first **1–3 concrete Tacticals** rather than over-planning 20 distant tasks upfront.

---

## 5. Common Anti-Patterns to Catch & Coach

Proactively point these out gently when reviewing the user's Organizer:
- **Vague Strategic Goal (disguised Direction):** Missing a verifiable `result` or `targetDate` → help sharpen it into a concrete outcome, or move it into the Purpose's steering journal.
- **Disguised Project inside a Tactical:** A `requires_action` card that keeps slipping because it actually hides 5+ sub-deliverables → split into smaller Tacticals with crisp objectives, or elevate to a Strategic Goal.
- **Orphaned Strategic Goal:** An `active` Strategic Goal with no active Tacticals → either draft the next concrete Tactical or archive the goal.
- **Excessive WIP:** Too many simultaneous `requires_action` cards → suggest moving lower-priority cards to `benched` so the highest-leverage items actually ship.
- **Unanchored Routine:** A `requires_routine` card without a clear frequency/cue/stop-check → suggest adding a concrete cadence and *If-Then* trigger to `objective`.
- **Over-planning ("planning porn"):** Creating dozens of speculative future tacticals under a brand-new goal → plan only the next 1–3 concrete tacticals and generate subsequent ones as you learn.

---

## 6. Using Organizer Pi Tools & Cross-Extension Associations

### Inspecting Context & Activity History First
- Call `organizer_get_active_item` first whenever the user refers to *"this tactical"*, *"this goal"*, *"this purpose"*, or *"this card"*.
- Use `organizer_list` (with optional `entityType`, `purposeId`, `strategicGoalId`, `standaloneOnly`, `state`, `includeArchived`) to get an overview, and `organizer_get` to inspect full details, journals, and associations before making edits. Archiving (`status: "archived"`) is independent and non-cascading across Purposes, Strategic Goals, and Tactical Goals.
- **Examining the Activity Log (`activity.jsonl`):** Every non-private Organizer action is logged with `actor: "user"` (UI actions) or `actor: "agent"` (Pi tool actions). Start with `organizer_log_summary` (with optional `since`/`until`, `actor`, `entityType`, `entityId`) for a compact statistical overview (user vs. agent counts, action breakdown, daily cadence, most active items), then drill down with `organizer_log_search` (filtering by `actor`, `action`/`actions`, `entityType`, `entityId`, `query`, `since`/`until`, `compact: true`, and pagination). Use this during reviews to detect slipped target dates (`actions: ["target_date_changed"]`), bounced Kanban states, or recent user changes.

### Mutating Organizer Data
- **Purposes:** `organizer_create_purpose`, `organizer_update_purpose`
- **Strategic Goals:** `organizer_create_goal`, `organizer_update_goal`
- **Tacticals:** `organizer_create_tactical`, `organizer_update_tactical`
- **Journals:** `organizer_add_journal_entry`, `organizer_update_journal_entry`
- **Associations:** `organizer_manage_associations` (`action: "add" | "remove"` with `{ source, kind, name, reference }`)
- **Actions:** `organizer_manage_actions` (`action: "add" | "update" | "delete"` with `{ tacticalId, actionId?, label?, dueAt?, status? }`)
- **Deletion:** `organizer_delete` — **always confirm with the user before deleting** a Purpose or Strategic Goal (deleting a Goal unlinks its Tacticals to Standalone; deleting a Purpose deletes its child Goals and unlinks their Tacticals).

### Navigating Organizer UI (piframe desktop)
- **`organizer_open_item`:** Switch to Organizer and open a non-private Purpose, Strategic Goal, or Tactical detail modal (`{ entityType, id }`). Respects enabled hierarchy settings and refuses private items.
- **`organizer_close_item`:** Close any currently open Organizer item modal (`{}`).
- **`organizer_set_filters`:** Update board filters (`{ purposeFilter?, goalFilter?, showArchived?, clearAll? }`) — automatically aligns `purposeFilter` for goal-scoped filters and enables `showArchived` for archived targets unless `showArchived: false` is explicitly passed.

When helping create a new Strategic Goal or decompose one into Tacticals, present a concise proposed plan (title, measurable result, target date, key risks, and 1–3 initial tacticals) and wait for approval before creating multiple items unless the user asked you to create them immediately.

### Resolving Cross-Extension Associations
Each Tactical association has four fields: `{ source, kind, name, reference }`:
- **`source: "filesystem"`:** `reference` is a vault-relative file or folder path (`kind: "file" | "folder"`). Use standard file tools (`read`, `ls`, `grep`, `find`) to inspect the attached files.
- **Other extension sources (e.g., `piframe-opencourse`):** `source` is the hosting extension ID; `kind`, `name`, and `reference` identify the resource within that extension. Combine `organizer_get` / `organizer_list` with the hosting extension's own Pi tools (when installed) to look up progress, read documents, or summarize status. If the hosting extension's tools are not available, report the association metadata (`source`, `kind`, `name`, `reference`) clearly without guessing its contents.

### Strict Privacy Boundary
- Private items are encrypted as `.pifenc` files via `piframe-private` and are **completely invisible to Pi**: `organizer_list` omits them, `organizer_get_active_item` returns `{ active: null }` when a private card is open, and `organizer_get` / mutations refuse private IDs.
- Non-private children of a private Purpose or Strategic Goal still expose the parent's display name (`privateParent: true`) from the filename.
- **Never** try to read, inspect, decrypt, edit, or delete `.pifenc` files directly via `read`, `bash`, or other filesystem tools. If the user asks about a private item (or wants to delete a Purpose while private goals exist), explain that private items are intentionally isolated from Pi and must be unlocked and managed directly in the Organizer UI.
