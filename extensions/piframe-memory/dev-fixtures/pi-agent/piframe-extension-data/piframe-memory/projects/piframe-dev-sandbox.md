---
title: piframe Dev Sandbox
category: projects
summary: Isolated local dev environment scaffolded on first npm run dev with all 13 repo extensions pre-installed.
tags: [piframe, dev-env, testing]
status: active
created: 2026-12-26T00:00:00.000Z
updated: 2026-12-26T00:00:00.000Z
---

## Overview

`npm run dev` launches `piframe` against an isolated temp directory containing:
- `piframe-home/` (`PIFRAME_HOME`)
- `pi-agent/` (`PI_CODING_AGENT_DIR`)
- `user-data/` (`PIFRAME_USER_DATA_DIR`)
- `vault/` (`piframe-dev-vault`)

Changes persist across restarts; `npm run dev:reset` recreates the baseline cleanly.
