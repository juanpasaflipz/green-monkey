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
import {
  foodCostReport,
  recordExternalSales,
  recordPurchase,
  voidExternalSale,
  voidPurchase,
} from "../food-cost.js";

export function register({ route }: RouteContext) {
  route("get", "/food-cost", (tx, s, req) =>
    foodCostReport(tx, s, req.query as { from?: unknown; to?: unknown }),
  );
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
