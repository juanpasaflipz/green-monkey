// Costo por platillo (047, docs/FOOD_COST.md): inputs, report shape and the pure computation.
//
//   uses(i)          = Σ over items sold of units × recipe quantity of ingredient i
//                      (POS lines carry their own recipe, modifiers included; delivery counts
//                      typed in use the product's current recipe)
//   cost per use(i)  = spend(i) ÷ uses(i)                  centavos per recipe unit
//   real cost(item)  = Σ over its ingredients of (uses of i by the item ÷ units) × cost per use(i)
//
// Spend on an ingredient no sold item used is shown apart ("sin asignar"), never spread.
import { Decimal } from "decimal.js";
import { z } from "zod";
import { id, money, type Label } from "./domain.js";
import { quantityText } from "./menu-schema.js";
import { addDays, isBusinessDate } from "./reports.js";

export const FOOD_COST_SOURCES = [
  "uber_eats",
  "rappi",
  "didi_food",
  "other",
] as const;
export type FoodCostSource = (typeof FOOD_COST_SOURCES)[number];
export const FOOD_COST_LIMITS = {
  purchaseLines: 30,
  externalLines: 200,
} as const;

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isBusinessDate, "invalid_date");

/** The earliest purchase or sale date accepted. */
export const FOOD_COST_FIRST_DATE = "2020-01-01";
/**
 * A purchase or platform-sale date the report can show and void later: a real date from
 * FOOD_COST_FIRST_DATE to tomorrow's business date (a ticket dated after midnight).
 */
export function foodCostDateAllowed(date: string, today: string): boolean {
  return (
    isBusinessDate(date) &&
    date >= FOOD_COST_FIRST_DATE &&
    date <= addDays(today, 1)
  );
}
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => (v ? v : null));

export const purchaseInput = z
  .object({
    operationId: id,
    purchasedOn: day,
    supplier: optionalText(120),
    note: optionalText(300),
    lines: z
      .array(
        z
          .object({ stockId: id, quantity: quantityText, subtotal: money })
          .strict(),
      )
      .min(1)
      .max(FOOD_COST_LIMITS.purchaseLines),
  })
  .strict();
export type PurchaseInput = z.input<typeof purchaseInput>;

export const externalSalesInput = z
  .object({
    operationId: id,
    soldOn: day,
    source: z.enum(FOOD_COST_SOURCES),
    note: optionalText(300),
    lines: z
      .array(
        z
          .object({
            productId: id,
            quantity: z.number().int().min(1).max(100_000),
          })
          .strict(),
      )
      .min(1)
      .max(FOOD_COST_LIMITS.externalLines),
  })
  .strict();
export type ExternalSalesInput = z.input<typeof externalSalesInput>;

export const voidInput = z
  .object({
    operationId: id,
    id,
    reason: z.string().trim().min(3).max(300),
  })
  .strict();

export type FoodCostIngredient = {
  stockId: string;
  name: string;
  unit: string;
  /** Quantity bought in the range, in the stock item's unit. */
  bought: string;
  /** Spend in the range, centavos. */
  spend: number;
  /** Recipe uses of the items sold in the range, in the stock item's unit. */
  used: string;
  /** spend ÷ used, centavos per unit (4 decimals); null without spend or without uses. */
  costPerUse: string | null;
  /** spend ÷ bought, centavos per unit (4 decimals); null without purchases. */
  purchasePrice: string | null;
  /** bought ÷ used − 1 in basis points (positive: more bought than recipes explain). */
  differenceBps: number | null;
  status: "ok" | "no_purchases" | "not_used";
};

export type FoodCostItem = {
  productId: string;
  name: Label;
  posUnits: number;
  externalUnits: number;
  /** The product's typed cost (catalog), centavos; null when none. */
  paperCost: number | null;
  /** Measured cost per unit, centavos; null when no ingredient of it has a cost per use. */
  realCost: number | null;
  /** Current catalog price, centavos. */
  price: number | null;
  /** (price − realCost) ÷ price in basis points. */
  marginBps: number | null;
  /** Stock ids it used that had no purchases in the range (its cost is incomplete). */
  missing: string[];
  /** POS units sold while their line had no recipe (before the recipe existed): not costed. */
  unrecipedUnits: number;
  /** Sold without any recipe: its cost cannot be measured. */
  noRecipe: boolean;
};

export type FoodCostPurchase = {
  id: string;
  purchasedOn: string;
  supplier: string | null;
  note: string | null;
  total: number;
  lines: {
    stockId: string;
    name: string;
    unit: string;
    quantity: string;
    subtotal: number;
  }[];
  voided: boolean;
  voidReason: string | null;
  createdBy: string;
};
export type FoodCostExternalSale = {
  id: string;
  soldOn: string;
  source: FoodCostSource;
  productId: string;
  name: Label;
  quantity: number;
  note: string | null;
  voided: boolean;
  voidReason: string | null;
};

export type FoodCostReport = {
  range: { from: string; to: string };
  ingredients: FoodCostIngredient[];
  items: FoodCostItem[];
  spendTotal: number;
  /** Spend on ingredients no item sold in the range used. */
  spendUnassigned: number;
  purchases: FoodCostPurchase[];
  externalSales: FoodCostExternalSale[];
  /** For the entry forms. */
  stockItems: { id: string; name: string; unit: string }[];
  products: { id: string; name: Label; hasRecipe: boolean }[];
};

export type FoodCostInput = {
  stock: { id: string; name: string; unit: string }[];
  /** One row per purchase line (voided purchases already left out). */
  spend: { stockId: string; quantity: string; subtotal: number }[];
  /** Recipe quantity used per item and ingredient, already multiplied by units sold. */
  usage: { productId: string; stockId: string; quantity: string }[];
  items: {
    productId: string;
    name: Label;
    posUnits: number;
    externalUnits: number;
    /** Of posUnits, those whose line carried no recipe. */
    unrecipedUnits: number;
    paperCost: number | null;
    price: number | null;
  }[];
};

const D = (v: Decimal.Value) => new Decimal(v);
const bps = (ratio: Decimal) =>
  ratio.mul(10_000).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

/** The report's ingredient and item rows from the range's spend, usage and sales. */
export function computeFoodCost(input: FoodCostInput): {
  ingredients: FoodCostIngredient[];
  items: FoodCostItem[];
  spendTotal: number;
  spendUnassigned: number;
} {
  const bought = new Map<string, { quantity: Decimal; spend: number }>();
  for (const line of input.spend) {
    const b = bought.get(line.stockId) ?? { quantity: D(0), spend: 0 };
    b.quantity = b.quantity.add(line.quantity);
    b.spend += line.subtotal;
    bought.set(line.stockId, b);
  }
  const used = new Map<string, Decimal>();
  const byItem = new Map<string, Map<string, Decimal>>();
  for (const u of input.usage) {
    const q = D(u.quantity);
    if (q.lte(0)) continue;
    used.set(u.stockId, (used.get(u.stockId) ?? D(0)).add(q));
    const m = byItem.get(u.productId) ?? new Map<string, Decimal>();
    m.set(u.stockId, (m.get(u.stockId) ?? D(0)).add(q));
    byItem.set(u.productId, m);
  }

  const costPerUse = new Map<string, Decimal>();
  let spendTotal = 0;
  let spendUnassigned = 0;
  const ingredients: FoodCostIngredient[] = [];
  const known = new Map(input.stock.map((s) => [s.id, s]));
  const ids = new Set([...bought.keys(), ...used.keys()]);
  for (const stockId of ids) {
    const s = known.get(stockId) ?? { id: stockId, name: "", unit: "" };
    const b = bought.get(stockId);
    const u = used.get(stockId) ?? D(0);
    spendTotal += b?.spend ?? 0;
    let status: FoodCostIngredient["status"] = "ok";
    let perUse: Decimal | null = null;
    if (!b) status = "no_purchases";
    else if (u.lte(0)) {
      status = "not_used";
      spendUnassigned += b.spend;
    } else {
      perUse = D(b.spend).div(u);
      costPerUse.set(stockId, perUse);
    }
    ingredients.push({
      stockId,
      name: s.name,
      unit: s.unit,
      bought: (b?.quantity ?? D(0)).toFixed(),
      spend: b?.spend ?? 0,
      used: u.toFixed(),
      costPerUse: perUse ? perUse.toFixed(4) : null,
      purchasePrice: b ? D(b.spend).div(b.quantity).toFixed(4) : null,
      differenceBps: b && u.gt(0) ? bps(b.quantity.div(u).sub(1)) : null,
      status,
    });
  }
  ingredients.sort(
    (a, b) => b.spend - a.spend || a.name.localeCompare(b.name, "es"),
  );

  const items: FoodCostItem[] = input.items.map((it) => {
    // Units sold without a recipe on their line used ingredients nobody counted: the cost per
    // unit is over the units that carried a recipe, and the item is flagged incomplete.
    const units = it.posUnits + it.externalUnits - it.unrecipedUnits;
    const lines = byItem.get(it.productId);
    const missing: string[] = [];
    let total = D(0);
    let priced = 0;
    for (const [stockId, q] of lines ?? []) {
      const c = costPerUse.get(stockId);
      if (!c) missing.push(stockId);
      else {
        total = total.add(q.mul(c));
        priced++;
      }
    }
    const realCost =
      units > 0 && priced > 0
        ? total.div(units).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
        : null;
    return {
      productId: it.productId,
      name: it.name,
      posUnits: it.posUnits,
      externalUnits: it.externalUnits,
      paperCost: it.paperCost,
      realCost,
      price: it.price,
      marginBps:
        realCost !== null && it.price
          ? bps(D(it.price - realCost).div(it.price))
          : null,
      missing: missing.sort(),
      unrecipedUnits: it.unrecipedUnits,
      noRecipe: !lines || lines.size === 0,
    };
  });
  items.sort(
    (a, b) =>
      b.posUnits + b.externalUnits - (a.posUnits + a.externalUnits) ||
      a.name.es.localeCompare(b.name.es, "es") ||
      (a.productId < b.productId ? -1 : 1),
  );
  return { ingredients, items, spendTotal, spendUnassigned };
}
