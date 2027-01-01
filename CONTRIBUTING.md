# Contributing to piframe

Thanks for your interest in helping improve **piframe**. It is a local, MIT-licensed desktop workspace built directly on the [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) SDK, and contributions of all sizes—from bug reports and docs fixes to new extensions and cross-platform builds—are welcome.

If you have an extension idea, a workflow question, or want to sanity-check a larger change before writing code, start a thread in [GitHub Discussions](https://github.com/s3298321/piframe/discussions).

---

## Where help is most welcome

- **Linux & Windows support:** Releases currently target signed macOS Apple silicon builds. Help with cross-platform window chrome, keyboard shortcuts, path handling, and Linux/Windows packaging is very welcome.
- **New extensions:** Core ships with zero built-in file viewers by design. Standalone Pi packages that add new `fileHandlers` (for example EPUB, CSV/Parquet, BibTeX, media notes, or diagram formats), `workspaces`, or `chatBlocks` can live in their own repositories and install via `pi install`. See [docs/building-extensions.md](docs/building-extensions.md).
- **First-party extension polish:** Improvements and fixes across the packages under `extensions/` (`piframe-markdown`, `piframe-office`, `piframe-notebook`, `piframe-pdf`, `piframe-opencourse`, `piframe-calendar`, `piframe-email`, and others).
- **Bug reports & `pi` CLI parity:** Reproducible reports whenever something behaves differently between `piframe` and vanilla `pi` CLI/TUI, or edge cases in real-world folders.
- **Docs & example workflows:** Clearer guides, troubleshooting notes, and sample project setups.

---

## Local development setup

Requires **Node.js 22.19 or later** (`.nvmrc` is included).

```bash
npm install
npm run dev
```

`npm run dev` launches Electron with hot reload inside an **isolated temporary dev environment** (`scripts/dev-env.mjs`) with all local `extensions/*` pre-registered and sample fixtures seeded. It never touches your real `~/.piframe/`, `~/.pi/agent/`, or production app profile.

- Reset the isolated dev project anytime with `npm run dev:reset`.
- Preview the first-run onboarding flow with `PIFRAME_SHOW_ONBOARDING=1 npm run dev`.
- After editing an extension's UI, rebuild it (`cd extensions/<ext> && npm run build`) and click **Reload** in **Settings → Extensions** (restart Electron for main-process `out/main/` changes).

### Repository layout

| Path | What lives here |
| --- | --- |
| `src/` | Electron main, preload, renderer, and shared host types |
| `packages/` | Shared internal packages (`@piframe/ui`, `@piframe/activity-log`, `@piframe/navigation`) |
| `extensions/` | First-party modular Pi/piframe extensions (each has its own `package.json`, tests, and build) |
| `docs/` | User and extension-author documentation |
| `site/` | Marketing, download, and extension-directory site (`piframe.dev`) |
| `tests/` | Vitest test suite for core host behavior |

---

## Architectural guidelines

Before making larger changes, please keep a few core invariants in mind (full technical details are in [AGENTS.md](AGENTS.md)):

1. **Strict core agnosticism:** `src/` must never hardcode knowledge, copy, buttons, or hooks for any individual extension. New capabilities belong in extensions or generic host interfaces (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`, `fileLayer`).
2. **100% bidirectional `pi` parity:** Share `~/.pi/agent/` and `<project>/.pi/` cleanly without breaking vanilla `pi` CLI/TUI, and keep piframe-only desktop state under `.piframe/`.
3. **Minimal, audited dependencies:** Prefer implementing focused parsers, codecs, and utilities from scratch rather than adding small or thinly maintained packages. Root `dependencies` should stay limited to runtime-externalized Electron Main packages (`@earendil-works/pi-*`, `node-pty`); bundled renderer/extension libraries belong in `devDependencies`.
4. **Use `@piframe/ui` primitives and theme tokens:** Respect **Bond** (dark) and **Panda** (light) CSS variables so core and extensions feel cohesive.
5. **Security & privacy:** Keep `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`. Plaintext API keys and secrets stay in Electron Main only. Never add telemetry.

---

## Verification before opening a PR

Run the checks for every area you touched:

```bash
# Core app
npm run typecheck && npm test && npm run build

# Shared packages (when editing packages/piframe-ui, piframe-activity-log, or piframe-navigation)
npm run build:ui && npm run test:ui

# Any modified extension
cd extensions/<ext-name>
npm run typecheck && npm test && npm run build
```

Keep pull requests focused on a single change, include tests for bug fixes or new behavior where practical, and add a screenshot or short clip for UI changes.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
