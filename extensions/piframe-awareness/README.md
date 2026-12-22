# piframe-awareness

A standard [Pi](https://github.com/earendil-works/pi) extension package that gives Pi chat sessions (and Voice Mode background delegations) on-demand workspace awareness tools without injecting active file state into every prompt.

## Tools

- **`get_active_file`**: Returns the vault-relative path of the file currently open in piframe (or states that no file is currently open).
- **`get_navigation_history`**: Returns up to the last 15 navigation turns (recently opened files), ordered most-recent first with ISO timestamps. Accepts an optional `limit` parameter (`1–15`, default `15`).

Both tools are read-only, parallel-safe, and have zero runtime npm dependencies:
- Inside **piframe**, they read live state directly from the host bridge (`globalThis.__PIFRAME__`).
- In standalone **`pi` CLI** sessions opened inside a piframe vault, they automatically fall back to reading `<cwd>/.piframe/piframe.db` in read-only mode.

## Slash Command

- **`/awareness`**: Displays a quick notification with the currently open file and recent navigation turn count.

## Installation

Install into Pi / piframe globally or per-vault:

- **In piframe:** Open **Settings → Extensions** and install the local path to this directory (`extensions/piframe-awareness`).
- **Via Pi CLI:**
  ```bash
  pi install ./extensions/piframe-awareness
  ```

## Development

```bash
npm install
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```
