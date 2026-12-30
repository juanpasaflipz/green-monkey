import { expect, it } from "vitest";
import {
  empty,
  observe,
  forecast,
  demand,
  remaining,
  useOne,
  minute,
  week,
  step,
  recipe,
} from "../src/features/prep";
import type { KitchenRound } from "../shared/service";
const now = week * 9;
const round = (at: number) =>
  ({
    id: "one",
    createdAt: new Date(at).toISOString(),
    lines: [{ quantity: 3, voidedQuantity: 1, name: { es: "California" } }],
  }) as KitchenRound;
it("subtracts voids and includes fries for combos", () => {
  expect(demand(round(now))).toEqual([2, 0, 0, 0, 0, 2]);
  expect(recipe("Trío California + Fries")[5]).toBe(2);
  expect(recipe("Keka-Birria")[3]).toBe(1);
});
it("excludes expired stock and consumes oldest valid batch", () => {
  const book = empty();
  book.batches = [2, 30, 25].map((n) => ({
    at: now - n * minute,
    id: String(n),
    food: 0,
    n: 2,
  }));
  expect(remaining(book.batches[1], now)).toBe(0);
  expect(
    remaining({ ...book.batches[2], food: 5, at: now - 20 * minute }, now),
  ).toBe(0);
  expect(useOne(book, 0, now).batches.map((x) => x.n)).toEqual([2, 2, 1]);
});
it("needs two observed weeks and counts each ticket once", () => {
  let b = empty();
  for (let ago = 1; ago <= 2; ago++) {
    expect(forecast(b, now, 0)).toBeNull();
    const t = now - ago * week;
    for (let s = 0; s < 4 * step; s += 5000)
      b = observe(b, [round(t)], t + s, 5);
  }
  expect(forecast(b, now, 0)).toBe(2);
  expect(forecast(b, now, 5)).toBe(2);
  expect(forecast(b, now + step, 0)).toBeNull();
});
