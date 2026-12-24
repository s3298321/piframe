# piframe-memory

A standard, zero-dependency [Pi](https://github.com/earendil-works/pi) extension that gives chat sessions a structured, human-readable plaintext memory store across sessions—covering a user dossier, ongoing projects, a general knowledge base, and notable events.

Works identically inside **piframe** and standalone **`pi` CLI**.

## Scoping & Storage Layout

`piframe-memory` strictly follows the scope in which the extension is installed/enabled:

| Install Scope | Storage Directory |
|---|---|
| **Global (`user`)** | `~/.pi/agent/piframe-extension-data/piframe-memory/` (honors `PI_CODING_AGENT_DIR`) |
| **Vault / Project (`project`)** | `<cwd>/.pi/piframe-extension-data/piframe-memory/` |

Each session uses only its single active store (no cross-scope mixing). Directories are created lazily on first write.

### Plaintext Format

Memories are stored as plain Markdown files with YAML frontmatter under four category folders:

```text
piframe-extension-data/piframe-memory/
  user/          # User dossier: background, preferences, tools, communication style
  projects/      # Ongoing & past projects: goals, architecture, status, decisions
  knowledge/     # General knowledge base: discoveries, conventions, troubleshooting
  events/        # Notable milestones, dated decisions, incidents, outcomes
```

Example entry (`user/profile.md`):

```markdown
---
title: User Profile & Preferences
category: user
summary: Core background, preferred coding tools, and communication style.
tags:
  - profile
  - preferences
status: active
created: 2026-12-23T04:56:12.000Z
updated: 2026-12-23T05:10:00.000Z
---

## Communication Style
- Prefers concise, direct technical responses.
```

Files can be opened, inspected, or edited directly in any text editor or Markdown viewer—missing frontmatter fields degrade gracefully from headings and file timestamps.

## How It Works

- **System prompt (`before_agent_start`)**: Injects a `<piframe_memory>` prompt section containing concise usage guidelines plus a compact live index of active entries (ID, title, updated date, tags, and one-line summary). Full entry bodies stay out of the prompt until read on demand.
- **Tools**:
  - `memory_list` — list entries by category, tag, or archive status (read-only, parallel)
  - `memory_read` — read full metadata and Markdown body by `<category>/<slug>` ID (read-only, parallel)
  - `memory_search` — ranked keyword search across titles, tags, summaries, and body lines (read-only, parallel)
  - `memory_write` — create, replace, or append to an entry (atomic write)
  - `memory_edit` — targeted unique-substring body edit and/or metadata/status update (atomic write)
  - `memory_delete` — permanently delete an entry by ID
- **Slash command**:
  - `/memory` or `/memory status` — show active scope, storage path, and entry counts
  - `/memory list [category]` — list stored entries (optionally filtered by category)
  - `/memory path` — show the resolved memory directory path

## Installation

Install globally or per-vault/project:

- **In piframe:** Open **Settings → Extensions** and install `./extensions/piframe-memory` in either **Global** or **This Vault (`.pi/`)** scope.
- **Via Pi CLI:**
  ```bash
  # Global scope
  pi install ./extensions/piframe-memory

  # Project/vault scope
  pi install -l ./extensions/piframe-memory
  ```

## Development

```bash
npm install
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
