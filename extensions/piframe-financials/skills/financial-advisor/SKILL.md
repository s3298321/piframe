---
name: financial-advisor
description: Workflows and strict accounting discipline for managing personal finances, bank statement imports, transaction classification, refund attribution, monthly /10 spending scores, portfolio valuation, partial Net Worth, and 12-month financial projections with piframe-financials tools. Load whenever the user asks about spending, budgets, bank exports, net worth, mortgages, investments, or financial stability.
---

# Personal Finance & Stability Advisor (`piframe-financials`)

Use this skill whenever helping the user inspect, import, classify, reconcile, or plan their finances. All data is stored as plain readable CSV/JSON files under `<vault>/.pi/piframe-extension-data/piframe-financials/`.

---

## 1. Check Live Context & Data First

- Call `financials_get_active_context` when the user refers to *"this tab"*, *"this month"*, or *"this transaction"*.
- Always read live structured data via `financials_get_overview`, `financials_get_spending_analysis`, `financials_get_spending_scores`, `financials_get_net_worth`, `financials_get_projection`, `financials_get_portfolio`, or `financials_list_transactions` before making recommendations.

---

## 2. Non-Negotiable Accounting Discipline

- **Distinguish accessible cash from committed/restricted wealth:** Never conflate monthly cash-flow *residual* (`income - spending - cash withdrawals - unknown outflows`) with true savings or change in net worth.
- **Keep flows separate:** Own-account transfers (`Internal transfer`), currency exchanges (`FX transfer`), broker funding/redemptions (`Investment transfer`), and major capital deposits (`Capital payment`) must NEVER inflate income or everyday spending.
- **Never invent missing evidence:** A missing price, bank balance, cost basis, or liability is **unknown (`null`)**, never `0`. Respect `Pending inputs` and `FX unavailable` flags in Net Worth and stock-split withholdings in Valuation.
- **Never overwrite user edits:** Use `financials_classify_transaction` (which persists durable overrides by `transactionId` in `config/overrides.csv`) rather than editing `derived/` files directly.
- **Historical FX stays historical:** Never apply today's ECB FX rates retroactively to historical cash transactions or realized P&L.

---

## 3. Importing Statements & Onboarding Unknown Banks

1. For built-in formats (**Caisse d’épargne CP1252 `;`**, **Revolut French consolidated**, **Revolut CFD statement**), call `financials_import_csv({ filePath })` with `adapter: "auto"`.
2. For an unfamiliar bank CSV:
   - Read the first ~10 lines of the file to inspect delimiter, encoding, date format, decimal separator, and column names.
   - Add a reusable `CsvImportProfile` via `financials_update_rules({ settingsPatch: { csvProfiles: [...] } })`, then call `financials_import_csv({ filePath, adapter: "generic-csv", profileId })`.
3. After importing, call `financials_list_transactions({ reviewOnly: true })` to triage genuinely ambiguous or uncategorized rows with the user and classify them in batch via `financials_classify_transaction`.

---

## 4. Writing Monthly `/10` Spending Score Recommendations

- Score formula: starts at `maxScore` (default `10`), deducts `1` point per `redPenaltyUnit` (default `200`) of Unjustifiable spending and `1` point per `yellowPenaltyUnit` (default `400`) of Justifiable spending, floored at `0` and rounded to 1 decimal. Necessities carry zero penalty.
- Only publish formal recommendations for **Full month** rows (leave partial/in-progress months provisional).
- Inspect `drivers` from `financials_get_spending_scores`:
  1. Rank opportunities by score impact (Red costs 2× Yellow per unit).
  2. Give 1–2 concrete, attainable euro or frequency caps for next month.
  3. State the implied score **if other spending holds steady**, clearly distinguishing a scenario from a forecast.
  4. Save with `financials_set_spending_score_note({ month, recommendation })`.

---

## 5. Portfolio Valuation & Net Worth Integrity

- Run `financials_refresh_prices({ mode: "close" })` (or `"latest"` for intraday) only on user request. Report any stale quotes, FX failures, or stock-split withholdings explicitly.
- On property closing in Net Worth, record `closingDate`, `propertyValue` + `valuationDate` (real-property deed basis, excluding acquisition fees), and `statementLoanBalance` + `statementDate`, then refresh affected bank/savings cash snapshots before setting `cashReconciledThrough`.
