// Costo por platillo (047) against PostgreSQL: purchases, delivery item counts, voids, the report
// (cost per use = spend ÷ recipe uses; POS lines with their own recipe plus delivery counts with
// the current recipe), replay and conflict, role and plan checks, two-tenant RLS and the runtime
// role's grants (no DELETE, UPDATE only on the void columns), and no stock movement written.
// Fixture: fresh restaurants with staff, a terminal with an open drawer, fictional stock items
// and products with recipes.
import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { password } from "../server/auth.js";
import { checkRole, connect, tenant, type Tx } from "../server/db.js";
import { createOrder, recordPayment } from "../server/orders.js";
import {
  foodCostReport,
  recordExternalSales,
  recordPurchase,
  voidExternalSale,
  voidPurchase,
} from "../server/food-cost.js";
import { type Session } from "../shared/domain.js";
import { currentBusinessDate } from "../shared/reports.js";
import { isolatedTarget } from "./isolated-target.js";

const target = isolatedTarget(process.env);
const sql = connect(target.runtime),
  admin = postgres(target.migration, { max: 1 });
await checkRole(sql);

const restaurant = {
  name: "Taquería Costos",
  currency: "MXN",
  timezone: "America/Mexico_City",
  cutoff: 240,
};
const roles = ["owner", "manager", "cashier"] as const;
type Role = (typeof roles)[number];
type Fixture = {
  tenantId: string;
  s: Record<Role, Session>;
  stock: { carne: string; queso: string; tortilla: string; aceite: string };
  products: { california: string; bean: string; plain: string };
};

let checks = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  checks++;
  console.log("PASS", name);
}
async function rejects(promise: Promise<unknown>, code: string | RegExp) {
  await assert.rejects(promise, (e: any) => {
    const got = String(e.code ?? e.message);
    if (code instanceof RegExp) assert.match(`${got} ${e.message ?? ""}`, code);
    else assert.equal(got, code, `expected ${code}, got ${got} (${e.message})`);
    return true;
  });
}
const asAdmin = <T>(tenantId: string, fn: (tx: any) => Promise<T>) =>
  admin.begin(async (tx) => {
    await tx`select set_config('app.tenant_id',${tenantId},true)`;
    return fn(tx);
  }) as Promise<T>;
const run = <T>(s: Session, fn: (tx: Tx) => Promise<T>) =>
  tenant(sql, s.tenantId, fn);

async function makeTenant(
  label: string,
  plan: "pro" | "free" = "pro",
): Promise<Fixture> {
  const organizationId = randomUUID(),
    tenantId = randomUUID(),
    terminal = randomUUID();
  const ids = Object.fromEntries(roles.map((r) => [r, randomUUID()])) as Record<
    Role,
    string
  >;
  const stock = {
    carne: randomUUID(),
    queso: randomUUID(),
    tortilla: randomUUID(),
    aceite: randomUUID(),
  };
  const products = {
    california: randomUUID(),
    bean: randomUUID(),
    plain: randomUUID(),
  };
  await admin`insert into organizations(id,name) values(${organizationId},${"Costos " + label})`;
  await admin`insert into restaurants(id,organization_id,name,currency,timezone,cutoff,free_location)
    values(${tenantId},${organizationId},${restaurant.name},'MXN','America/Mexico_City',240,true)`;
  if (plan === "pro")
    await admin`insert into restaurant_entitlements(tenant_id,status,access_until,source)
      values(${tenantId},'active',now()+interval '1 day','fixture')`;
  await asAdmin(tenantId, async (tx) => {
    for (const r of roles)
      await tx`insert into employees(tenant_id,id,name,login,secret_hash,role)
        values(${tenantId},${ids[r]},${"Costos " + r},${r + "-" + ids[r].slice(0, 8)},${password("4321")},${r})`;
    await tx`insert into devices(tenant_id,id,name,token_hash,kind,free_slot) values(${tenantId},${terminal},'Caja costos',${"fx-" + terminal},'terminal',1)`;
    for (const [name, unit] of [
      ["carne", "kg"],
      ["queso", "kg"],
      ["tortilla", "pz"],
      ["aceite", "l"],
    ] as const)
      await tx`insert into stock_items(tenant_id,id,name,unit,kind) values(${tenantId},${stock[name]},${"Prueba " + name},${unit},'raw')`;
    const product = (
      id: string,
      es: string,
      price: number,
      cost: number | null,
      recipe: unknown[],
    ) =>
      tx`insert into catalog(tenant_id,id,data) values(${tenantId},${id},${tx.json(
        {
          id,
          name: { es, en: es + " (en)" },
          category: { es: "Pruebas", en: "Tests" },
          price,
          available: true,
          station: "kitchen",
          groups: [],
          cost,
          version: 1,
          recipe,
        },
      )})`;
    await product(products.california, "Burrito Prueba", 15000, 6000, [
      { stockId: stock.carne, quantity: "0.2" },
      { stockId: stock.queso, quantity: "0.12" },
      { stockId: stock.tortilla, quantity: "1" },
    ]);
    await product(products.bean, "Frijol Prueba", 8000, null, [
      { stockId: stock.queso, quantity: "0.12" },
      { stockId: stock.tortilla, quantity: "1" },
    ]);
    await product(products.plain, "Agua Prueba", 3000, null, []);
    await tx`insert into cash_sessions(tenant_id,id,device_id,employee_id,opening) values(${tenantId},${randomUUID()},${terminal},${ids.owner},0)`;
  });
  const s = Object.fromEntries(
    roles.map((r) => [
      r,
      {
        id: randomUUID(),
        tenantId,
        employeeId: ids[r],
        name: "Costos " + r,
        role: r,
        deviceId: terminal,
        expiresAt: "",
        offlineUntil: "",
        csrf: "",
        restaurant,
      } satisfies Session,
    ]),
  ) as Record<Role, Session>;
  return { tenantId, s, stock, products };
}

async function sell(
  h: Fixture,
  lines: { productId: string; quantity: number }[],
) {
  const order = await run(h.s.cashier, (tx) =>
    createOrder(tx, h.s.cashier, {
      operationId: randomUUID(),
      lines: lines.map((l) => ({
        id: randomUUID(),
        ...l,
        options: [],
        note: "",
      })),
      mode: "takeaway",
      tableId: null,
      name: "Mostrador",
      note: "",
      channel: "pos",
    }),
  );
  await run(h.s.cashier, (tx) =>
    recordPayment(tx, h.s.cashier, order.id, {
      operationId: randomUUID(),
      amount: order.total,
      tip: 0,
      received: order.total,
      method: "cash",
      externalConfirmed: false,
      reference: "",
    }),
  );
}

try {
  const a = await makeTenant("A");
  const b = await makeTenant("B");
  const free = await makeTenant("Free", "free");
  const today = currentBusinessDate(restaurant);
  const range = { from: today, to: today };
  const report = (h: Fixture, s: Session = h.s.manager) =>
    run(s, (tx) => foodCostReport(tx, s, range));

  await test("empty range: no rows, form lists present", async () => {
    const r = await report(a);
    assert.equal(r.items.length, 0);
    assert.equal(r.ingredients.length, 0);
    assert.equal(r.spendTotal, 0);
    assert.equal(r.stockItems.length, 4);
    assert.deepEqual(
      r.products.map((p) => [p.name.es, p.hasRecipe]),
      [
        ["Agua Prueba", false],
        ["Burrito Prueba", true],
        ["Frijol Prueba", true],
      ],
    );
  });

  // POS: 2 burritos, 3 frijol, 1 agua. Delivery: 4 burritos.
  await sell(a, [
    { productId: a.products.california, quantity: 2 },
    { productId: a.products.bean, quantity: 3 },
    { productId: a.products.plain, quantity: 1 },
  ]);
  const purchase = (
    h: Fixture,
    lines: { stockId: string; quantity: string; subtotal: number }[],
    s = h.s.manager,
    operationId = randomUUID(),
  ) =>
    run(s, (tx) =>
      recordPurchase(tx, s, {
        operationId,
        purchasedOn: today,
        supplier: "Proveedor Ficticio",
        note: null,
        lines,
      }),
    );

  let wrongPurchase = "";
  await test("purchases and delivery counts are recorded and replay safely", async () => {
    const op = randomUUID();
    const lines = [
      { stockId: a.stock.carne, quantity: "1.5", subtotal: 30000 },
      { stockId: a.stock.queso, quantity: "1", subtotal: 20000 },
      { stockId: a.stock.tortilla, quantity: "10", subtotal: 4400 },
    ];
    const first = await purchase(a, lines, a.s.manager, op);
    const again = await purchase(a, lines, a.s.manager, op);
    assert.deepEqual(first, again);
    await rejects(
      purchase(a, lines.slice(0, 1), a.s.manager, op),
      "operation_conflict",
    );
    await purchase(a, [
      { stockId: a.stock.aceite, quantity: "1", subtotal: 5000 },
    ]);
    wrongPurchase = (
      await purchase(a, [
        { stockId: a.stock.carne, quantity: "9", subtotal: 99900 },
      ])
    ).id;
    await run(a.s.owner, (tx) =>
      recordExternalSales(tx, a.s.owner, {
        operationId: randomUUID(),
        soldOn: today,
        source: "uber_eats",
        note: "Corte semanal",
        lines: [{ productId: a.products.california, quantity: 4 }],
      }),
    );
  });

  await test("void a purchase and a delivery count; a second void is refused", async () => {
    await run(a.s.manager, (tx) =>
      voidPurchase(tx, a.s.manager, {
        operationId: randomUUID(),
        id: wrongPurchase,
        reason: "Capturado dos veces",
      }),
    );
    await rejects(
      run(a.s.manager, (tx) =>
        voidPurchase(tx, a.s.manager, {
          operationId: randomUUID(),
          id: wrongPurchase,
          reason: "Otra vez",
        }),
      ),
      "food_cost_already_voided",
    );
    const wrong = await run(a.s.manager, (tx) =>
      recordExternalSales(tx, a.s.manager, {
        operationId: randomUUID(),
        soldOn: today,
        source: "rappi",
        note: null,
        lines: [{ productId: a.products.bean, quantity: 50 }],
      }),
    );
    await run(a.s.manager, (tx) =>
      voidExternalSale(tx, a.s.manager, {
        operationId: randomUUID(),
        id: wrong.ids[0],
        reason: "Error de captura",
      }),
    );
  });

  await test("report: cost per use = spend ÷ recipe uses; cost per item adds them up", async () => {
    const r = await report(a);
    const ing = Object.fromEntries(r.ingredients.map((i) => [i.name, i]));
    // carne: 6 burritos × 0.2 = 1.2 kg used; $300.00 ÷ 1.2 = 25000 centavos per kg.
    assert.equal(ing["Prueba carne"].used, "1.2");
    assert.equal(ing["Prueba carne"].costPerUse, "25000.0000");
    assert.equal(ing["Prueba carne"].bought, "1.5");
    assert.equal(ing["Prueba carne"].differenceBps, 2500);
    // queso: (6 + 3) × 0.12 = 1.08 kg; tortilla: 9 pieces.
    assert.equal(ing["Prueba queso"].used, "1.08");
    assert.equal(ing["Prueba tortilla"].used, "9");
    assert.equal(ing["Prueba tortilla"].costPerUse, "488.8889");
    assert.equal(ing["Prueba aceite"].status, "not_used");
    assert.equal(r.spendTotal, 59400);
    assert.equal(r.spendUnassigned, 5000);
    const item = Object.fromEntries(r.items.map((i) => [i.name.es, i]));
    const burrito = item["Burrito Prueba"];
    assert.equal(burrito.posUnits, 2);
    assert.equal(burrito.externalUnits, 4);
    // 0.2 × 25000 + 0.12 × 18518.52 + 488.89 = 7711.11
    assert.equal(burrito.realCost, 7711);
    assert.equal(burrito.paperCost, 6000);
    assert.equal(burrito.price, 15000);
    assert.equal(burrito.marginBps, 4859);
    assert.equal(item["Frijol Prueba"].realCost, 2711);
    assert.equal(
      item["Frijol Prueba"].externalUnits,
      0,
      "voided delivery row left out",
    );
    assert.equal(item["Agua Prueba"].noRecipe, true);
    assert.equal(item["Agua Prueba"].realCost, null);
    // Everything assigned is recovered (to rounding).
    const recovered = r.items.reduce(
      (s, i) => s + (i.realCost ?? 0) * (i.posUnits + i.externalUnits),
      0,
    );
    assert.ok(
      Math.abs(recovered - (r.spendTotal - r.spendUnassigned)) <= 3,
      String(recovered),
    );
    assert.equal(r.purchases.length, 3);
    assert.equal(r.purchases.filter((p) => p.voided).length, 1);
    assert.equal(r.externalSales.length, 2);
  });

  await test("an ingredient used without purchases marks the item incomplete", async () => {
    await sell(b, [{ productId: b.products.california, quantity: 1 }]);
    await purchase(b, [
      { stockId: b.stock.carne, quantity: "1", subtotal: 20000 },
    ]);
    const r = await report(b);
    const burrito = r.items[0];
    assert.equal(burrito.realCost, (20000 * 0.2) / 0.2);
    assert.deepEqual(burrito.missing, [b.stock.queso, b.stock.tortilla].sort());
    assert.equal(
      r.ingredients.find((i) => i.stockId === b.stock.queso)?.status,
      "no_purchases",
    );
  });

  await test("roles, plan and input checks", async () => {
    await rejects(report(a, a.s.cashier), "forbidden");
    await rejects(
      purchase(
        a,
        [{ stockId: a.stock.carne, quantity: "1", subtotal: 1 }],
        a.s.cashier,
      ),
      "forbidden",
    );
    await rejects(report(free), "pro_required");
    await rejects(
      purchase(free, [
        { stockId: free.stock.carne, quantity: "1", subtotal: 1 },
      ]),
      /pro_required|free_selection_required/,
    );
    // Another tenant's stock item is invisible, so unknown.
    await rejects(
      purchase(a, [{ stockId: b.stock.carne, quantity: "1", subtotal: 1 }]),
      "food_cost_unknown_stock",
    );
    await rejects(
      run(a.s.manager, (tx) =>
        recordExternalSales(tx, a.s.manager, {
          operationId: randomUUID(),
          soldOn: today,
          source: "uber_eats",
          note: null,
          lines: [
            { productId: a.products.bean, quantity: 1 },
            { productId: a.products.bean, quantity: 2 },
          ],
        }),
      ),
      "food_cost_duplicate_product",
    );
    await rejects(
      run(a.s.manager, (tx) =>
        foodCostReport(tx, a.s.manager, { from: today, to: "2020-01-01" }),
      ),
      "reports_range_invalid",
    );
  });

  await test("RLS and grants: other tenants see nothing; no DELETE, no UPDATE outside the void columns", async () => {
    const r = await report(b);
    assert.equal(r.purchases.length, 1);
    assert.equal(r.externalSales.length, 0);
    await rejects(
      run(a.s.manager, (tx) => tx`delete from food_cost_purchases`),
      /permission denied/,
    );
    await rejects(
      run(a.s.manager, (tx) => tx`delete from food_cost_purchase_lines`),
      /permission denied/,
    );
    await rejects(
      run(a.s.manager, (tx) => tx`update food_cost_purchases set total=0`),
      /permission denied/,
    );
    await rejects(
      run(
        a.s.manager,
        (tx) => tx`update food_cost_purchase_lines set subtotal=0`,
      ),
      /permission denied/,
    );
    await rejects(
      run(
        a.s.manager,
        (tx) => tx`update food_cost_external_sales set quantity=1`,
      ),
      /permission denied/,
    );
    const [{ n }] = await run(
      a.s.manager,
      (tx) =>
        tx`select count(*)::int as n from food_cost_purchases where tenant_id=${b.tenantId}`,
    );
    assert.equal(n, 0);
  });

  await test("guards: voids are one-way, lines only in the purchase's own transaction, units locked by purchases", async () => {
    // wrongPurchase was voided above: neither undo nor rewrite of the reason gets through.
    await rejects(
      run(
        a.s.manager,
        (tx) =>
          tx`update food_cost_purchases set voided_at=null, voided_by=null, void_reason=null where id=${wrongPurchase}`,
      ),
      /food_cost_void_final/,
    );
    await rejects(
      run(
        a.s.manager,
        (tx) =>
          tx`update food_cost_purchases set void_reason='Otro motivo' where id=${wrongPurchase}`,
      ),
      /food_cost_void_final/,
    );
    const { id } = await purchase(a, [
      { stockId: a.stock.carne, quantity: "1", subtotal: 100 },
    ]);
    await rejects(
      run(
        a.s.manager,
        (
          tx,
        ) => tx`insert into food_cost_purchase_lines(tenant_id,purchase_id,position,stock_id,quantity,subtotal)
        values(${a.tenantId},${id},5,${a.stock.carne},1,1)`,
      ),
      /food_cost_purchase_closed/,
    );
    // A purchase inserted with an old created_at is stamped with its own transaction's.
    const late = randomUUID();
    await run(a.s.manager, async (tx) => {
      await tx`insert into food_cost_purchases(tenant_id,id,purchased_on,total,created_by,created_at)
        values(${a.tenantId},${late},${today},0,${a.s.manager.employeeId},'2020-01-01')`;
      const [{ ok }] =
        await tx`select created_at = now() as ok from food_cost_purchases where id=${late}`;
      assert.equal(ok, true);
    });
    await rejects(
      run(
        a.s.manager,
        (tx) => tx`update stock_items set unit='g' where id=${a.stock.carne}`,
      ),
      /unit_locked|permission denied/,
    );
    await rejects(
      asAdmin(
        a.tenantId,
        (tx: any) =>
          tx`update stock_items set unit='g' where id=${a.stock.queso}`,
      ),
      /unit_locked/,
    );
  });

  await test("dates: impossible or out-of-range dates are refused", async () => {
    const at = (purchasedOn: string) =>
      run(a.s.manager, (tx) =>
        recordPurchase(tx, a.s.manager, {
          operationId: randomUUID(),
          purchasedOn,
          supplier: null,
          note: null,
          lines: [{ stockId: a.stock.carne, quantity: "1", subtotal: 1 }],
        }),
      );
    await rejects(
      at("3026-12-01"),
      /food_cost_date_invalid|invalid_date|Invalid|too_big/,
    );
    await rejects(at("2019-12-31"), "food_cost_date_invalid");
    await rejects(at("2026-02-30"), /invalid_date|Invalid/);
  });

  await test("units sold before the recipe existed are not costed and flag the item", async () => {
    const c = await makeTenant("C");
    await sell(c, [{ productId: c.products.plain, quantity: 2 }]);
    await asAdmin(
      c.tenantId,
      (tx: any) =>
        tx`update catalog set data = jsonb_set(data, '{recipe}', ${tx.json([{ stockId: c.stock.tortilla, quantity: "1" }])})
        where id=${c.products.plain}`,
    );
    await sell(c, [{ productId: c.products.plain, quantity: 3 }]);
    await purchase(c, [
      { stockId: c.stock.tortilla, quantity: "10", subtotal: 3000 },
    ]);
    const item = (await report(c)).items.find(
      (i) => i.productId === c.products.plain,
    )!;
    assert.equal(item.posUnits, 5);
    assert.equal(item.unrecipedUnits, 2);
    assert.equal(item.noRecipe, false);
    assert.equal(
      item.realCost,
      1000,
      "3000 over the 3 units that carried the recipe",
    );
  });

  await test("no stock movement is written by purchases", async () => {
    const [{ n }] = await asAdmin(
      a.tenantId,
      (tx: any) =>
        tx`select count(*)::int as n from stock_movements where tenant_id=${a.tenantId} and cause <> 'sale'`,
    );
    assert.equal(n, 0);
  });

  console.log(`${checks} food-cost checks passed`);
} finally {
  await sql.end();
  await admin.end();
}
