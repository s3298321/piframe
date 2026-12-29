---
name: diet-coach
description: Workflows and best practices for kitchen inventory, nutrition macro estimation, label and unit hygiene, pantry-aware cooking suggestions, meal-prep batches with portion multipliers, grocery restocking, ingredient substitutions, and daily Regime meal planning and logging using piframe-diet tools. Load this skill whenever the user asks about groceries, pantry stock, macros, recipes, meal prep, batches, leftovers, portion multipliers, meal plans, what they ate, or what to cook.
---

# Diet & Cooking Assistant Guide (`piframe-diet`)

Use this skill whenever helping the user manage **Inventory**, author or adapt **Cookbook** recipes, plan **Batches**, track daily meals in **Regime**, restock groceries, or decide what to cook. All data lives locally under `<vault>/.pi/piframe-extension-data/piframe-diet/`.

---

## 1. Check Live Context First

- Call `diet_get_active_context` whenever the user refers to *"this recipe"*, *"this batch"*, *"today"*, *"this day"*, or *"what I'm looking at"* — it returns `tab` (`inventory`, `cookbook`, `batches`, `regime`), `recipeId`, `batchId`, and `regimeDate`.
- Outside `piframe` desktop, it returns `{ mode: "cli" }` — proceed normally with the read/write tools.
- Before recommending meals or edits, inspect live pantry state with `diet_list_inventory` and `diet_list_recipes` (passing `canMakeNow: true` when looking for recipes cookable right now for 1 portion).

---

## 2. Macro Estimation & Basis Rules

- Macros are stored **per reference basis (`macroBasis`)**, never for the current total stock quantity, so updating stock quantities never corrupts nutrition math.
- Default `macroBasis` by unit family:
  - Mass (`mg`, `g`, `kg`, `oz`, `lb`) → `{ amount: 100, unit: "g" }`
  - Volume (`ml`, `cl`, `dl`, `l`, `tsp`, `tbsp`, `cup`, `fl_oz`) → `{ amount: 100, unit: "ml" }`
  - Piece (`pcs`) or custom countable units (`egg`, `slice`, `scoop`, `clove`, `can`, `pack`) → `{ amount: 1, unit: "<unit>" }`
- When the user adds groceries or ingredients without reading the nutrition label:
  - Provide realistic typical nutrition-label values for `protein`, `carbs`, and `fat` (grams per `100 g`, `100 ml`, or `1 pcs`).
  - **Always tell the user clearly that the macros are estimates** and invite them to share the exact package label to refine them via `diet_update_inventory_item`.
- Calories (`kcal`) are derived automatically as `round(protein * 4 + carbs * 4 + fat * 9)`.

---

## 3. Label & Unit Hygiene

- **Keep ingredient labels consistent** across Inventory and Cookbook so matching, auto-macro calculation, and batch deduction work seamlessly (matching is case-insensitive and whitespace-collapsed, e.g., `"Chicken Breast"` matches `"chicken breast"` — avoid mixing `"Chicken Breast Fillets"` and `"Boneless Chicken"` for the same pantry item).
- **Use compatible unit families** between a recipe ingredient and its matching Inventory item:
  - Mass converts cleanly across `mg`, `g`, `kg`, `oz`, `lb`.
  - Volume converts cleanly across `ml`, `cl`, `dl`, `l`, `tsp`, `tbsp`, `cup`, `fl_oz`.
  - Never guess conversions across incompatible families (e.g., `g` vs `ml`, or `g` vs `clove`). If a tool reports `EUNIT_MISMATCH`, explain the conflicting units clearly and ask the user whether to normalize the Inventory item or recipe ingredient.
- **Keep zero-stock items** in Inventory instead of deleting them (`diet_complete_batch` preserves them automatically at `quantity: 0`), so brand, unit, and nutrition labels stay ready for future restocking.

---

## 4. Authoring & Adapting Recipes

- Use `diet_create_recipe` and `diet_update_recipe`. Each recipe stores frontmatter metadata, ingredients (per **1 portion**), optional `alternative` specs, `macrosPerPortion`, and Markdown `instructions` in one self-contained `recipe.md` file.
- Pass `autoCalculateMacros: true` when you want `macrosPerPortion` computed from inline `primary.macros` and matching Inventory items. Check the returned `unmatchedIngredients` array — if any ingredients lacked nutrition data, either fill them in or inform the user.
- Keep `instructions` crisp and practical with clear step ordering and timing. When attaching a photo with `diet_attach_recipe_image`, insert the returned `![alt](images/<filename>)` snippet into `instructions` if the user wants it displayed inline.
- When suggesting pantry-aware recipes:
  1. Call `diet_list_inventory({ inStockOnly: true })` and `diet_list_recipes({ canMakeNow: true })`.
  2. Call `diet_get_recipe` on shortlisted options to inspect per-ingredient availability and alternatives.
  3. Suggest both makeable-now dishes and near-misses (naming the 1–2 missing items to buy).

---

## 5. Batch Meal-Prep, Multipliers, Alternatives & Restocking Workflow

1. **Plan a batch:** Call `diet_create_batch` with `{ title, notes?, dishes: [{ recipeId, portions, multiplier?, ingredientChoices? }] }`.
   - Use `multiplier` (`> 0`, default `1`, e.g., `1.1`) when scaling a recipe's canonical 1-portion baseline — both ingredient deductions and per-portion macros scale proportionally, and the multiplier is baked into the batch snapshot when completed.
   - Smart defaults automatically pick an `alternative` when `primary` is short and the `alternative` is covered by current stock.
2. **Review grocery shortfalls:** Inspect `shoppingList` and `canComplete` returned by `diet_create_batch` / `diet_get_batch`. Group shortages clearly into:
   - `missing` / `partial` items to buy (with exact missing quantities and units), and
   - `unit_mismatch` items that need unit alignment.
3. **Substitute or resize:** When pantry stock makes a swap smarter (or the user asks to swap or scale), call `diet_update_batch` with `updateDishes: [{ dishId, portions?, multiplier?, ingredientChoices: { "<ingredientId>": "alternative" } }]` (or `"primary"`). Choices become sticky once set.
4. **Restock after shopping:** Call `diet_restock_inventory_item` with `{ id?, label?, brand?, quantity, unit, macros? }`:
   - Prefer passing `id` when known, or `(label, brand?)` when unambiguous.
   - If `EAMBIGUOUS_INVENTORY` is returned, show the listed candidates (`id`, `brand`, `quantity`, `unit`) and ask the user which pack to top up.
   - If no item exists yet, supply estimated `macros` (flagged clearly) to create it in one step.
5. **Complete the batch:** Call `diet_complete_batch({ id, preparedAt? })` once cooked.
   - Completion is **strictly gated**: if any ingredient is short, missing, or unit-mismatched, it makes zero changes and returns `EINSUFFICIENT_INVENTORY` with structured `shortfalls`. Resolve shortfalls via restocking, editing portions/multipliers, or switching alternatives before retrying.
   - Once `done`, the batch's `preparedAt`, dishes, and `completedSnapshot` deductions are immutable. Check live leftover counts via `portionUsage` on `diet_list_batches` / `diet_get_batch` (or `diet_list_available_batch_portions`). Use `diet_cancel_batch` if a planned batch is abandoned without cooking.

---

## 6. Daily Regime Planning, Logging & Undo

1. **Inspect before recommending or logging:**
   - Call `diet_get_regime_day` (`date?`, defaulting to local today `YYYY-MM-DD`) to review a single day's Breakfast/Lunch/Dinner/Other timeline and consumed/planned/full-day totals.
   - Call `diet_list_regime_range({ startDate, endDate, status? })` for multi-day planning or intake summaries.
   - **Always call `diet_list_available_batch_portions` before suggesting batch leftovers.** Pass `includeInProgress: false` when suggesting meals to eat immediately; `in_progress` batch dishes may be planned ahead but cannot be marked consumed until the batch is completed.
2. **Add meals (`diet_add_regime_entry`):**
   - `source: "batch"` (`batchId`, `dishId`, `portions`) — inherits the batch dish's baked-in `multiplier` automatically and **never deducts from Inventory** (stock was deducted when the batch completed).
   - `source: "cookbook"` (`recipeId`, `portions`, optional `multiplier` default `1`, optional `ingredientChoices`) — scales ingredients and macros by `portions * multiplier` and deducts Inventory on consume.
   - `source: "inventory"` (`inventoryItemId`, `quantity`, `unit`) — deducts directly from the specified Inventory item on consume.
   - Pass `consumeNow: true` to log an already-eaten meal atomically; omit it to save as `planned`.
3. **Edit or reschedule planned entries:** Use `diet_update_regime_entry({ date, id, newDate?, mealSlot?, ... })` to edit notes, portions, `multiplier`, choices, quantity, unit, or move an entry to another date.
4. **Strict consume gating:** Call `diet_consume_regime_entry({ date, id, consumedAt? })` to mark a planned meal eaten. If stock is short/mismatched or the batch is still `in_progress`/cancelled, it makes zero changes and returns `EINSUFFICIENT_INVENTORY` or `EVALIDATION` with clear blockers — resolve them (restock, finish batch, swap alternative, or adjust portions/multiplier) before retrying.
5. **Use Undo instead of manual inventory math:** Consumed entries are read-only with a frozen snapshot. Whenever fixing a mistake (wrong meal, wrong multiplier, accidental tap), call `diet_unconsume_regime_entry({ date, id })` to revert it to `planned` and losslessly restore deducted Inventory quantities (or free batch portions), then edit or delete with `diet_delete_regime_entry({ date, id })`.

---

## 7. Navigating the Workspace (`piframe` desktop)

- When hosted inside `piframe`, use `diet_navigate` (`{ tab?, recipeId?, batchId?, date? }`) to bring the user directly to the relevant tab (`inventory`, `cookbook`, `batches`, `regime`), recipe, batch, or Regime date after creating or discussing it.
- In CLI mode, `diet_navigate` returns a graceful unavailable error — simply summarize the result in text instead.
