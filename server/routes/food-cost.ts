/**
 * Costo por platillo routes (047, docs/FOOD_COST.md). Authenticated, managers and owners, Pro.
 *
 *   GET  /api/food-cost?from&to                 the report for a business-date range
 *   POST /api/food-cost/purchases               one purchase with its ingredient lines
 *   POST /api/food-cost/purchases/void          void a purchase (reason required)
 *   POST /api/food-cost/external-sales          delivery item counts for a day
 *   POST /api/food-cost/external-sales/void     void one delivery count row
 */
import type { RouteContext } from "../http.js";
import type { AuthRequest } from "../auth.js";
import { snapshotTenant } from "../reports/snapshot.js";
import {
  foodCostReport,
  recordExternalSales,
  recordPurchase,
  voidExternalSale,
  voidPurchase,
} from "../food-cost.js";

export function register({ app, sql, route }: RouteContext) {
  // One read-only REPEATABLE READ snapshot, like the other reports: a purchase committed while
  // the report reads is in all of its figures or in none. Never cached.
  app.get("/api/food-cost", async (req, res, next) => {
    try {
      const s = (req as unknown as AuthRequest).session;
      const out = await snapshotTenant(sql, s.tenantId, (tx) =>
        foodCostReport(tx, s, req.query as { from?: unknown; to?: unknown }),
      );
      res.set("Cache-Control", "no-store");
      res.json(out);
    } catch (e) {
      next(e);
    }
  });
  route("post", "/food-cost/purchases", (tx, s, req) =>
    recordPurchase(tx, s, req.body),
  );
  route("post", "/food-cost/purchases/void", (tx, s, req) =>
    voidPurchase(tx, s, req.body),
  );
  route("post", "/food-cost/external-sales", (tx, s, req) =>
    recordExternalSales(tx, s, req.body),
  );
  route("post", "/food-cost/external-sales/void", (tx, s, req) =>
    voidExternalSale(tx, s, req.body),
  );
}
