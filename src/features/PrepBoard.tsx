import { useState, useEffect, useRef } from "react";
import type { KitchenRound } from "../../shared/service";
import {
  type Book,
  empty,
  foods,
  limit,
  demand,
  remaining,
  forecast,
  observe,
  useOne,
  minute,
} from "./prep";
import "./prep.css";
type Props = {
  tenant: string;
  es: boolean;
  now: number;
  rounds: KitchenRound[];
  blocked: boolean;
};
export function PrepBoard(p: Props) {
  const key = "gm-prep-v1:" + p.tenant;
  const t = (es: string, en: string) => (p.es ? es : en);
  const [open, setOpen] = useState(() => {
    try {
      return !!localStorage.getItem(key);
    } catch {
      return false;
    }
  });
  return (
    <details
      className="gm-prep"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>
        {t("Producción · piloto CDMX", "Production · CDMX pilot")}
      </summary>
      {open && <Board {...p} storage={key} />}
    </details>
  );
}
function Board({
  storage,
  now,
  rounds,
  es,
  blocked,
}: Props & { storage: string }) {
  const t = (a: string, b: string) => (es ? a : b);
  const [error, setError] = useState(false);
  const [book, setBook] = useState<Book | null>(null);
  const last = useRef(0);
  const [food, select] = useState(0);
  const [qty, count] = useState("1");
  const [age, minutes] = useState("0");
  useEffect(() => {
    try {
      const data = localStorage.getItem(storage);
      const b: Book = data ? JSON.parse(data) : empty();
      if (!Array.isArray(b.batches) || !Array.isArray(b.waste) || !b.windows)
        throw Error();
      setBook(b);
    } catch {
      setError(true);
    }
  }, [storage]);
  useEffect(() => {
    if (!book || error) return;
    try {
      localStorage.setItem(storage, JSON.stringify(book));
    } catch {
      setError(true);
    }
  }, [storage, book, error]);
  useEffect(() => {
    if (blocked || error) {
      last.current = 0;
      return;
    }
    if (now - last.current < 5000) return;
    const elapsed = last.current ? (now - last.current) / 1000 : 0;
    last.current = now;
    setBook((b) => b && observe(b, rounds, now, elapsed));
  }, [now, rounds, blocked, error]);
  if (error)
    return (
      <p role="alert">
        {t(
          "Registro local no disponible. Usar control manual.",
          "Local log unavailable. Use manual records.",
        )}
      </p>
    );
  if (!book) return null;
  const names = es
    ? foods
    : ["Steak", "Chicken", "Carnitas", "Birria", "Cochinita", "Fries"];
  const totals = foods.map(() => 0);
  for (const r of rounds)
    if (r.state === "active") demand(r).forEach((n, i) => (totals[i] += n));
  const valid =
    Number.isInteger(+qty) &&
    +qty > 0 &&
    +qty <= 100 &&
    age !== "" &&
    Number.isInteger(+age) &&
    +age >= 0 &&
    +age < limit(food);
  return (
    <>
      <p>
        {t(
          "Solo esta pantalla · dejar abierto. Porciones según nombre, sin cambios ni extras. Registrar uso al marcar lista la comanda. Verificar temperatura y hora de cocción.",
          "This screen only · keep open. Portions by item name, excluding modifications. Record use when marking tickets ready. Check temperature and cook time.",
        )}
      </p>
      {blocked && (
        <strong role="alert">
          {t(
            "Datos incompletos. Verificar lotes y pedidos manualmente.",
            "Incomplete data. Check batches and tickets manually.",
          )}
        </strong>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid || blocked) return;
          setBook({
            ...book,
            batches: [
              ...book.batches,
              {
                id: crypto.randomUUID(),
                food,
                n: +qty,
                at: now - Number(age) * minute,
              },
            ],
          });
          count("1");
          minutes("0");
        }}
      >
        <select
          aria-label={t("Producto", "Product")}
          value={food}
          onChange={(e) => select(+e.target.value)}
        >
          {names.map((n, i) => (
            <option key={n} value={i}>
              {n}
            </option>
          ))}
        </select>
        <label>
          {t("Porciones", "Portions")}{" "}
          <input
            type="number"
            min="1"
            max="100"
            required
            value={qty}
            onChange={(e) => count(e.target.value)}
          />
        </label>
        <label>
          {t(
            "Min desde cocción (redondear arriba)",
            "Minutes since cooked (round up)",
          )}{" "}
          <input
            type="number"
            required
            min="0"
            max={limit(food) - 1}
            value={age}
            onChange={(e) => minutes(e.target.value)}
          />
        </label>
        <button disabled={!valid || blocked}>
          {t("Registrar lote", "Log batch")}
        </button>
      </form>
      <p>
        {t(
          "Pronóstico adicional por franja de 20 min (papas 10). — hasta tener dos semanas comparables. Merma de las últimas 24 h.",
          "Additional forecast per 20 min window (fries 10). — until two comparable weeks. Waste over last 24 h.",
        )}
      </p>
      <div className="prep-grid">
        {names.map((name, i) => {
          const batches = book.batches.filter((b) => b.food === i);
          const stock = batches.reduce(
            (a, b) => a + (remaining(b, now) > 0 && b.at <= now ? b.n : 0),
            0,
          );
          const predicted = forecast(book, now, i);
          const need = Math.max(0, totals[i] + (predicted ?? 0) - stock);
          const waste = book.waste
            .filter((b) => b.food === i && b.at > now - 1440 * minute)
            .reduce((a, b) => a + b.n, 0);
          return (
            <article key={name}>
              <b>
                {name} · {limit(i)} min
              </b>
              <div>
                {t("Disponibles", "Available")} {blocked ? "—" : stock} ·{" "}
                {t("Merma", "Waste")} {waste}
              </div>
              {!blocked && (
                <>
                  <div>
                    {t("En cola", "Queued")} {totals[i]} ·{" "}
                    {t("Previstas", "Forecast")} {predicted ?? "—"}
                  </div>
                  <b>
                    {need
                      ? t("Preparar ", "Prepare ") + need
                      : t("Esperar", "Wait")}
                  </b>
                </>
              )}
              <button
                type="button"
                disabled={!stock || blocked}
                onClick={() => setBook(useOne(book, i, now))}
              >
                {t("Usar 1", "Use 1")}
              </button>
              {batches.map((b) => {
                const s = remaining(b, now);
                return (
                  <div key={b.id} className={s <= 300 ? "prep-warning" : ""}>
                    <strong>
                      {b.n} ×{" "}
                      {s <= 0 || b.at > now
                        ? t("RETIRAR", "REMOVE")
                        : Math.floor(s / 60) +
                          ":" +
                          String(s % 60).padStart(2, "0")}
                    </strong>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          window.confirm(
                            t(
                              "¿Confirmas descarte de ",
                              "Confirm disposal of ",
                            ) +
                              b.n +
                              " × " +
                              name +
                              "?",
                          )
                        )
                          setBook({
                            ...book,
                            batches: book.batches.filter((x) => x !== b),
                            waste: [
                              ...book.waste.filter(
                                (x) => x.at > now - 30 * 1440 * minute,
                              ),
                              { ...b, at: now },
                            ],
                          });
                      }}
                    >
                      {t("Merma", "Discard")}
                    </button>
                  </div>
                );
              })}
            </article>
          );
        })}
      </div>
    </>
  );
}
