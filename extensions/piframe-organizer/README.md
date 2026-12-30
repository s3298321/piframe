# piframe-organizer

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` local workspace for managing **Purposes**, **Strategic Goals**, and **Tacticals** (Kanban) backed by plain JSON files in your vault.

- **Vanilla `pi` TUI compatible:** Registers `./index.ts` (zero runtime npm dependencies) and ships an on-demand Pi skill under `./skills`, storing data under `<vault>/.pi/piframe-extension-data/piframe-organizer/`. Vanilla `pi` ignores the `"piframe"` manifest field completely.
- **Privacy-aware:** Never reads, decrypts, overwrites, or unlinks `.pifenc` encrypted files.
- **Organizer workspace (`./dist/piframe/workspace.mjs`):**
  - Left-ribbon workspace with Purposes, Strategic Goals (active & archived), and Tacticals Kanban (`requires_action`, `action_planned`, `requires_routine`, `waiting`, `benched`, `done`) with per-tactical planned actions and urgency indicators
  - Live sync with Pi tool calls and Bond (dark) / Panda (light) theme integration

## Installation

- **In piframe:** Open **Settings → Extensions** and install `npm:piframe-organizer`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-organizer
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/workspace.mjs and dist/piframe/main.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT
