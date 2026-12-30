# `piframe-financials`

Local-only, plain-file personal finance, spending discipline, portfolio valuation, partial Net Worth, and 12-month financial projection workspace for **piframe** and **Pi**.

## Features

- **Immutable-Raw Bank Statement Pipeline:** Archive raw exports byte-for-byte under `raw/YYYY-MM-DD/` with deterministic SHA-256 max-multiplicity deduplication, provenance links, running-balance verification, and overlap-anomaly detection.
- **Built-in & Custom Bank CSV Adapters:** Auto-detects Caisse d’épargne (CP1252 `;`), Revolut French consolidated multi-section exports (EUR/USD cash + Stocks/CFD/Crypto), and Revolut CFD statements—plus a Generic CSV column mapper with saved reusable profiles and manual transactions.
- **Durable Classification & Cross-Account Transfers:** 10 canonical flows (`Expense`, `Refund`, `Income`, `Internal transfer`, `Investment transfer`, `FX transfer`, `Cash withdrawal`, `Capital payment`, `Unclassified outflow`, `Unclassified inflow`), ordered regex merchant rules, durable `overrides.csv` keyed by transaction ID, 1:1 cross-bank transfer matching, and a focused Review Queue.
- **Spending Discipline & Monthly `/10` Score:** Refund-to-purchase attribution across the full ledger, configurable Necessities / Justifiable / Unjustifiable groups, ranked reduction targets, recurring-merchant monitoring, and monthly `/10` Spending Score with coverage badges and editable next-month recommendations.
- **Portfolio & On-Demand Live Valuation:** Combines trade-reconstructed holdings with user-confirmed dated snapshots, direction-aware CFD reconciliation, and on-demand public quote refreshes (Yahoo Finance completed daily closes with stock-split withholding, CoinGecko explicit token IDs, ECB XML daily reference FX).
- **Partial Net Worth & 12-Month Projection:** Tracks cash, priced holdings, retirement, extra assets, debts, non-cash balances, and pre/post-closing properties with mortgage payment ledgers (`Pending inputs` guard prevents double-counting mid-closing), paired with a reserve-gated 12-month multi-loan projection and actual-vs-target checks.
- **Pi CLI Parity & Skill:** Zero-dependency `dist/piframe/pi-extension.mjs` exposing 20 `financials_*` tools plus an on-demand `financial-advisor` skill (`skills/financial-advisor/SKILL.md`).

## File Storage Layout

All data is stored as plain readable CSV/JSON files inside `<vault>/.pi/piframe-extension-data/piframe-financials/`:

- `raw/` — immutable archived original bank CSV exports
- `config/` — `settings.json`, `overrides.csv`, `cash-snapshots.csv`, `holdings-snapshots.csv`, `price-sources.json`, `recurring-merchants.json`
- `state/` — `manual-transactions.csv`, `net-worth.json`, `projection.json`, `spending-scores.json`
- `derived/` — deterministically regenerated canonical CSV/JSON files + `valuation-history/`

## Development & Verification

Requires Node.js `>= 22.19.0`.

```bash
cd extensions/piframe-financials
npm run typecheck
npm test
npm run build
```
