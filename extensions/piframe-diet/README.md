# piframe-diet

A standard [Pi](https://github.com/earendil-works/pi) extension package with a `"piframe"` local workspace for managing kitchen **Inventory**, a Markdown **Cookbook**, **Batches**, and a daily **Regime** backed by plain, git-committable files in your vault.

- **Vanilla `pi` TUI compatible:** Registers `./dist/piframe/pi-extension.mjs` (zero external runtime npm dependencies) and ships an on-demand Pi skill under `./skills/diet-coach`, storing data lazily under `<vault>/.pi/piframe-extension-data/piframe-diet/`. Vanilla `pi` ignores the `"piframe"` manifest field completely.
- **File-backed & local-only:** Stores kitchen stock in `inventory.json`, self-contained recipes with YAML frontmatter and sibling `images/` in `recipes/<slug>--<id>/recipe.md`, cooking logs in `batches/<slug>--<id>.json`, and daily meal plans/logs in `regime/<YYYY-MM-DD>.json`. No network APIs or SQLite.
- **Diet workspace (`./dist/piframe/workspace.mjs`):**
  - **Inventory:** Track items by label, brand, quantity, unit, and macros per reference basis with live `kcal` preview, quick stock steppers, and restock popovers
  - **Cookbook:** Master-detail recipe reader and editor with Markdown instructions, local photo attachments, auto-calculated per-portion macros, optional ingredient alternatives, and live pantry readiness
  - **Batches:** Plan meal-prep batches with portion steppers, per-dish **recipe multipliers** (scaling both ingredient quantities and per-portion macros proportionally while keeping canonical recipes untouched), primary/alternative ingredient toggles, aggregated grocery shortfalls, one-click restock, strict inventory deduction on completion, live remaining-portion tracking (`batchPortionUsage`), and frozen read-only history for completed batches
  - **Regime:** Plan and log daily meals across **Breakfast**, **Lunch**, **Dinner**, and **Other** from **Batch leftovers** (never double-deducting inventory), **Cookbook recipes** (with optional portion multipliers and ingredient substitutions), or direct **Inventory items**. Tracks consumed vs. full-day macro and `kcal` totals, enforces strict inventory/batch-completion gating on consume, freezes a `consumedSnapshot` on eaten entries, and supports **lossless Undo** (`unconsume`) that restores exact deducted inventory quantities and frees batch portions
  - Live sync with Pi tool calls, workspace navigation (`diet_navigate`, `diet_get_active_context`), and Bond (dark) / Panda (light) theme integration

## Installation

- **In piframe:** Open **Settings → Extensions** and install `npm:piframe-diet`.
- **Via Pi CLI:**
  ```bash
  pi install npm:piframe-diet
  ```

## Development

```bash
npm install
npm run build      # Builds dist/piframe/{workspace,main,pi-extension}.mjs (also runs on prepack)
npm run typecheck  # TypeScript check
npm test           # Vitest suite
```

## License

MIT
