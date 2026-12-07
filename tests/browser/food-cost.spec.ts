import "dotenv/config";
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// Costo por platillo (047, docs/FOOD_COST.md) smoke: the demo owner opens Finanzas › Costo por
// platillo, records a fictional purchase of a demo ingredient and a platform sale, sees the
// ingredient's spend in the report, voids the purchase, and the tab passes axe.
const OWNER_PASSWORD = "demo-green-monkey";
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

async function login(page: Page) {
  await page.goto("/app");
  await page.getByLabel("Contraseña o PIN").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Hoy", exact: true }),
  ).toBeVisible();
}

test("Finanzas › Costo por platillo: purchase, platform sale, report, void, axe", async ({
  page,
}) => {
  await login(page);
  await page
    .locator("nav.rail")
    .getByRole("button", { name: "Finanzas", exact: true })
    .click();
  await page
    .getByRole("tab", { name: "Costo por platillo", exact: true })
    .click();
  const view = page.locator(".report-tab.food-cost");
  await expect(view.getByText("Costo real = lo que se gastó")).toBeVisible();
  const supplier = "Proveedor Ficticio " + Date.now();

  await view.getByRole("button", { name: "Agregar compra" }).click();
  let form = view.locator("form.food-cost-form");
  await form.getByLabel("Proveedor").fill(supplier);
  await form
    .getByLabel("Ingrediente")
    .selectOption({ label: "Queso Oaxaca (kg)" });
  await form.getByLabel("Cantidad (kg)").fill("2");
  await form.getByLabel("Total pagado ($)").fill("360.00");
  await form.getByRole("button", { name: "Guardar" }).click();
  const purchase = view
    .locator(".food-cost-list li")
    .filter({ hasText: supplier });
  await expect(purchase).toBeVisible();
  await expect(
    view
      .getByRole("table", { name: "Ingredientes" })
      .getByRole("row")
      .filter({ hasText: "Queso Oaxaca" }),
  ).toBeVisible();

  await view
    .getByRole("button", { name: "Agregar ventas de plataforma" })
    .click();
  form = view.locator("form.food-cost-form");
  const platillo = form.getByLabel("Platillo");
  const first = await platillo.locator("option").nth(1).textContent();
  await platillo.selectOption({ index: 1 });
  await form.getByLabel("Cantidad", { exact: true }).fill("3");
  await form.getByRole("button", { name: "Guardar" }).click();
  await expect(
    view
      .locator(".food-cost-list li")
      .filter({ hasText: `3 × ${first!.replace(/ \(Sin receta\)$/, "")}` })
      .first(),
  ).toBeVisible();

  const axe = await new AxeBuilder({ page })
    .include(".report-tab.food-cost")
    .withTags(AXE_TAGS)
    .analyze();
  expect(axe.violations).toEqual([]);

  await purchase.getByRole("button", { name: "Anular" }).click();
  await purchase.getByLabel("Motivo para anular").fill("Prueba de anulación");
  await purchase.getByRole("button", { name: "Confirmar anulación" }).click();
  await expect(
    view.locator(".food-cost-list li").filter({ hasText: supplier }),
  ).toContainText("Anulada: Prueba de anulación");
});
