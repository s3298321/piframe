<div align="center">
  <img src="resources/logo.svg" width="52" height="52" alt="piframe logo" />
  <h1>piframe</h1>
  <p><strong>There are many agent harnesses. This is one of them.</strong></p>
  <p>
    A local Mac workspace for knowledge work: research, analysis, office documents, study, and personal productivity.<br />
    Built directly on the <a href="https://github.com/earendil-works/pi"><code>@earendil-works/pi-coding-agent</code></a> SDK.
  </p>
  <p>
    <a href="https://piframe.dev">Website</a> ·
    <a href="https://piframe.dev/download">Download</a> ·
    <a href="https://piframe.dev/extensions">Extensions</a> ·
    <a href="docs/getting-started.md">Docs</a> ·
    <a href="https://github.com/s3298321/piframe/releases">Releases</a>
  </p>
</div>

<br />

<p align="center">
  <img src="site/src/assets/demo.gif" width="100%" alt="piframe live walkthrough showing Markdown with KaTeX math, live Python notebook execution with an inline SVG chart, Excel spreadsheet formula recalculation, and real-time voice mode beside Pi side chat." />
</p>

<br />

## What it is

Most agent harnesses live in a thread-centric app, terminal, or code editor. piframe puts the same `@earendil-works/pi-coding-agent` SDK beside your actual files: notes, PDFs, spreadsheets, Word docs, notebooks, calendars, email, and courses.

- **Built for knowledge work.** Work with Markdown notes, PDFs, Excel and Word files, Python notebooks, calendars, email, and flashcards beside a Pi session, quoting any selected passage straight into chat with file context.
- **Start empty, add what fits.** Core ships with zero built-in file viewers and zero bundled workflows. First-run onboarding recommends official extensions by work type, or install packages anytime from **Settings → Extensions** or `pi install`.
- **Builds on your existing `pi` setup, never breaks it.** Reads `~/.pi/agent/` and `<project>/.pi/` directly. Existing logins, models, built-in `mcp`/`codemode`, project trust, and JSONL sessions work on first launch, and you can jump between the app and `pi -c` anytime.
- **Plain files on disk.** Folders stay ordinary folders with no database lock-in. Layout state in `.piframe/state.json` is written lazily and auto-gitignored, and project trust gates project-level extensions and MCP servers.

## In practice

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/screens/notebook-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="site/src/assets/screens/notebook-light.png" />
        <img src="site/src/assets/screens/notebook-dark.png" alt="piframe-notebook running a Python Jupyter notebook with inline charts beside a Pi side chat." />
      </picture>
      <br />
      <strong>Notebooks &amp; analysis</strong><br />
      Run <code>.ipynb</code> notebooks against existing Python 3 environments on your Mac beside notes and Pi chat.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/screens/office-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="site/src/assets/screens/office-light.png" />
        <img src="site/src/assets/screens/office-dark.png" alt="piframe-office editing an Excel workbook with live formulas beside a Pi side chat." />
      </picture>
      <br />
      <strong>Spreadsheets &amp; office</strong><br />
      Edit <code>.xlsx</code> spreadsheets with live formula evaluation and <code>.docx</code> memos in the same folder tree.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/screens/uc-science-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="site/src/assets/screens/uc-science-light.png" />
        <img src="site/src/assets/screens/uc-science-dark.png" alt="piframe-pdf displaying a four-hour utility storage benchmark PDF paper beside a Pi side chat comparing cycle life and discount-rate sensitivity." />
      </picture>
      <br />
      <strong>Papers &amp; research</strong><br />
      Read PDFs, quote passages straight into Pi chat, and keep literature notes beside your models.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/screens/uc-study-dark.png" />
        <source media="(prefers-color-scheme: light)" srcset="site/src/assets/screens/uc-study-light.png" />
        <img src="site/src/assets/screens/uc-study-dark.png" alt="piframe-opencourse showing local course modules and FSRS flashcards beside a Pi side chat." />
      </picture>
      <br />
      <strong>Study &amp; courses</strong><br />
      Study structured courses, lecture PDFs, exercises, and FSRS spaced-repetition flashcards in plain local files.
    </td>
  </tr>
</table>

## Use cases

Because core ships empty, each workflow assembles only the extensions it needs:

| Focus | What you can do | Extensions |
| --- | --- | --- |
| **Science & research** | Read and quote PDFs, run local Python notebooks, write manuscripts with KaTeX math and diagrams | `piframe-pdf`, `piframe-notebook`, `piframe-markdown`, `piframe-svg` |
| **Data & financial analysis** | Edit `.xlsx` models with live formulas, cross-check figures in Python, draft `.docx` memos, query MCP sources | `piframe-office`, `piframe-notebook`, `piframe-text-editor`, `piframe-ask-questions` |
| **Office & operations** | Draft Word proposals, track budgets, coordinate schedules and email, export PDFs | `piframe-office`, `piframe-markdown`, `piframe-calendar`, `piframe-email` |
| **Learning & exam prep** | Study local courses and lecture PDFs, turn notes into FSRS flashcards, author your own courses | `piframe-opencourse`, `piframe-opencourse-creator`, `piframe-pdf`, `piframe-markdown` |
| **Personal productivity & writing** | Maintain Markdown notes with frontmatter and tasks, manage local calendars and email | `piframe-markdown`, `piframe-calendar`, `piframe-email` |
| **Engineering & technical writing** | Edit source code, Markdown RFCs, and SVG diagrams beside Pi chat and an integrated login shell | `piframe-text-editor`, `piframe-markdown`, `piframe-svg` |

Browse the full directory at [piframe.dev/extensions](https://piframe.dev/extensions) or install packages directly from the CLI:

```bash
pi install npm:piframe-markdown npm:piframe-pdf npm:piframe-office npm:piframe-notebook
```

## Pi compatibility & on-disk layout

Already using `pi`? Open piframe and your logins, models, MCP servers, extensions, project trust, and chat history are already there. Desktop UI state lives separately under `.piframe/`, so adopting piframe is strictly additive: no migration and no lock-in. Uninstall it anytime and your vanilla `pi` setup keeps working unchanged.

```text
~/.pi/agent/                   # shared with pi CLI (override: PI_CODING_AGENT_DIR)
├── auth.json                  # API keys & OAuth (0o600)
├── models.json                # custom endpoints
├── settings.json              # global Pi settings & packages
├── trust.json                 # approved folders
├── mcp.json                   # MCP servers
└── sessions/<encoded-cwd>/    # native Pi JSONL chats (no lockfiles)

~/.piframe/                    # piframe-only global state (override: PIFRAME_HOME)
├── settings.json              # Bond/Panda theme, UI prefs
├── recent-projects.json       # recent folders
└── updates.json               # opt-in update check (off by default)

<project>/
├── .pi/                       # project Pi config (trust-gated)
└── .piframe/
    ├── settings.json          # optional committable folder overrides
    └── state.json             # gitignored layout & history (written lazily)
```

## Extensions

There is one extension ecosystem: standard Pi packages. To add desktop UI surfaces while staying 100% compatible with vanilla `pi` TUI, add an optional `"piframe"` field in `package.json`:

```json
{
  "name": "piframe-markdown",
  "pi": {
    "extensions": ["./index.ts"]
  },
  "piframe": {
    "apiVersion": 2,
    "topics": ["Writing", "Research", "Science", "Study", "Office", "Planning"],
    "fileHandlers": [
      { "id": "markdown", "label": "Markdown", "extensions": [".md"], "entry": "./dist/piframe/editor.mjs" }
    ],
    "settingsTabs": [
      { "id": "markdown", "label": "Markdown", "icon": "./resources/icon.svg", "entry": "./dist/piframe/settings.mjs" }
    ]
  }
}
```

Renderer modules (`fileHandlers`, `workspaces`, `chatBlocks`, `settingsTabs`) load directly as native ES modules over `piframe-ext://` with no iframes, and optional main-process modules (`main`, `fileLayer`) handle local runtimes, format codecs, or encryption. See [docs/building-extensions.md](docs/building-extensions.md) for the full API.

## Download

Signed macOS Apple silicon builds (macOS 13 Ventura or later), MIT licensed, zero telemetry:

- [Download from piframe.dev](https://piframe.dev/download)
- [GitHub Releases](https://github.com/s3298321/piframe/releases)

Bring your own model keys in **Settings → Providers** or reuse your existing `~/.pi/agent/` setup.

## Development

Requires **Node.js 22.19 or later**.

```bash
npm install
npm run dev        # Electron app with hot reload (isolated dev project)
npm run typecheck  # TypeScript checks (packages, main/preload, renderer)
npm test           # Vitest suite
npm run build      # Production build into out/
```

To preview the first-run onboarding flow locally in dev mode:

```bash
PIFRAME_SHOW_ONBOARDING=1 npm run dev
```

## Documentation

- [Getting started](docs/getting-started.md)
- [Working with piframe](docs/working-with-piframe.md)
- [Extensions](docs/extensions.md)
- [Building extensions](docs/building-extensions.md)
- [Pi compatibility](docs/pi-compatibility.md)
- [Storage and privacy](docs/storage-and-privacy.md)

## Contributing

Contributions, bug reports, and extension ideas are welcome—see [CONTRIBUTING.md](CONTRIBUTING.md) for local setup and architectural guidelines, or start a thread in [GitHub Discussions](https://github.com/s3298321/piframe/discussions).

Areas where help is especially welcome:

- **Linux & Windows support** (packaging, platform paths, and window chrome)
- **New extensions** (file handlers, workspaces, and chat blocks built as standard Pi packages)
- **First-party extension polish** (`extensions/piframe-*`)
- **Bug reports & `pi` CLI parity**

## License

MIT
