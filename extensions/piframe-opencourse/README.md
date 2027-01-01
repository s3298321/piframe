# piframe-opencourse

Local-only, file-backed OpenCourse workspace extension for Pi and `piframe`.

## Features

- **File-only storage (zero database):** Courses, PDFs, progress, FSRS flashcard states, course Python notebooks, exercise workspaces, and course projects live as plain files under `<project>/.pi/piframe-extension-data/piframe-opencourse/`. The generated, gitignored `viz-bridge.js` lives under `<project>/.piframe/extension-data/piframe-opencourse/`, and Python interpreter selection is stored in trust-gated `<project>/.piframe/extension-settings/piframe-opencourse.json`.
- **Courses:** Upload OpenCourse `.zip` archives (schema v1.0–1.9), browse/filter library, read lessons (Markdown, KaTeX LaTeX, Shiki code highlighting, images, videos, sandboxed interactive HTML visualizations with selection bridge, quizzes, exercises, inline runnable `python-cell` blocks), and track progress.
- **Course Python Notebooks & Inline Python Cells:** Persistent per-course Python notebook + ephemeral lesson Python cells with rich output rendering (ANSI stdout/stderr, matplotlib PNG/JPEG, SVG, HTML, tracebacks). **Never bundles or downloads Python** — requires selecting an existing Python 3 environment on your machine and disables execution until one is selected.
- **Exercise Workbench:** CodeMirror 6 editor alongside the exercise brief, autosave + `Cmd/Ctrl+S`, conflict recovery, starter reset, and streaming **Run checks** output (`pytest` or `expected_output` + `stdin`) using the selected existing Python environment.
- **Course Projects:** Scaffolds project starter files under `<project>/.pi/piframe-extension-data/piframe-opencourse/courses/<id>/projects/<moduleId>/`, launches detected external editors (Cursor, VS Code, Zed, Sublime Text), Reveal in Finder, and completion tracking.
- **Documents (PDF Library):** Import local PDFs, background outline & text extraction into `meta.json` + `pages.json`, PDF.js reader with zoom, outline sidebar, file-based full-text search, read-progress tracking, and password unlock.
- **FSRS Flashcards:** Built-in course flashcards unlocked per completed lesson + personal flashcards for courses and documents with `ts-fsrs` spaced repetition (`Space`, `1`–`4`, `Esc`).
- **Pi Sidechat Integration:** Floating **Ask about this** highlight quoting across lessons, visualizations, notebooks, and PDFs; 9 spoiler-free awareness & chunked reading/search Pi tools (`opencourse_*`); and interactive `propose_flashcards` inline approval cards in Pi chat.

## Development

```bash
cd extensions/piframe-opencourse
npm install
npm run typecheck
npm run build
npm test
```

Install into `piframe` via **Settings → Extensions** (local path to `extensions/piframe-opencourse`) or `pi install ./extensions/piframe-opencourse`.
