// Costo por platillo (047, docs/FOOD_COST.md): purchases and delivery item counts typed in by a
// manager, and the read-only report that puts them next to POS sales and recipes. Pro only.
// Nothing here writes stock, orders or any table outside 047.
import { randomUUID } from "node:crypto";
import { Decimal } from "decimal.js";
import type { Tx } from "./db.js";
import { audit, once } from "./orders.js";
import { managers, permit } from "./auth.js";
import { requirePro } from "./entitlements.js";
import { requireSelling } from "./free-limits.js";
import { DomainError, type Label, type Session } from "../shared/domain.js";
import {
  currentBusinessDate,
  LIMITS,
  parseRange,
  type DateRange,
} from "../shared/reports.js";
import {
  computeFoodCost,
  externalSalesInput,
  foodCostDateAllowed,
  purchaseInput,
  voidInput,
  type FoodCostExternalSale,
  type FoodCostPurchase,
  type FoodCostReport,
  type FoodCostSource,
} from "../shared/food-cost.js";
import { lineFacts } from "./reports/summary.js";

type Row = Record<string, any>;
const label = (v: unknown): Label =>
  v && typeof v === "object" && "es" in v
    ? {
        es: String((v as Label).es),
        en: String((v as Label).en ?? (v as Label).es),
      }
    : { es: "", en: "" };
const intOrNull = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;

function requireDate(s: Session, date: string) {
  if (!foodCostDateAllowed(date, currentBusinessDate(s.restaurant)))
    throw new DomainError("food_cost_date_invalid", 400);
}

/** Registers one purchase (a ticket or a market buy) with its ingredient lines. */
export async function recordPurchase(tx: Tx, s: Session, raw: unknown) {
  permit(s, managers);
  const p = purchaseInput.parse(raw);
  requireDate(s, p.purchasedOn);
  return once(tx, s, p.operationId, "food_cost.purchase", p, async () => {
    await requireSelling(tx, s);
    await requirePro(tx);
    const stockIds = [...new Set(p.lines.map((l) => l.stockId))].sort();
    // FOR SHARE (in id order): a concurrent unit change of these items waits, then finds the
    // lines and refuses (unit_locked); the 047 trigger refuses it in the database as well.
    const found =
      await tx`select id from stock_items where id = any(${stockIds}::uuid[]) and archived_at is null
        order by id for share`;
    if (found.length !== stockIds.length)
      throw new DomainError("food_cost_unknown_stock", 400);
    for (const l of p.lines)
      if (new Decimal(l.quantity).lte(0))
        throw new DomainError("invalid_quantity");
    const total = p.lines.reduce((a, l) => a + l.subtotal, 0);
    await tx`insert into food_cost_purchases(tenant_id,id,purchased_on,supplier,note,total,created_by)
      values(${s.tenantId},${p.operationId},${p.purchasedOn},${p.supplier},${p.note},${total},${s.employeeId})`;
    for (const [position, l] of p.lines.entries())
      await tx`insert into food_cost_purchase_lines(tenant_id,purchase_id,position,stock_id,quantity,subtotal)
        values(${s.tenantId},${p.operationId},${position},${l.stockId},${l.quantity},${l.subtotal})`;
    await audit(tx, s, "food_cost.purchase", p.operationId, {
      purchasedOn: p.purchasedOn,
      total,
      lines: p.lines.length,
    });
    return { id: p.operationId };
  });
}

/** Records items sold outside the POS (a delivery platform), one row per product. */
export async function recordExternalSales(tx: Tx, s: Session, raw: unknown) {
  permit(s, managers);
  const p = externalSalesInput.parse(raw);
  requireDate(s, p.soldOn);
  return once(tx, s, p.operationId, "food_cost.external_sales", p, async () => {
    await requireSelling(tx, s);
    await requirePro(tx);
    const productIds = [...new Set(p.lines.map((l) => l.productId))];
    if (productIds.length !== p.lines.length)
      throw new DomainError("food_cost_duplicate_product", 400);
    const found =
      await tx`select id from catalog where id = any(${productIds}::uuid[])`;
    if (found.length !== productIds.length)
      throw new DomainError("food_cost_unknown_product", 400);
    const ids: string[] = [];
    for (const l of p.lines) {
      const rowId = randomUUID();
      ids.push(rowId);
      await tx`insert into food_cost_external_sales(tenant_id,id,sold_on,source,product_id,quantity,note,created_by)
        values(${s.tenantId},${rowId},${p.soldOn},${p.source},${l.productId},${l.quantity},${p.note},${s.employeeId})`;
    }
    await audit(tx, s, "food_cost.external_sales", p.operationId, {
      soldOn: p.soldOn,
      source: p.source,
      lines: p.lines.length,
      units: p.lines.reduce((a, l) => a + l.quantity, 0),
    });
    return { ids };
  });
}

async function voidRow(
  tx: Tx,
  s: Session,
  raw: unknown,
  table: "food_cost_purchases" | "food_cost_external_sales",
  kind: string,
) {
  permit(s, managers);
  const p = voidInput.parse(raw);
  return once(tx, s, p.operationId, kind, p, async () => {
    await requirePro(tx);
    const [row] =
      table === "food_cost_purchases"
        ? await tx`select voided_at from food_cost_purchases where id=${p.id} for update`
        : await tx`select voided_at from food_cost_external_sales where id=${p.id} for update`;
    if (!row) throw new DomainError("not_found", 404);
    if (row.voided_at) throw new DomainError("food_cost_already_voided", 409);
    if (table === "food_cost_purchases")
      await tx`update food_cost_purchases set voided_at=now(), voided_by=${s.employeeId}, void_reason=${p.reason}
        where id=${p.id}`;
    else
      await tx`update food_cost_external_sales set voided_at=now(), voided_by=${s.employeeId}, void_reason=${p.reason}
        where id=${p.id}`;
    await audit(tx, s, kind, p.id, { reason: p.reason });
    return { ok: true };
  });
}
export const voidPurchase = (tx: Tx, s: Session, raw: unknown) =>
  voidRow(tx, s, raw, "food_cost_purchases", "food_cost.purchase_void");
export const voidExternalSale = (tx: Tx, s: Session, raw: unknown) =>
  voidRow(tx, s, raw, "food_cost_external_sales", "food_cost.external_void");

/**
 * POS units and recipe usage per item for the business dates of the range. A line's units are
 * its quantity less voided units (waste included: it is in the overrun, not in uses), and its
 * recipe is the one persisted on the line at sale time, modifiers included.
 */
async function posUsage(tx: Tx, range: DateRange) {
  const [units, usage] = await Promise.all([
    tx<Row[]>`
      with lf as (${lineFacts(tx, range)})
      select product_id, (array_agg(data->'name' order by business_date desc, line_id desc))[1] as name,
        sum(qty - voided_units)::int8 as units,
        coalesce(sum(qty - voided_units) filter (
          where jsonb_typeof(data->'recipe') is distinct from 'array'
             or jsonb_array_length(data->'recipe') = 0), 0)::int8 as unreciped
      from lf where qty - voided_units > 0 group by product_id`,
    tx<Row[]>`
      with lf as (${lineFacts(tx, range)})
      select lf.product_id, r->>'stockId' as stock_id,
        sum((lf.qty - lf.voided_units) * (r->>'quantity')::numeric)::text as quantity
      from lf
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(lf.data->'recipe') = 'array' then lf.data->'recipe' else '[]'::jsonb end) r
      where lf.qty - lf.voided_units > 0
      group by lf.product_id, r->>'stockId'`,
  ]);
  return { units, usage };
}

/** Delivery item counts of the range, with each product's current recipe. */
async function externalUsage(tx: Tx, range: DateRange) {
  const [units, usage] = await Promise.all([
    tx<Row[]>`
      select product_id, sum(quantity)::int8 as units from food_cost_external_sales
      where voided_at is null and sold_on between ${range.from}::date and ${range.to}::date
      group by product_id`,
    tx<Row[]>`
      select x.product_id, r->>'stockId' as stock_id, sum(x.quantity * (r->>'quantity')::numeric)::text as quantity
      from food_cost_external_sales x
      join catalog c on c.id = x.product_id
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(c.data->'recipe') = 'array' then c.data->'recipe' else '[]'::jsonb end) r
      where x.voided_at is null and x.sold_on between ${range.from}::date and ${range.to}::date
      group by x.product_id, r->>'stockId'`,
  ]);
  return { units, usage };
}

/** GET /food-cost?from&to: the report, the range's purchases and delivery counts, and form lists. */
export async function foodCostReport(
  tx: Tx,
  s: Session,
  raw: { from?: unknown; to?: unknown },
): Promise<FoodCostReport> {
  permit(s, managers);
  await requirePro(tx);
  let range: DateRange;
  try {
    range = parseRange(raw, LIMITS.aggregateDays);
  } catch {
    throw new DomainError("reports_range_invalid", 400);
  }
  const [pos, ext, stock, catalog, lines, purchases, external] =
    await Promise.all([
      posUsage(tx, range),
      externalUsage(tx, range),
      tx<
        Row[]
      >`select id,name,unit,archived_at from stock_items order by lower(name)`,
      tx<Row[]>`select id,data from catalog`,
      tx<Row[]>`
      select l.purchase_id,l.position,l.stock_id,l.quantity::text as quantity,l.subtotal::int8 as subtotal
      from food_cost_purchase_lines l
      join food_cost_purchases p on p.id = l.purchase_id
      where p.purchased_on between ${range.from}::date and ${range.to}::date
      order by l.purchase_id,l.position`,
      tx<Row[]>`
      select p.id,p.purchased_on::text as purchased_on,p.supplier,p.note,p.total::int8 as total,
        p.voided_at,p.void_reason,e.name as created_by
      from food_cost_purchases p join employees e on e.id = p.created_by
      where p.purchased_on between ${range.from}::date and ${range.to}::date
      order by p.purchased_on desc,p.created_at desc`,
      tx<Row[]>`
      select x.id,x.sold_on::text as sold_on,x.source,x.product_id,x.quantity,x.note,x.voided_at,x.void_reason
      from food_cost_external_sales x
      where x.sold_on between ${range.from}::date and ${range.to}::date
      order by x.sold_on desc,x.created_at desc`,
    ]);

  const stockById = new Map(
    stock.map((r) => [
      String(r.id),
      { id: String(r.id), name: String(r.name), unit: String(r.unit) },
    ]),
  );
  const product = new Map(catalog.map((r) => [String(r.id), r.data as Row]));
  const voided = new Set(
    purchases.filter((p) => p.voided_at).map((p) => String(p.id)),
  );

  const units = new Map<
    string,
    { name: Label; pos: number; ext: number; unreciped: number }
  >();
  const entry = (pid: string, name: unknown) => {
    if (!units.has(pid))
      units.set(pid, {
        name: label(name ?? product.get(pid)?.name),
        pos: 0,
        ext: 0,
        unreciped: 0,
      });
    return units.get(pid)!;
  };
  for (const r of pos.units) {
    const e = entry(String(r.product_id), r.name);
    e.pos += Number(r.units);
    e.unreciped += Number(r.unreciped);
  }
  for (const r of ext.units)
    entry(String(r.product_id), product.get(String(r.product_id))?.name).ext +=
      Number(r.units);

  const computed = computeFoodCost({
    stock: [...stockById.values()],
    spend: lines
      .filter((l) => !voided.has(String(l.purchase_id)))
      .map((l) => ({
        stockId: String(l.stock_id),
        quantity: l.quantity,
        subtotal: Number(l.subtotal),
      })),
    usage: [...pos.usage, ...ext.usage].map((u) => ({
      productId: String(u.product_id),
      stockId: String(u.stock_id),
      quantity: String(u.quantity),
    })),
    items: [...units.entries()].map(([pid, u]) => {
      const data = product.get(pid);
      return {
        productId: pid,
        name: u.name,
        posUnits: u.pos,
        externalUnits: u.ext,
        unrecipedUnits: u.unreciped,
        paperCost: intOrNull(data?.cost),
        price: intOrNull(data?.price),
      };
    }),
  });

  const linesOf = new Map<string, FoodCostPurchase["lines"]>();
  for (const l of lines) {
    const st = stockById.get(String(l.stock_id));
    const list = linesOf.get(String(l.purchase_id)) ?? [];
    list.push({
      stockId: String(l.stock_id),
      name: st?.name ?? "",
      unit: st?.unit ?? "",
      quantity: new Decimal(l.quantity).toFixed(),
      subtotal: Number(l.subtotal),
    });
    linesOf.set(String(l.purchase_id), list);
  }

  return {
    range,
    ...computed,
    purchases: purchases.map((p) => ({
      id: String(p.id),
      purchasedOn: p.purchased_on,
      supplier: p.supplier ?? null,
      note: p.note ?? null,
      total: Number(p.total),
      lines: linesOf.get(String(p.id)) ?? [],
      voided: !!p.voided_at,
      voidReason: p.void_reason ?? null,
      createdBy: String(p.created_by),
    })),
    externalSales: external.map((x): FoodCostExternalSale => ({
      id: String(x.id),
      soldOn: x.sold_on,
      source: x.source as FoodCostSource,
      productId: String(x.product_id),
      name: label(product.get(String(x.product_id))?.name),
      quantity: Number(x.quantity),
      note: x.note ?? null,
      voided: !!x.voided_at,
      voidReason: x.void_reason ?? null,
    })),
    stockItems: stock
      .filter((r) => !r.archived_at)
      .map((r) => stockById.get(String(r.id))!),
    products: catalog
      .filter((r) => !(r.data as Row)?.archived)
      .map((r) => ({
        id: String(r.id),
        name: label((r.data as Row)?.name),
        hasRecipe:
          Array.isArray((r.data as Row)?.recipe) &&
          (r.data as Row).recipe.length > 0,
      }))
      .sort((a, b) => a.name.es.localeCompare(b.name.es, "es")),
  };
}
