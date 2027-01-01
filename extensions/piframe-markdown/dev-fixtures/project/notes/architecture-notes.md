---
title: Local Architecture Notes
status: active
updated: 2026-12-26
tags: [architecture, local, pi]
---

# Local Architecture Notes

> [!NOTE]
> `piframe` embeds `@earendil-works/pi-coding-agent` directly in Electron Main so `piframe` and the `pi` CLI stay 100% bidirectionally compatible.

## Storage Layers

| Scope | Pi-Shared (`.pi/`) | piframe-Only (`.piframe/`) |
|---|---|---|
| **Global** | `~/.pi/agent/settings.json`, `sessions/`, `piframe-extension-data/` | `~/.piframe/settings.json`, `recent-projects.json`, `extension-data/` |
| **Project** | `<project>/.pi/piframe-extension-data/<ext-id>/` | `<project>/.piframe/settings.json`, `state.json`, `extension-data/` |

## Math & Complexity Examples

Inline formula: energy-mass equivalence $E = mc^2$, and FSRS retrievability $R(t, S) = \left(1 + \frac{t}{9S}\right)^{-1}$.

$$
\text{DEK} = \operatorname{HKDF\text{-}SHA512}\bigl(\text{MK},\; \text{salt}_{256},\; \texttt{"piframe:example:v1"}\bigr)
$$

## Sample Code

```ts
export interface DevEnvironment {
  readonly devRoot: string
  readonly projectDir: string
  readonly created: boolean
}

export function describeEnv(env: DevEnvironment): string {
  return `${env.created ? 'Scaffolded' : 'Reused'} dev project at ${env.projectDir}`
}
```

## Architecture Sketch

![Architecture sketch](../.assets/architecture-flow.sketch.svg)

## Verification Checklist

- [x] Core remains strictly extension-agnostic
- [x] Project paths are canonicalized with `realpathSync`
- [ ] Run end-to-end tests across all 13 extensions
