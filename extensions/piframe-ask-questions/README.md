# piframe-ask-questions

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` chat-block UI that lets the Pi chat agent ask the user structured interactive questions inline in chat.

- **Vanilla `pi` TUI compatible:** Registers the `ask_questions` tool (and `/ask-questions` info command) in `./index.ts` with zero runtime dependencies. When run in vanilla `pi` TUI, it falls back sequentially to `ctx.ui.select`, `ctx.ui.input`, and `ctx.ui.confirm`. In headless/print sessions, it returns a clear informative message.
- **piframe inline chat block:** Bundles a self-contained ES module (`./dist/piframe/questions.mjs`, built automatically on `prepack` for npm releases) providing:
  - Single-select radio choices and multi-select checkbox choices with optional option descriptions
  - Optional inline `"Other"` custom text input (`allowCustom`, enabled by default for option questions)
  - Pure free-text questions (when `options` is omitted or empty)
  - Single-question and multi-question layouts with topic chips and live answered progress
  - Required-question validation, keyboard shortcuts (`Cmd/Ctrl+Enter` to submit, `Escape` to skip/cancel), and disabled submitting states
  - Persistent read-only Q&A summary cards in the chat transcript (`mode: 'tool'`), including running/waiting, answered, skipped/cancelled, and error/blocked states
  - Native Bond (dark) & Panda (light) theme styling via piframe CSS variables

## Tool Schema (`ask_questions`)

```json
{
  "title": "Project setup",
  "description": "Pick your defaults before generating files.",
  "questions": [
    {
      "id": "framework",
      "header": "Framework",
      "question": "Which frontend framework should we use?",
      "options": [
        { "label": "React", "description": "Component-based UI with hooks" },
        { "label": "Vue", "description": "Progressive SFC templates" }
      ],
      "allowCustom": true,
      "required": true
    },
    {
      "id": "features",
      "header": "Features",
      "question": "Which optional features should be enabled?",
      "options": ["TypeScript", "ESLint", "Vitest"],
      "multiSelect": true,
      "required": false
    },
    {
      "id": "notes",
      "question": "Any additional constraints?",
      "placeholder": "Optional notes…",
      "required": false
    }
  ]
}
```

## Installation

When installing from a local source checkout, build the browser bundle first:

```bash
cd extensions/piframe-ask-questions
npm install
npm run build
```

Then install into Pi / piframe globally or per-project:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory (or its npm spec once published).
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-ask-questions
  ```

## Development

```bash
npm install
npm run build      # Bundles src/questions.ts -> dist/piframe/questions.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
