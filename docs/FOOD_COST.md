# Costo por platillo (047)

Finanzas › **Costo por platillo** gives the real cost of each menu item for a date range. It works
backwards from what was spent on each ingredient and how many items that used it were sold. Pro,
owners and managers only.

    uses(i)          = Σ over items sold of units × recipe quantity of ingredient i
    cost per use(i)  = spend(i) ÷ uses(i)
    real cost(item)  = Σ over its ingredients of (its uses of i ÷ its units) × cost per use(i)

This is the "hybrid" first step of the monthly cost module: it replaces the owner's spreadsheet
("costo por platillo", "detalle", "recipes") with data entry that stays as light as the sheet.

## Inputs

| Input | Where it comes from |
| --- | --- |
| Ingredients | Existing stock items (Menú › Inventario), with their unit. |
| Recipes | Existing product and option recipes. POS lines use the recipe saved on the line at sale time, modifiers included. |
| POS sales | Existing order lines for the range's business dates, less voided units. |
| Platform sales | **New:** typed per day and platform (Uber Eats, Rappi, DiDi Food, other), one quantity per product. They use the product's current recipe (no modifiers). |
| Purchases | **New:** date, optional supplier and note, and lines of ingredient, quantity (in the stock item's unit) and amount paid. |

Purchases and platform counts are INSERT-only. A mistake is voided with a reason and entered
again; voided rows stay listed and are left out of the figures. Nothing here writes stock
movements, receipts, orders or expenses.

Database guards (047 triggers): a void is one-way (no un-voiding, no rewriting the reason); a
purchase's lines can only be inserted in the transaction that created it; a stock item's unit is
locked once a purchase line uses it (as recipes and movements already lock it). Dates must be real
calendar dates from 2020-01-01 to tomorrow's business date. Amounts accept a decimal comma
("25,50") and thousands commas ("1,234.50"). The report reads one REPEATABLE READ snapshot.

## What the report shows

- **Platillos:** units sold at the POS and on platforms, the typed (catalog) cost, the real cost,
  the current price and the margin. The status says **Completo**, **Sin receta**, or **Falta
  compra: …** when an ingredient it used had no purchases in the range. Exports to CSV.
- **Ingredientes:** bought, spend, used according to recipes, cost per unit used, purchase price
  and **comprado vs. usado** (bought ÷ used − 1). Without stock counts, that last figure mixes
  waste, over-portioning and stock carried between periods.
- **Gasto sin asignar:** spend on ingredients that no sold item used (oil, packaging…). It is
  shown apart, never spread.

## Known limits of this step

- No opening or closing stock count, so meat bought on the 30th and sold on the 2nd lands in the
  wrong period. Pick ranges that match how purchases are made (a week, a month).
- Recipe quantity and purchase quantity must use the stock item's unit (for example kg for
  cheese, with the recipe saying 0.12 kg per scoop).
- Platform item counts are typed in. Platform modifiers are not counted.
- POS units sold before an item had a recipe are not costed: the item shows "N vendidos antes de
  tener receta" and its cost is over the units that had one. Those sales' ingredients are also
  missing from "used", so the cost per use of those ingredients reads high for that range.
- The real cost is not written back to the product's cost.

## Growing into the full module

The tables only gain rows or neighbours; nothing here has to change:

- **Stock counts** (B2): a month-end count screen adds opening and closing stock to "used", and
  the report gains a confidence label.
- **Receipt photos and suppliers** (B1): a purchase line may also write a stock receipt and link
  a supplier; `food_cost_purchases.supplier` stays as free text for old rows.
- **Uber Eats item fetch** (B0): `delivery_item_days` replaces typed counts for the days it
  covers, in the same `externalUsage` step of `server/food-cost.ts`.
- **Write-back:** a button that sets the product's cost from the measured one.

## Code

- `migrations/047_food_cost.sql`, grants in `scripts/grants.sql` ("-- 047 food-cost")
- `shared/food-cost.ts`: inputs and `computeFoodCost` (pure)
- `server/food-cost.ts`, `server/routes/food-cost.ts`
- `src/features/food-cost/FoodCostTab.tsx`, `src/i18n/food-cost.ts`
- Tests: `tests/food-cost.test.ts`, `tests/food-cost-db.ts` (`npm run test:db:food-cost`),
  `tests/browser/food-cost.spec.ts`
