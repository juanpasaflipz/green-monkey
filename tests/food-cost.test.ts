import { describe, expect, it } from "vitest";
import { computeFoodCost, foodCostDateAllowed } from "../shared/food-cost";
import { toCentavos, toQuantity } from "../src/features/food-cost/FoodCostTab";

const name = (es: string) => ({ es, en: es });
const stock = [
  { id: "q", name: "Queso", unit: "kg" },
  { id: "t", name: "Tortilla", unit: "pz" },
  { id: "o", name: "Aceite", unit: "l" },
];

describe("computeFoodCost", () => {
  it("divides each ingredient's spend by its recipe uses (the sheet's queso example)", () => {
    // $13,806.98 of cheese for 750 scoops of 0.12 kg: $17.14 per scoop.
    const r = computeFoodCost({
      stock,
      spend: [{ stockId: "q", quantity: "96.67", subtotal: 1_380_698 }],
      usage: [{ productId: "p", stockId: "q", quantity: "90" }],
      items: [
        {
          productId: "p",
          name: name("California"),
          posUnits: 300,
          externalUnits: 450,
          unrecipedUnits: 0,
          paperCost: null,
          price: 25000,
        },
      ],
    });
    expect(r.items[0].realCost).toBe(Math.round((1_380_698 / 90) * 0.12));
    expect(r.items[0].realCost).toBe(1841);
    expect(r.ingredients[0].differenceBps).toBe(741);
  });

  it("keeps unused spend apart and flags ingredients without purchases", () => {
    const r = computeFoodCost({
      stock,
      spend: [
        { stockId: "o", quantity: "1", subtotal: 5000 },
        { stockId: "t", quantity: "10", subtotal: 4400 },
      ],
      usage: [
        { productId: "p", stockId: "t", quantity: "2" },
        { productId: "p", stockId: "q", quantity: "0.24" },
      ],
      items: [
        {
          productId: "p",
          name: name("Taco"),
          posUnits: 2,
          externalUnits: 0,
          unrecipedUnits: 0,
          paperCost: 500,
          price: 4000,
        },
        {
          productId: "w",
          name: name("Agua"),
          posUnits: 1,
          externalUnits: 0,
          unrecipedUnits: 0,
          paperCost: null,
          price: 2000,
        },
      ],
    });
    expect(r.spendTotal).toBe(9400);
    expect(r.spendUnassigned).toBe(5000);
    const taco = r.items.find((i) => i.productId === "p")!;
    expect(taco.realCost).toBe(2200);
    expect(taco.missing).toEqual(["q"]);
    expect(taco.marginBps).toBe(4500);
    const water = r.items.find((i) => i.productId === "w")!;
    expect(water.noRecipe).toBe(true);
    expect(water.realCost).toBeNull();
    expect(r.ingredients.map((i) => [i.stockId, i.status])).toEqual([
      ["o", "not_used"],
      ["t", "ok"],
      ["q", "no_purchases"],
    ]);
  });

  it("costs over the units whose line carried a recipe", () => {
    const r = computeFoodCost({
      stock,
      spend: [{ stockId: "t", quantity: "10", subtotal: 3000 }],
      usage: [{ productId: "p", stockId: "t", quantity: "3" }],
      items: [
        {
          productId: "p",
          name: name("Taco"),
          posUnits: 5,
          externalUnits: 0,
          unrecipedUnits: 2,
          paperCost: null,
          price: 4000,
        },
      ],
    });
    expect(r.items[0].realCost).toBe(1000);
    expect(r.items[0].unrecipedUnits).toBe(2);
  });
});

describe("typed amounts, quantities and dates", () => {
  it("reads decimal commas and thousands separators", () => {
    expect(toCentavos("25,50")).toBe(2550);
    expect(toCentavos("25.5")).toBe(2550);
    expect(toCentavos("1,234.50")).toBe(123450);
    expect(toCentavos("1,234")).toBe(123400);
    expect(toCentavos("360")).toBe(36000);
    expect(toCentavos("25,505")).toBe(2550500);
    expect(toCentavos("-1")).toBeNull();
    expect(toCentavos("abc")).toBeNull();
    expect(toQuantity("0,12")).toBe("0.12");
    expect(toQuantity("11.226")).toBe("11.226");
    expect(toQuantity("0")).toBeNull();
  });
  it("accepts dates from 2020 to tomorrow only", () => {
    expect(foodCostDateAllowed("2026-12-08", "2026-12-08")).toBe(true);
    expect(foodCostDateAllowed("2026-12-09", "2026-12-08")).toBe(true);
    expect(foodCostDateAllowed("2026-12-10", "2026-12-08")).toBe(false);
    expect(foodCostDateAllowed("3026-12-08", "2026-12-08")).toBe(false);
    expect(foodCostDateAllowed("2019-12-31", "2026-12-08")).toBe(false);
    expect(foodCostDateAllowed("2026-02-30", "2026-12-08")).toBe(false);
  });
});
