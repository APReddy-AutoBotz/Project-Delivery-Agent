import { expect, test } from "@playwright/test";

test("a Platform operator reloads a changed ingestion retention policy before saving", async ({ page }) => {
  let revision = 1;
  let retentionHours = 48;
  let writes = 0;
  await page.route("**/api/ingestion/retention", async (route) => {
    if (route.request().method() === "POST") {
      const input = route.request().postDataJSON();
      writes++;
      if (writes === 1) {
        expect(input).toEqual({ retentionHours: 24, expectedRevision: 1 });
        revision = 2;
        retentionHours = 36;
        await route.fulfill({ status: 409, json: {} });
        return;
      }
      expect(input).toEqual({ retentionHours: 24, expectedRevision: 2 });
      revision++;
      retentionHours = input.retentionHours;
    }
    await route.fulfill({ json: { retentionHours, revision } });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "Platform operator" }).click();
  await page.getByRole("button", { name: /Platform & access/ }).click();
  const panel = page.getByRole("region", { name: "Ingestion proposal retention" });
  await panel.getByRole("button", { name: "Load retention policy" }).click();
  const hours = panel.getByRole("spinbutton", { name: "Keep proposal content (hours)" });
  await expect(hours).toHaveValue("48");
  const save = panel.getByRole("button", { name: "Save retention policy" });
  await hours.fill("24");
  await save.click();
  await expect(panel.getByRole("alert")).toHaveText("The policy changed. Reload it before saving.");
  await expect(save).toHaveCount(0);
  await panel.getByRole("button", { name: "Reload retention policy" }).click();
  await expect(hours).toHaveValue("36");
  await hours.fill("24");
  await save.click();
  await expect(panel.getByRole("status")).toHaveText("Retention policy saved.");
  await expect(hours).toHaveValue("24");

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "PMO administrator" }).click();
  await page.getByRole("button", { name: /Platform & access/ }).click();
  await expect(page.getByText("Operation history is unavailable for this role.")).toBeVisible();
  await expect(panel).toHaveCount(0);
});

test("a PMO administrator can set the three health retention windows", async ({ page }) => {
  let writes = 0;
  let policy: {
    contentRetentionHours: number; auditRetentionHours: number; idempotencyRetentionHours: number;
    revision: number; changedBy: string; changedAt: string;
  } | null = null;
  await page.route("**/api/admin/health-assessment-retention", async (route) => {
    if (route.request().method() === "POST") {
      writes++;
      expect(route.request().postDataJSON()).toEqual({
        contentRetentionHours: 24, auditRetentionHours: 48, idempotencyRetentionHours: 72, expectedRevision: 0,
      });
      policy = { contentRetentionHours: 24, auditRetentionHours: 48, idempotencyRetentionHours: 72,
        revision: 1, changedBy: "pmo-portfolio", changedAt: "2026-12-08T12:00:00.000Z" };
    }
    await route.fulfill({ contentType: "application/json", body: JSON.stringify(policy) });
  });

  await page.goto("/");
  await page.getByRole("button", { name: "PMO administrator" }).click();
  await page.getByRole("button", { name: /Platform & access/ }).click();
  const panel = page.getByRole("region", { name: "Health assessment retention" });
  await panel.getByRole("button", { name: "Load retention policy" }).click();
  await expect(panel.getByText("No health assessment retention policy is configured.")).toBeVisible();
  const content = panel.getByRole("spinbutton", { name: "Keep assessment content (hours)" });
  const audit = panel.getByRole("spinbutton", { name: "Keep assessment audit history (hours)" });
  const receipts = panel.getByRole("spinbutton", { name: "Keep retry receipts (hours)" });
  const save = panel.getByRole("button", { name: "Save retention policy" });
  await content.fill("24");
  await audit.fill("16");
  await receipts.fill("72");
  await save.click();
  await expect(panel.getByRole("alert")).toContainText("Audit history must last at least as long");
  expect(writes).toBe(0);
  await audit.fill("48");
  await save.click();
  await expect(panel.getByRole("status")).toHaveText("Retention policy saved.");
  await expect(audit).toHaveValue("48");
  expect(writes).toBe(1);

  await page.getByRole("button", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Platform operator" }).click();
  await page.getByRole("button", { name: /Platform & access/ }).click();
  await expect(page.getByRole("region", { name: "Ingestion proposal retention" })).toBeVisible();
  await expect(panel).toHaveCount(0);
});
