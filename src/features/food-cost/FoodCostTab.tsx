import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { Locale, Session } from "../../../shared/domain";
import type { DateRange } from "../../../shared/reports";
import type { CsvColumn } from "../../../shared/csv";
import {
  FOOD_COST_SOURCES,
  type FoodCostIngredient,
  type FoodCostItem,
  type FoodCostReport,
  type FoodCostSource,
} from "../../../shared/food-cost";
import { api } from "../../api";
import { errorNotice, strings, type Key } from "../../i18n";
import { Badge, Button, Field } from "../../components/ui";
import { DataTable, type SortState } from "../reports/DataTable";
import { exportCsv } from "../reports/csv";
import { dateLabel, fill, money, pct } from "../reports/format";
import { ReportStatus, ReportToolbar } from "../reports/parts";
import { REPORT_TIMEOUT_MS } from "../reports/api";
import { useReport } from "../reports/useReport";

const fetchFoodCost = (range: DateRange) =>
  api<FoodCostReport>(
    `/food-cost?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`,
    undefined,
    { timeoutMs: REPORT_TIMEOUT_MS },
  );
const post = <T,>(path: string, body: unknown) =>
  api<T>(path, body, { timeoutMs: REPORT_TIMEOUT_MS, idempotent: true });

const SOURCE_KEYS: Record<FoodCostSource, Key> = {
  uber_eats: "foodCostSourceUberEats",
  rappi: "foodCostSourceRappi",
  didi_food: "foodCostSourceDidiFood",
  other: "foodCostSourceOther",
};

/**
 * A typed decimal as "123.45": accepts a decimal comma ("25,50", "0,12") and thousands commas
 * ("1,234.50", "1,234"); null for anything else.
 */
export function normalizeDecimal(text: string): string | null {
  const t = text.trim().replace(/\s/g, "");
  if (/^\d+$/.test(t) || /^\d+\.\d+$/.test(t)) return t;
  if (/^\d+,\d{1,2}$/.test(t)) return t.replace(",", ".");
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return t.replace(/,/g, "");
  if (/^\d+,\d+$/.test(t)) return t.replace(",", ".");
  return null;
}

/** "123.45" or "123,45" pesos → 12345 centavos; null when not a non-negative amount. */
export function toCentavos(text: string): number | null {
  const t = normalizeDecimal(text);
  if (t === null || !/^\d{1,9}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}
/** A typed quantity as the server's quantity text ("0,12" → "0.12"); null when invalid. */
export function toQuantity(text: string): string | null {
  const t = normalizeDecimal(text);
  return t !== null && /^\d{1,9}(\.\d{1,6})?$/.test(t) && Number(t) > 0
    ? t
    : null;
}

/**
 * Finanzas › Costo por platillo (047, docs/FOOD_COST.md): cost per use of each ingredient
 * (spend ÷ recipe uses) and the real cost of each item sold in the range, plus the purchases and
 * platform sales of the range with their entry forms. Managers and owners, Pro.
 */
export function FoodCostTab({
  session,
  locale,
  range,
  online,
}: {
  session: Session;
  locale: Locale;
  range: DateRange;
  online: boolean;
}) {
  const t = strings[locale];
  const m = money(session.restaurant.currency, locale);
  const report = useReport<FoodCostReport>(
    () => fetchFoodCost(range),
    [range.from, range.to],
    { online, locale },
  );
  const [itemSort, setItemSort] = useState<SortState>({
    key: "units",
    dir: "desc",
  });
  const [ingSort, setIngSort] = useState<SortState>({
    key: "spend",
    dir: "desc",
  });
  const data = report.data;
  const qty = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const stockName = new Map(
    data?.ingredients.map((i) => [i.stockId, i.name]) ?? [],
  );
  const perUnit = (value: string | null, unit: string) =>
    value === null
      ? "—"
      : fill(t.foodCostPerUnit, { amount: m(Math.round(Number(value))), unit });
  const itemStatus = (r: FoodCostItem) =>
    r.noRecipe ? (
      <Badge tone="warning">{t.foodCostStatusNoRecipe}</Badge>
    ) : r.unrecipedUnits > 0 ? (
      <Badge tone="warning">
        {fill(t.foodCostStatusUnreciped, { count: r.unrecipedUnits })}
      </Badge>
    ) : r.missing.length ? (
      <Badge tone="warning">
        {fill(t.foodCostStatusMissing, {
          names: r.missing.map((id) => stockName.get(id) ?? "?").join(", "),
        })}
      </Badge>
    ) : (
      <Badge tone="success">{t.foodCostStatusOk}</Badge>
    );
  const ingStatus = (r: FoodCostIngredient) =>
    r.status === "ok" ? (
      <Badge tone="success">{t.foodCostStatusOk}</Badge>
    ) : (
      <Badge tone="warning">
        {r.status === "no_purchases"
          ? t.foodCostStatusNoPurchases
          : t.foodCostStatusNotUsed}
      </Badge>
    );
  const itemCsv: CsvColumn<FoodCostItem>[] = [
    { header: t.foodCostColItem, type: "t", value: (r) => r.name[locale] },
    { header: t.foodCostColPos, type: "i", value: (r) => r.posUnits },
    { header: t.foodCostColExternal, type: "i", value: (r) => r.externalUnits },
    { header: t.foodCostColPaper, type: "m", value: (r) => r.paperCost },
    { header: t.foodCostColReal, type: "m", value: (r) => r.realCost },
    { header: t.foodCostColPrice, type: "m", value: (r) => r.price },
    { header: t.foodCostColMargin, type: "p", value: (r) => r.marginBps },
  ];

  return (
    <div className="report-tab food-cost" aria-busy={report.loading}>
      <p className="muted">{t.foodCostNote}</p>
      <ReportToolbar
        locale={locale}
        online={online}
        busy={report.loading}
        onRefresh={report.reload}
        onCsv={
          data
            ? () =>
                exportCsv("foodCostCsvItemsName", range, itemCsv, data.items, {
                  locale,
                  currency: session.restaurant.currency,
                  timezone: session.restaurant.timezone,
                })
            : undefined
        }
      />
      <ReportStatus state={report} online={online} locale={locale} />
      {data && (
        <>
          <dl className="food-cost-totals">
            <div>
              <dt>{t.foodCostSpendTotal}</dt>
              <dd>{m(data.spendTotal)}</dd>
            </div>
            <div>
              <dt>{t.foodCostSpendUnassigned}</dt>
              <dd>{m(data.spendUnassigned)}</dd>
            </div>
          </dl>
          <h3>{t.foodCostItems}</h3>
          <DataTable<FoodCostItem>
            caption={t.foodCostItems}
            locale={locale}
            rows={data.items}
            rowKey={(r) => r.productId}
            sort={itemSort}
            onSort={setItemSort}
            empty={t.foodCostEmpty}
            columns={[
              {
                key: "name",
                header: t.foodCostColItem,
                render: (r) => r.name[locale],
                sortValue: (r) => r.name[locale],
              },
              {
                key: "units",
                header: t.foodCostColPos,
                numeric: true,
                render: (r) => r.posUnits,
                sortValue: (r) => r.posUnits + r.externalUnits,
              },
              {
                key: "external",
                header: t.foodCostColExternal,
                numeric: true,
                render: (r) => r.externalUnits,
                sortValue: (r) => r.externalUnits,
              },
              {
                key: "paper",
                header: t.foodCostColPaper,
                numeric: true,
                render: (r) => (r.paperCost === null ? "—" : m(r.paperCost)),
                sortValue: (r) => r.paperCost ?? -1,
              },
              {
                key: "real",
                header: t.foodCostColReal,
                numeric: true,
                render: (r) => (r.realCost === null ? "—" : m(r.realCost)),
                sortValue: (r) => r.realCost ?? -1,
              },
              {
                key: "price",
                header: t.foodCostColPrice,
                numeric: true,
                render: (r) => (r.price === null ? "—" : m(r.price)),
                sortValue: (r) => r.price ?? -1,
              },
              {
                key: "margin",
                header: t.foodCostColMargin,
                numeric: true,
                render: (r) =>
                  r.marginBps === null ? "—" : pct(r.marginBps, locale),
                sortValue: (r) => r.marginBps ?? -100_000,
              },
              {
                key: "status",
                header: t.foodCostColStatus,
                wrap: true,
                render: itemStatus,
              },
            ]}
          />
          <h3>{t.foodCostIngredients}</h3>
          <DataTable<FoodCostIngredient>
            caption={t.foodCostIngredients}
            locale={locale}
            rows={data.ingredients}
            rowKey={(r) => r.stockId}
            sort={ingSort}
            onSort={setIngSort}
            empty={t.foodCostNoPurchases}
            columns={[
              {
                key: "name",
                header: t.foodCostColIngredient,
                render: (r) => r.name,
                sortValue: (r) => r.name,
              },
              {
                key: "bought",
                header: t.foodCostColBought,
                numeric: true,
                render: (r) => `${r.bought} ${r.unit}`,
                sortValue: (r) => Number(r.bought),
              },
              {
                key: "spend",
                header: t.foodCostColSpend,
                numeric: true,
                render: (r) => m(r.spend),
                sortValue: (r) => r.spend,
              },
              {
                key: "used",
                header: t.foodCostColUsed,
                numeric: true,
                render: (r) => `${qty.format(Number(r.used))} ${r.unit}`,
                sortValue: (r) => Number(r.used),
              },
              {
                key: "perUse",
                header: t.foodCostColPerUse,
                numeric: true,
                render: (r) => perUnit(r.costPerUse, r.unit),
                sortValue: (r) => Number(r.costPerUse ?? -1),
              },
              {
                key: "price",
                header: t.foodCostColPurchasePrice,
                numeric: true,
                render: (r) => perUnit(r.purchasePrice, r.unit),
                sortValue: (r) => Number(r.purchasePrice ?? -1),
              },
              {
                key: "diff",
                header: t.foodCostColDifference,
                numeric: true,
                render: (r) =>
                  r.differenceBps === null ? "—" : pct(r.differenceBps, locale),
                sortValue: (r) => r.differenceBps ?? -100_000,
              },
              { key: "status", header: t.foodCostColStatus, render: ingStatus },
            ]}
          />
          <PurchasesSection
            data={data}
            locale={locale}
            online={online}
            range={range}
            onSaved={report.reload}
            currency={session.restaurant.currency}
          />
          <ExternalSection
            data={data}
            locale={locale}
            online={online}
            range={range}
            onSaved={report.reload}
          />
        </>
      )}
    </div>
  );
}

function VoidButton({
  locale,
  online,
  path,
  id,
  onSaved,
}: {
  locale: Locale;
  online: boolean;
  path: string;
  id: string;
  onSaved: () => void;
}) {
  const t = strings[locale];
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationId] = useState(() => crypto.randomUUID());
  if (!open)
    return (
      <Button variant="ghost" disabled={!online} onClick={() => setOpen(true)}>
        {t.foodCostVoid}
      </Button>
    );
  return (
    <span className="row wrap">
      <input
        aria-label={t.foodCostVoidReason}
        placeholder={t.foodCostVoidReason}
        value={reason}
        maxLength={300}
        onChange={(e) => setReason(e.target.value)}
      />
      <Button
        variant="danger"
        disabled={!online || busy || reason.trim().length < 3}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await post(path, { operationId, id, reason: reason.trim() });
            setOpen(false);
            onSaved();
          } catch (e) {
            setError(errorNotice(e, locale));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t.foodCostConfirmVoid}
      </Button>
      <Button variant="ghost" onClick={() => setOpen(false)}>
        {t.foodCostCancel}
      </Button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

type PurchaseLine = { stockId: string; quantity: string; amount: string };
const blankLine = (): PurchaseLine => ({
  stockId: "",
  quantity: "",
  amount: "",
});

function PurchasesSection({
  data,
  locale,
  online,
  range,
  onSaved,
  currency,
}: {
  data: FoodCostReport;
  locale: Locale;
  online: boolean;
  range: DateRange;
  onSaved: () => void;
  currency: string;
}) {
  const t = strings[locale];
  const m = money(currency, locale);
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(range.to);
  const [supplier, setSupplier] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<PurchaseLine[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const unitOf = new Map(data.stockItems.map((s) => [s.id, s.unit]));
  const set = (i: number, patch: Partial<PurchaseLine>) =>
    setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const reset = () => {
    setOpen(false);
    setSupplier("");
    setNote("");
    setLines([blankLine()]);
    setError(null);
    setOperationId(crypto.randomUUID());
  };
  const save = async () => {
    const parsed = lines.map((l) => ({
      stockId: l.stockId,
      quantity: toQuantity(l.quantity),
      subtotal: toCentavos(l.amount),
    }));
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      parsed.some(
        (l) => !l.stockId || l.quantity === null || l.subtotal === null,
      )
    )
      return setError(t.foodCostInvalidForm);
    setBusy(true);
    setError(null);
    try {
      await post("/food-cost/purchases", {
        operationId,
        purchasedOn: date,
        supplier: supplier.trim() || null,
        note: note.trim() || null,
        lines: parsed,
      });
      reset();
      onSaved();
    } catch (e) {
      setError(errorNotice(e, locale));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="food-cost-section"
      aria-labelledby="food-cost-purchases"
    >
      <div className="row wrap">
        <h3 id="food-cost-purchases">{t.foodCostPurchases}</h3>
        {!open && (
          <Button
            variant="primary"
            disabled={!online || !data.stockItems.length}
            onClick={() => setOpen(true)}
          >
            <Plus size={16} aria-hidden="true" />
            {t.foodCostAddPurchase}
          </Button>
        )}
      </div>
      {!data.stockItems.length && <p className="muted">{t.foodCostNoStock}</p>}
      {open && (
        <form
          className="food-cost-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="row wrap">
            <Field label={t.foodCostDate}>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </Field>
            <Field label={t.foodCostSupplier}>
              <input
                value={supplier}
                maxLength={120}
                onChange={(e) => setSupplier(e.target.value)}
              />
            </Field>
            <Field label={t.foodCostNoteField}>
              <input
                value={note}
                maxLength={300}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
          </div>
          {lines.map((l, i) => (
            <div className="row wrap food-cost-line" key={i}>
              <Field label={t.foodCostIngredient}>
                <select
                  value={l.stockId}
                  onChange={(e) => set(i, { stockId: e.target.value })}
                  required
                >
                  <option value="">{t.foodCostChoose}</option>
                  {data.stockItems.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.unit})
                    </option>
                  ))}
                </select>
              </Field>
              <Field
                label={
                  l.stockId
                    ? fill(t.foodCostQuantity, {
                        unit: unitOf.get(l.stockId) ?? "",
                      })
                    : t.foodCostQuantityPlain
                }
              >
                <input
                  inputMode="decimal"
                  value={l.quantity}
                  onChange={(e) => set(i, { quantity: e.target.value })}
                  required
                />
              </Field>
              <Field label={t.foodCostAmount}>
                <input
                  inputMode="decimal"
                  value={l.amount}
                  onChange={(e) => set(i, { amount: e.target.value })}
                  required
                />
              </Field>
              {lines.length > 1 && (
                <Button
                  variant="ghost"
                  aria-label={t.foodCostRemoveLine}
                  onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
          ))}
          <div className="row wrap">
            <Button
              onClick={() => setLines((ls) => [...ls, blankLine()])}
              disabled={lines.length >= 30}
            >
              <Plus size={16} aria-hidden="true" />
              {t.foodCostAddLine}
            </Button>
            <span className="muted">
              {t.foodCostTotal}:{" "}
              {m(lines.reduce((a, l) => a + (toCentavos(l.amount) ?? 0), 0))}
            </span>
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row wrap">
            <Button variant="primary" type="submit" disabled={!online || busy}>
              {t.foodCostSave}
            </Button>
            <Button variant="ghost" onClick={reset}>
              {t.foodCostCancel}
            </Button>
          </div>
        </form>
      )}
      {data.purchases.length === 0 ? (
        <p className="muted">{t.foodCostNoPurchases}</p>
      ) : (
        <ul className="food-cost-list">
          {data.purchases.map((p) => (
            <li key={p.id} className={p.voided ? "voided" : undefined}>
              <div className="row wrap">
                <strong>{dateLabel(p.purchasedOn, locale)}</strong>
                {p.supplier && <span>{p.supplier}</span>}
                <span>{m(p.total)}</span>
                {p.voided ? (
                  <Badge tone="neutral">
                    {fill(t.foodCostVoided, { reason: p.voidReason ?? "" })}
                  </Badge>
                ) : (
                  <VoidButton
                    locale={locale}
                    online={online}
                    path="/food-cost/purchases/void"
                    id={p.id}
                    onSaved={onSaved}
                  />
                )}
              </div>
              <span className="muted">
                {p.lines
                  .map(
                    (l) =>
                      `${l.name} ${l.quantity} ${l.unit} (${m(l.subtotal)})`,
                  )
                  .join(" · ")}
                {p.note ? ` — ${p.note}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type ExternalLine = { productId: string; quantity: string };

function ExternalSection({
  data,
  locale,
  online,
  range,
  onSaved,
}: {
  data: FoodCostReport;
  locale: Locale;
  online: boolean;
  range: DateRange;
  onSaved: () => void;
}) {
  const t = strings[locale];
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(range.to);
  const [source, setSource] = useState<FoodCostSource>("uber_eats");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<ExternalLine[]>([
    { productId: "", quantity: "" },
  ]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [operationId, setOperationId] = useState(() => crypto.randomUUID());
  const set = (i: number, patch: Partial<ExternalLine>) =>
    setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  const reset = () => {
    setOpen(false);
    setNote("");
    setLines([{ productId: "", quantity: "" }]);
    setError(null);
    setOperationId(crypto.randomUUID());
  };
  const save = async () => {
    const parsed = lines.map((l) => ({
      productId: l.productId,
      quantity: Number(l.quantity.trim()),
    }));
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      parsed.some(
        (l) => !l.productId || !Number.isInteger(l.quantity) || l.quantity < 1,
      ) ||
      new Set(parsed.map((l) => l.productId)).size !== parsed.length
    )
      return setError(t.foodCostInvalidForm);
    setBusy(true);
    setError(null);
    try {
      await post("/food-cost/external-sales", {
        operationId,
        soldOn: date,
        source,
        note: note.trim() || null,
        lines: parsed,
      });
      reset();
      onSaved();
    } catch (e) {
      setError(errorNotice(e, locale));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="food-cost-section" aria-labelledby="food-cost-external">
      <div className="row wrap">
        <h3 id="food-cost-external">{t.foodCostExternal}</h3>
        {!open && (
          <Button
            variant="primary"
            disabled={!online}
            onClick={() => setOpen(true)}
          >
            <Plus size={16} aria-hidden="true" />
            {t.foodCostAddExternal}
          </Button>
        )}
      </div>
      <p className="muted">{t.foodCostExternalHelp}</p>
      {open && (
        <form
          className="food-cost-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="row wrap">
            <Field label={t.foodCostDate}>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                required
              />
            </Field>
            <Field label={t.foodCostSource}>
              <select
                value={source}
                onChange={(e) => setSource(e.target.value as FoodCostSource)}
              >
                {FOOD_COST_SOURCES.map((s) => (
                  <option key={s} value={s}>
                    {t[SOURCE_KEYS[s]]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t.foodCostNoteField}>
              <input
                value={note}
                maxLength={300}
                onChange={(e) => setNote(e.target.value)}
              />
            </Field>
          </div>
          {lines.map((l, i) => (
            <div className="row wrap food-cost-line" key={i}>
              <Field label={t.foodCostProduct}>
                <select
                  value={l.productId}
                  onChange={(e) => set(i, { productId: e.target.value })}
                  required
                >
                  <option value="">{t.foodCostChoose}</option>
                  {data.products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name[locale]}
                      {p.hasRecipe ? "" : ` (${t.foodCostStatusNoRecipe})`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t.foodCostQuantityPlain}>
                <input
                  inputMode="numeric"
                  value={l.quantity}
                  onChange={(e) => set(i, { quantity: e.target.value })}
                  required
                />
              </Field>
              {lines.length > 1 && (
                <Button
                  variant="ghost"
                  aria-label={t.foodCostRemoveLine}
                  onClick={() => setLines((ls) => ls.filter((_, k) => k !== i))}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              )}
            </div>
          ))}
          <Button
            onClick={() =>
              setLines((ls) => [...ls, { productId: "", quantity: "" }])
            }
            disabled={lines.length >= 200}
          >
            <Plus size={16} aria-hidden="true" />
            {t.foodCostAddLine}
          </Button>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row wrap">
            <Button variant="primary" type="submit" disabled={!online || busy}>
              {t.foodCostSave}
            </Button>
            <Button variant="ghost" onClick={reset}>
              {t.foodCostCancel}
            </Button>
          </div>
        </form>
      )}
      {data.externalSales.length === 0 ? (
        <p className="muted">{t.foodCostNoExternal}</p>
      ) : (
        <ul className="food-cost-list">
          {data.externalSales.map((x) => (
            <li key={x.id} className={x.voided ? "voided" : undefined}>
              <div className="row wrap">
                <strong>{dateLabel(x.soldOn, locale)}</strong>
                <span>{t[SOURCE_KEYS[x.source]]}</span>
                <span>
                  {x.quantity} × {x.name[locale]}
                </span>
                {x.voided ? (
                  <Badge tone="neutral">
                    {fill(t.foodCostVoided, { reason: x.voidReason ?? "" })}
                  </Badge>
                ) : (
                  <VoidButton
                    locale={locale}
                    online={online}
                    path="/food-cost/external-sales/void"
                    id={x.id}
                    onSaved={onSaved}
                  />
                )}
              </div>
              {x.note && <span className="muted">{x.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
