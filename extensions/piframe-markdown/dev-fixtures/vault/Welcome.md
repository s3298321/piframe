---
title: Welcome to the piframe Dev Vault
tags: [dev, sandbox, guide]
---

# Welcome to `piframe-dev-vault`

This vault lives in an isolated temporary directory created on your first `npm run dev` run. Nothing here touches your main `~/.piframe/`, `~/.pi/agent/`, or production Electron profile.

## What's Pre-Loaded

- **Markdown (`piframe-markdown`)**: `Welcome.md` and `notes/architecture-notes.md` (frontmatter, GFM tables, KaTeX math, code blocks, inline sketches, checklists).
- **Code & Plain Text (`piframe-text-editor`)**: `code/hello.ts`, `code/config.json`, and extensionless `code/Makefile`.
- **SVG (`piframe-svg`)**: `diagrams/system-overview.svg`.
- **Jupyter Notebook (`piframe-notebook`)**: `notebooks/data-exploration.ipynb` (pre-populated stdout and SVG outputs).
- **Office (`piframe-office`)**: `documents/project-brief.docx` and `spreadsheets/budget-tracker.xlsx`.
- **PDF (`piframe-pdf`)**: `documents/sample-spec.pdf` (2 pages with outline bookmarks).
- **Private Encryption (`piframe-private`)**: `private/secret-notes.md` is encrypted with the test passphrase **`piframe-dev`**.
- **Workspaces**: Open **Organizer**, **OpenCourse**, and **OpenCourse Creator** from the left ribbon to explore pre-seeded boards and courses.
- **Pi Chat & Memory**: Open the right chat panel to inspect seeded isolated Pi sessions; `piframe-memory` is seeded in the isolated `pi-agent` directory.

## Persistence & Reset

- Any files you edit or create here **persist** across `npm run dev` restarts.
- Provider auth (`auth.json` / `models.json`) starts blank—sign in once in **Settings → Providers** or export API keys in your shell.
- Run `npm run dev:reset` (or `npm run dev -- --reset`) anytime to wipe and re-scaffold this environment from scratch.
