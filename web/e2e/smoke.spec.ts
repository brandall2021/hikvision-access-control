import { expect, test } from "@playwright/test";

const username = process.env.E2E_USERNAME ?? "admin";
const password = process.env.E2E_PASSWORD ?? "admin123";

test("smoke: login, alta de persona y visualización de eventos", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Usuario").fill(username);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByRole("heading", { name: "Resumen" })).toBeVisible();

  await page.getByRole("link", { name: "Personas" }).click();
  await expect(page.getByRole("heading", { name: "Personas" })).toBeVisible();
  const suffix = Date.now().toString(36);
  const firstName = `E2E${suffix}`;
  await page.getByLabel("Nombre").fill(firstName);
  await page.getByLabel("Apellido").fill("Prueba");
  await page.getByLabel("Documento").fill(`DOC-${suffix}`);
  await page.getByRole("button", { name: "Guardar persona" }).click();
  await expect(page.getByRole("link", { name: `${firstName} Prueba` })).toBeVisible();

  await page.getByRole("link", { name: "Actividad" }).click();
  await expect(page.getByRole("heading", { name: "Actividad" })).toBeVisible();
  await expect(page.getByText(/^Página \d+ · \d+ eventos$/)).toBeVisible();
});
