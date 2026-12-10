import { expect, test } from "@playwright/test";

test("Platform shows bounded cleanup history only to the current system administrator", async ({ page }) => {
  const runs = [
    {
      id: "50000000-0000-4000-8000-000000000004", actor: "ai_audit_retention_worker", workerJobId: "806",
      event: "ai.activity.retention_purged", correlationId: "ai-audit-retention:806", occurredAt: "2026-11-28T13:00:00.000Z",
      counts: { purgedCount: 2 },
    },
    {
      id: "50000000-0000-4000-8000-000000000003", actor: "system:health-retention", workerJobId: "805",
      event: "health.retention.purged", correlationId: "health-retention:805", occurredAt: "2026-11-28T12:00:00.000Z",
      counts: { redactedCount: 7, purgedAssessmentCount: 2, purgedReceiptCount: 3, purgedPolicyAuditCount: 1, purgedThresholdAuditCount: 0 },
    },
    {
      id: "50000000-0000-4000-8000-000000000002", actor: "system:ingestion-retention", workerJobId: "804",
      event: "ingestion.content.purged", correlationId: "ingestion-retention:804", occurredAt: "2026-11-28T11:00:00.000Z",
      counts: { redactedCount: 5 },
    },
    {
      id: "50000000-0000-4000-8000-000000000001", actor: "system:update-retention", workerJobId: "803",
      event: "project_update.content.retention_batch", correlationId: "60000000-0000-4000-8000-000000000001",
      occurredAt: "2026-11-28T10:00:00.000Z", counts: { purgedCount: 4 },
    },
  ];
  let requests = 0, release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/platform/retention-runs", async (route) => {
    expect(route.request().method()).toBe("GET");
    requests++;
    if (requests === 2) {
      await route.fulfill({ json: [{ ...runs[0], counts: { ...runs[0].counts, rawBody: "withheld-content" } }] });
    } else if (requests === 3) {
      await route.fulfill({ json: [] });
    } else {
      if (requests === 4) await hold;
      await route.fulfill({ json: runs }).catch(() => {});
    }
  });

  async function openPlatform(persona: string) {
    await page.getByRole("button", { name: persona }).click();
    await page.getByRole("button", { name: /Platform & access/ }).click();
  }
  try {
    await page.goto("/");
    await openPlatform("Platform operator");
    const panel = page.getByRole("region", { name: "Scheduled cleanup history" });
    await expect(panel).toBeVisible();
    expect(requests).toBe(0);
    await panel.getByRole("button", { name: "Load cleanup history" }).click();
    await expect(panel.getByText("AI audit records purged · 2")).toBeVisible();
    await expect(panel.getByText("Assessment bodies redacted · 7")).toBeVisible();
    await expect(panel.getByText("Proposal bodies redacted · 5")).toBeVisible();
    await expect(panel.getByText("Request and reply bodies purged · 4")).toBeVisible();
    await expect(panel.getByText("Worker system:health-retention · Job 805")).toBeVisible();
    await expect(panel.getByText("Correlation ingestion-retention:804")).toBeVisible();

    const refresh = panel.getByRole("button", { name: "Refresh cleanup history" });
    await refresh.click();
    await expect(panel.getByRole("alert")).toHaveText("Cleanup history is unavailable.");
    await expect(panel.getByText("withheld-content")).toHaveCount(0);
    await expect(panel.getByText("Assessment bodies redacted · 7")).toHaveCount(0);
    await refresh.click();
    await expect(panel.getByText("No cleanup changes recorded in the last 30 days.")).toBeVisible();

    await refresh.click();
    await expect(panel.getByRole("status")).toHaveText("Loading cleanup history…");
    await expect.poll(() => requests).toBe(4);
    await page.getByRole("button", { name: "Sign out" }).click();
    await openPlatform("PMO administrator");
    release();
    await expect(page.getByText("Operation history is unavailable for this role.")).toBeVisible();
    await expect(panel).toHaveCount(0);
    expect(requests).toBe(4);
  } finally { release(); }
});
