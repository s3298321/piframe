---
title: Extension Storage Boundaries
category: knowledge
summary: Pi-shared extension data lives under .pi/piframe-extension-data while piframe-only state lives under .piframe.
tags: [architecture, storage, extensions]
status: active
created: 2026-12-26T00:00:00.000Z
updated: 2026-12-26T00:00:00.000Z
---

- Global Pi-shared data: `<agentDir>/piframe-extension-data/<ext-id>/`
- Vault Pi-shared data: `<vault>/.pi/piframe-extension-data/<ext-id>/`
- Vault piframe-only runtime state: `<vault>/.piframe/extension-data/<ext-id>/`

`piframe-memory` resolves strictly by its install scope (`user` → `<agentDir>`, `project` → `<vault>/.pi/`).
