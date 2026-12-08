-- 047_food_cost.sql — Costo por platillo (docs/FOOD_COST.md): the real cost of each menu item for
-- a date range, worked backwards from what was spent on each ingredient and how many items that
-- used it were sold (cost per use = ingredient spend / recipe uses). This is the "hybrid" first
-- step of the monthly cost module (knowledge: monthly balance design, phases B1-B2): purchases are
-- typed in, delivery-platform item counts are typed in, and the report reads POS sales and the
-- recipes Green Monkey already has. Stock counts, receipt photos and the Uber Eats item fetch come
-- later and only add rows or tables; nothing here has to change for them.
--
-- Three new tables, all their own. No order, tender, cash, fiscal, CFDI, discount, refund, stock,
-- receipt or loyalty row is ever written for them, and no existing report reads them. A purchase
-- line does NOT move stock in this step (no stock_movements, no receipts row); phase B1 adds that
-- as an option per line.
--
-- Rows are INSERT-only; a mistake is voided (voided_at/voided_by/void_reason, the only UPDATE) and
-- re-entered, so the history of what was typed stays as evidence. Nothing grants DELETE. Triggers
-- (section 5) make a void one-way, keep a purchase's lines to the transaction that created it, and
-- lock a stock item's unit once a purchase line uses it (as recipes and movements already do).
--
-- Expand-only: the previous revision never reads the new tables. No DML (no backfill), no role and
-- no grant: grants live in scripts/grants.sql ("-- 047 food-cost"). No SECURITY DEFINER: the trigger
-- functions run as the caller, under its RLS. Money is integer centavos.
SET LOCAL lock_timeout = '5s';

-- 1. Ingredient purchases (one supplier ticket or market purchase) --------------------------
CREATE TABLE food_cost_purchases (
  tenant_id uuid NOT NULL REFERENCES restaurants(id),
  id uuid NOT NULL,
  purchased_on date NOT NULL,
  supplier text CHECK (char_length(supplier) <= 120),   -- free text until B1 links suppliers
  note text CHECK (char_length(note) <= 300),
  total bigint NOT NULL CHECK (total >= 0),             -- sum of its lines, centavos
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text CHECK (char_length(void_reason) BETWEEN 3 AND 300),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES employees(tenant_id, id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX food_cost_purchases_date ON food_cost_purchases (tenant_id, purchased_on);

-- 2. Purchase lines: one ingredient (stock item) each, in the stock item's unit --------------
CREATE TABLE food_cost_purchase_lines (
  tenant_id uuid NOT NULL REFERENCES restaurants(id),
  purchase_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 0 AND 99),
  stock_id uuid NOT NULL,
  quantity numeric(18,6) NOT NULL CHECK (quantity > 0), -- in stock_items.unit
  subtotal bigint NOT NULL CHECK (subtotal >= 0),       -- centavos, IVA as paid
  PRIMARY KEY (tenant_id, purchase_id, position),
  FOREIGN KEY (tenant_id, purchase_id) REFERENCES food_cost_purchases(tenant_id, id),
  FOREIGN KEY (tenant_id, stock_id) REFERENCES stock_items(tenant_id, id)
);
CREATE INDEX food_cost_purchase_lines_stock ON food_cost_purchase_lines (tenant_id, stock_id);

-- 3. Menu items sold outside the POS (delivery platforms), typed per day or per period -------
CREATE TABLE food_cost_external_sales (
  tenant_id uuid NOT NULL REFERENCES restaurants(id),
  id uuid NOT NULL,
  sold_on date NOT NULL,
  source text NOT NULL CHECK (source IN ('uber_eats', 'rappi', 'didi_food', 'other')),
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  note text CHECK (char_length(note) <= 300),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text CHECK (char_length(void_reason) BETWEEN 3 AND 300),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES catalog(tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES employees(tenant_id, id),
  FOREIGN KEY (tenant_id, voided_by) REFERENCES employees(tenant_id, id),
  CHECK ((voided_at IS NULL) = (voided_by IS NULL) AND (voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX food_cost_external_sales_date ON food_cost_external_sales (tenant_id, sold_on);

-- 4. Row-level security ---------------------------------------------------------------------
ALTER TABLE food_cost_purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_cost_purchases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON food_cost_purchases
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE food_cost_purchase_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_cost_purchase_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON food_cost_purchase_lines
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE food_cost_external_sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_cost_external_sales FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON food_cost_external_sales
  USING (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.tenant_id', true), '')::uuid);

-- 5. Guards ---------------------------------------------------------------------------------
-- A purchase's created_at is always its transaction's start (now()), whatever the INSERT says, so
-- a line can be added only in the transaction that created its purchase: the receipt total and
-- its lines can never drift apart later.
CREATE FUNCTION food_cost_purchase_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.created_at := now();
  NEW.voided_at := NULL;
  NEW.voided_by := NULL;
  NEW.void_reason := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION food_cost_purchase_stamp() FROM PUBLIC;
CREATE TRIGGER food_cost_purchase_stamp BEFORE INSERT ON food_cost_purchases
  FOR EACH ROW EXECUTE FUNCTION food_cost_purchase_stamp();

CREATE FUNCTION food_cost_line_same_transaction() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.food_cost_purchases p
                  WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.purchase_id AND p.created_at = now()) THEN
    RAISE EXCEPTION 'food_cost_purchase_closed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION food_cost_line_same_transaction() FROM PUBLIC;
CREATE TRIGGER food_cost_line_same_transaction BEFORE INSERT ON food_cost_purchase_lines
  FOR EACH ROW EXECUTE FUNCTION food_cost_line_same_transaction();

-- A void is one-way: the only UPDATE sets the three void columns once, from empty to filled.
CREATE FUNCTION food_cost_void_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL OR NEW.voided_at IS NULL THEN
    RAISE EXCEPTION 'food_cost_void_final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION food_cost_void_once() FROM PUBLIC;
CREATE TRIGGER food_cost_void_once BEFORE UPDATE ON food_cost_purchases
  FOR EACH ROW EXECUTE FUNCTION food_cost_void_once();
CREATE TRIGGER food_cost_void_once BEFORE UPDATE ON food_cost_external_sales
  FOR EACH ROW EXECUTE FUNCTION food_cost_void_once();

CREATE FUNCTION food_cost_external_stamp() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.created_at := now();
  NEW.voided_at := NULL;
  NEW.voided_by := NULL;
  NEW.void_reason := NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION food_cost_external_stamp() FROM PUBLIC;
CREATE TRIGGER food_cost_external_stamp BEFORE INSERT ON food_cost_external_sales
  FOR EACH ROW EXECUTE FUNCTION food_cost_external_stamp();

-- A stock item's unit is what its purchase quantities mean: once a line uses it, the unit stays.
CREATE FUNCTION food_cost_unit_locked() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.unit IS DISTINCT FROM OLD.unit AND EXISTS (
       SELECT 1 FROM public.food_cost_purchase_lines l
        WHERE l.tenant_id = OLD.tenant_id AND l.stock_id = OLD.id) THEN
    RAISE EXCEPTION 'unit_locked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION food_cost_unit_locked() FROM PUBLIC;
CREATE TRIGGER food_cost_unit_locked BEFORE UPDATE OF unit ON stock_items
  FOR EACH ROW EXECUTE FUNCTION food_cost_unit_locked();
