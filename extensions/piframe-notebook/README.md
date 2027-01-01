# piframe-notebook

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` backend (`main`) and `.ipynb` file-handler UI for viewing, editing, and executing Python Jupyter notebooks using **existing Python 3 environments** already installed on your machine.

- **No bundled or downloaded Python:** `piframe-notebook` never bundles, downloads, or provisions Python runtimes. It discovers and validates existing Python 3 interpreters on your machine (project `.venv`/`venv`, Conda/Mamba, pyenv, Homebrew, system `python3`, or any custom path you enter) and persists your selection per notebook and per project in `<project>/.piframe/extension-settings/piframe-notebook.json` (trust-gated). Interpreters inside the project (e.g. `.venv/bin/python`) are saved as portable project-relative paths; interpreters outside the project remain absolute paths (machine-specific).
- **Vanilla `pi` TUI compatible:** Registers `./index.ts` with a `/notebook` command (zero runtime npm dependencies); vanilla `pi` ignores the `"piframe"` manifest field.
- **piframe backend (`./dist/piframe/main.mjs`):**
  - Discovers and validates existing Python 3 environments (`env.discover`, `env.validate`, `env.addCustom`, `env.removeCustom`, `env.getSelection`, `env.select`)
  - Manages persistent per-notebook Python kernels (`kernel.status`, `kernel.start`, `kernel.runCell`, `kernel.interrupt`, `kernel.restart`, `kernel.shutdown`) powered by the pure-stdlib `resources/worker.py` script
  - Streams live cell execution outputs and status updates via `ctx.emit`
  - Cleans up all active Python kernel processes on extension reload or shutdown
- **piframe renderer (`./dist/piframe/notebook.mjs`):**
  - Self-contained ES module with CodeMirror 6 Python/Markdown/Raw cells, rendered Markdown + KaTeX MathML, and rich output rendering (ANSI stdout/stderr, sanitized HTML & SVG, PNG/JPEG images, JSON, LaTeX, tracebacks)
  - Inline environment selector prompt when no Python environment is selected yet
  - Debounced autosave, `Cmd/Ctrl+S`, flush-on-unmount, SHA-256 conflict resolution, and live external-change updates
  - Bond (dark) & Panda (light) theme synchronization, text-scale controls (`50%–200%`), and floating **Ask about this** selection quoting into Pi side chat

## Installation

When installing from a local source checkout, build the bundles first:

```bash
cd extensions/piframe-notebook
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory (or its npm spec once published).
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-notebook
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/notebook.mjs and dist/piframe/main.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest test suite
```
