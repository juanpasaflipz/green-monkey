import type { KitchenRound } from "../../shared/service";
export const minute = 60000,
  step = 5 * minute,
  week = 7 * 24 * 60 * minute;
export const foods = [
  "Picaña",
  "Pollo",
  "Carnitas",
  "Birria",
  "Cochinita",
  "Papas",
];
export const limit = (i: number) => (i === 5 ? 20 : 30);
export type Batch = { id: string; food: number; n: number; at: number };
export type Book = {
  batches: Batch[];
  waste: Batch[];
  windows: Record<number, { seconds: number; items: Record<string, number[]> }>;
};
export const empty = (): Book => ({ batches: [], waste: [], windows: {} });
export const slot = (now: number) => Math.floor(now / step) * step;
export function recipe(label: string) {
  const s = label
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const california = /california|munchies/.test(s);
  const fries = california || /papas|fries|portobel|breakfast|desayuno/.test(s);
  return [
    +(california || /asada|picana|surf/.test(s)),
    +/pollo|chicken/.test(s),
    +/carnitas/.test(s),
    +/birria/.test(s),
    +/yucatan|cochinita/.test(s),
    +fries + +(california && /trio|\+\s*(fries|papas)/.test(s)),
  ];
}
export function demand(r: KitchenRound) {
  const counts = foods.map(() => 0);
  for (const l of r.lines) {
    const n = Math.max(0, l.quantity - l.voidedQuantity);
    recipe(l.name.es || l.name.en).forEach((q, i) => (counts[i] += q * n));
  }
  return counts;
}
export function remaining(b: Batch, now: number) {
  return Math.ceil((b.at + limit(b.food) * minute - now) / 1000);
}
// A partial or disconnected shift is not evidence of zero demand.
export function observe(
  book: Book,
  rounds: KitchenRound[],
  now: number,
  elapsed: number,
) {
  const windows = { ...book.windows };
  const current = slot(now);
  for (const k of Object.keys(windows))
    if (+k < current - 5 * week) delete windows[+k];
  const w = windows[current] ?? { seconds: 0, items: {} };
  windows[current] = {
    ...w,
    seconds:
      w.seconds + Math.max(0, Math.min(10, elapsed, (now - current) / 1000)),
  };
  for (const r of rounds) {
    const t = slot(Date.parse(r.createdAt));
    if (!windows[t] || t < current - step * 6 || t > current) continue;
    const old = windows[t];
    windows[t] = { ...old, items: { ...old.items, [r.id]: demand(r) } };
  }
  return { ...book, windows };
}
// Mexico City has no seasonal shift. Compare the upcoming window to matching weekdays.
export function forecast(book: Book, now: number, i: number) {
  const samples: number[] = [];
  for (let ago = 1; ago <= 4; ago++) {
    let sum = 0,
      complete = true;
    for (let n = 0; n < (i === 5 ? 2 : 4); n++) {
      const w = book.windows[slot(now) - ago * week + n * step];
      if (!w || w.seconds < 270) {
        complete = false;
        break;
      }
      for (const v of Object.values(w.items)) sum += v[i];
    }
    if (complete) samples.push(sum);
  }
  return samples.length < 2
    ? null
    : Math.round(samples.reduce((a, b) => a + b, 0) / samples.length);
}
export function useOne(book: Book, i: number, now: number) {
  const b = book.batches
    .filter((x) => x.food === i && remaining(x, now) > 0 && x.at <= now)
    .sort((a, b) => a.at - b.at)[0];
  if (!b) return book;
  return {
    ...book,
    batches: book.batches
      .map((x) => (x === b ? { ...x, n: x.n - 1 } : x))
      .filter((x) => x.n > 0),
  };
}
