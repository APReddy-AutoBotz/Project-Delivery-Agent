import {
  test,
  expect,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { signConnectorTaskRequest } from "../../packages/platform/dist/index.js";
import { canonicalFixture } from "../../scripts/acceptance/canonical-projects.mjs";

type ProjectUpdateTaskContext = {
  internalApiUrl: string;
  serviceSubject: string;
  keyRing: { currentKeyId: string; keys: Record<string, string> };
};

function projectUpdateTaskContext(): ProjectUpdateTaskContext | null {
  try {
    const local = parseEnv(readFileSync(".env", "utf8"));
    const localDatabase = new URL(local.PDAA_DATABASE_URL ?? "");
    if (
      local.NODE_ENV !== "development" ||
      local.AUTH_MODE !== "development" ||
      local.DATA_MODE !== "synthetic" ||
      (local.DEPLOYMENT_MODE !== undefined && local.DEPLOYMENT_MODE !== "local") ||
      localDatabase.protocol !== "postgresql:" ||
      localDatabase.hostname !== "127.0.0.1" ||
      localDatabase.port !== "55432" ||
      localDatabase.pathname !== "/pdaa" ||
      localDatabase.username !== "pdaa" ||
      !localDatabase.password ||
      localDatabase.search ||
      localDatabase.hash ||
      local.INTERNAL_API_URL !== "http://127.0.0.1:3001" ||
      local.PROJECT_UPDATE_TASK_KEYS_FILE !== ".project-update-task-keys.local" ||
      local.PROJECT_UPDATE_SERVICE_SUBJECT !== "local-project-update-scheduler"
    )
      return null;

    const keyId = "local-project-update-v1";
    const parsed = JSON.parse(
      readFileSync(".project-update-task-keys.local", "utf8"),
    ) as { currentKeyId?: unknown; keys?: unknown };
    if (
      parsed.currentKeyId !== keyId ||
      !parsed.keys ||
      typeof parsed.keys !== "object" ||
      Array.isArray(parsed.keys)
    )
      return null;
    const keys = parsed.keys as Record<string, unknown>;
    const encodedKey = keys[keyId];
    if (
      Object.keys(keys).length !== 1 ||
      typeof encodedKey !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(encodedKey) ||
      Buffer.from(encodedKey, "base64url").byteLength !== 32
    )
      return null;

    return {
      internalApiUrl: "http://127.0.0.1:3001",
      serviceSubject: "local-project-update-scheduler",
      keyRing: { currentKeyId: keyId, keys: { [keyId]: encodedKey } },
    };
  } catch {
    return null;
  }
}

const localTaskContext = projectUpdateTaskContext();
const portfolioId = "20000000-0000-4000-8000-000000000001";
test.setTimeout(90000);

test("AC-HLT-002: existing evidence without authority stays unconfirmed in saved API and browser views", async ({
  page,
  request,
}) => {
  const f = await fixture(request, null);
  const statement = await f.append();
  await f.share(statement.entry.sourceId);
  const policy = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-policy",
    "POST",
    {
      expectedRevision: 0,
      freshnessWindowSeconds: 1,
      timeZone: "UTC",
      requiredFacts: [{ factType: f.factType, label: "Current forecast" }],
      responsibleSubject: "synthetic-owner-4",
      scheduledScanEnabled: false,
      reminderBusinessDayOffsets: [],
      escalationAfterBusinessDays: 0,
      escalationRecipientSubject: null,
      quietHoursStartLocal: null,
      quietHoursEndLocal: null,
    },
  );
  expect(policy.status()).toBe(200);
  // Cross only the reporting freshness boundary; no authority policy is installed.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const assessed = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-assessments",
    "POST",
    {},
  );
  expect(assessed.status()).toBe(201);
  const view = await assessed.json();
  expect(view.completeness.factAssessments).toEqual([
    expect.objectContaining({
      factType: f.factType,
      state: "UNCONFIRMED",
      canonicalVersionCount: 1,
      sourceAuthorityStatus: "NO_POLICY",
      reasonCodes: ["NO_APPLICABLE_AUTHORITY_POLICY"],
    }),
  ]);
  expect(view.freshness).toMatchObject({
    state: "STALE",
    sourceDateField: "project.createdAt",
  });
  expect(view.knownPosition).toEqual([]);
  expect(view.preview.requiredFacts).toEqual([
    expect.objectContaining({ state: "UNCONFIRMED" }),
  ]);
  expect(view.preview.evidence).toEqual([]);
  expect(JSON.stringify(view)).not.toContain("First synthetic forecast");
  expect(JSON.stringify(view)).not.toContain(statement.entry.sourceId);
  expect(JSON.stringify(view)).not.toContain(statement.entry.id);
  expect(JSON.stringify(view)).not.toContain(statement.entry.evidenceId);
  const latestResponse = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-assessments/latest",
  );
  expect(latestResponse.status()).toBe(200);
  expect((await latestResponse.json()).completeness).toEqual(view.completeness);
  await open(page, f.payload.name, "1");
  const panel = page.getByRole("region", {
    name: "Project update freshness and completeness",
    exact: true,
  });
  await expect(panel).toContainText("Current forecast: UNCONFIRMED");
  await expect(panel).toContainText("NO_APPLICABLE_AUTHORITY_POLICY");
  await expect(panel).not.toContainText("Current forecast: MISSING");
  await expect(panel).not.toContainText("First synthetic forecast");
  await expect(panel).toContainText("This preview has not been sent.");
  await page.screenshot({
    path: "artifacts/evidence-workflow-authorized-completeness.png",
    fullPage: true,
  });
});

test("E2E-UPD-001: source-authorized stale assessment persists a value-free request preview", async ({
  page,
  request,
}) => {
  const f = await fixture(request, localTaskContext);
  if (process.env.CI === "true" && !f.taskContext)
    throw new Error("Foundation synthetic setup must configure the project-update scan task.");
  const statement = await f.append();
  await f.share(statement.entry.sourceId);
  const authority = await f.api("pmo-portfolio", f.prefix + "/authority-policies", "POST", {
    projectId: f.projectId,
    factType: f.factType,
    expectedRevision: 0,
    idempotencyKey: randomUUID(),
    effectiveAt: f.effectiveAt,
    definition: {
      tiers: [{
        selectors: [{
          sourceType: "human_statement",
          instanceId: null,
          requiredApproval: "NOT_REQUIRED",
          validity: { basis: "effectiveAt", durationMs: 7200000 },
        }],
      }],
      conflictBehavior: "REQUEST_RECONCILIATION",
    },
  });
  expect(authority.status()).toBe(201);

  const historyBefore = await (
    await f.api("pmo-portfolio", f.prefix + "/facts/" + f.factType + "/history")
  ).json();
  expect(historyBefore.entries).toHaveLength(1);
  expect(historyBefore.entries[0].content.effectiveAt).toBe(f.effectiveAt);
  const observedAt = historyBefore.entries[0].content.observedAt;

  await open(page, f.payload.name, "");
  const panel = page.getByRole("region", {
    name: "Project update freshness and completeness",
    exact: true,
  });
  await panel.getByText("Reporting policy · PMO administration", { exact: true }).click();
  await page.getByLabel("Freshness window (seconds)", { exact: true }).fill("1");
  await page.getByLabel("Project time zone (IANA)", { exact: true }).fill("UTC");
  await page.getByLabel("Responsible owner subject", { exact: true }).fill("synthetic-owner-4");
  await page.getByLabel(/^Required facts/).fill(f.factType + " | Current forecast");
  await page.getByRole("button", { name: "Save policy revision", exact: true }).click();
  await expect(panel).toContainText("Reporting policy saved as an immutable revision.");

  await page.waitForTimeout(1500);
  const assessmentResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(f.prefix + "/project-update-assessments") &&
      response.request().method() === "POST",
  );
  await panel.getByRole("button", { name: "Assess project", exact: true }).click();
  const response = await assessmentResponse;
  expect(response.status()).toBe(201);
  const assessment = await response.json();
  expect(assessment.completeness).toMatchObject({
    state: "COMPLETE",
    confirmedCount: 1,
    requiredCount: 1,
  });
  expect(assessment.freshness).toMatchObject({
    state: "STALE",
    sourceDateField: "project.latestValidUpdateAt",
    sourceDate: observedAt,
    freshnessWindowSeconds: 1,
  });
  expect(assessment.obligation).toMatchObject({
    state: "OPEN",
    dueAt: new Date(Date.parse(observedAt) + 1000).toISOString(),
  });
  expect(assessment.preview).toMatchObject({
    project: { code: f.payload.code, name: f.payload.name },
    reportedStatus: "GREEN",
    sourceDate: observedAt,
    timestampBasis: "REQUIRED_FACTS",
    freshnessState: "STALE",
    completenessState: "COMPLETE",
  });
  expect(assessment.knownPosition).toEqual([
    expect.objectContaining({
      factType: f.factType,
      label: "Current forecast",
      value: { type: "text", value: "First synthetic forecast" },
      timestampBasis: "HUMAN_OBSERVED_AT",
      observedAt,
    }),
  ]);
  expect(JSON.stringify(assessment.preview)).not.toContain("First synthetic forecast");

  await expect(panel).toContainText("Saved request preview · Draft · revision 1");
  await expect(panel).toContainText(`Project ${f.payload.code}: ${f.payload.name}.`);
  await expect(panel).toContainText("Authorized current known position");
  await expect(panel).toContainText("First synthetic forecast");
  await expect(panel).toContainText("This preview has not been sent.");
  await expect(panel.getByRole("button", { name: /send/i })).toHaveCount(0);
  const firstObligationId = assessment.obligation.id;
  const firstPreviewId = assessment.preview.id;

  const repeatedResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(f.prefix + "/project-update-assessments") &&
      response.request().method() === "POST",
  );
  await panel.getByRole("button", { name: "Assess project", exact: true }).click();
  const repeatedResponseValue = await repeatedResponse;
  expect(repeatedResponseValue.status()).toBe(201);
  const repeated = await repeatedResponseValue.json();
  expect(repeated.obligation.id).toBe(firstObligationId);
  expect(repeated.preview.id).not.toBe(firstPreviewId);
  expect(repeated.preview.revision).toBe(2);
  await expect(panel).toContainText("Saved request preview · Draft · revision 2");

  await page.getByLabel(/^Required facts/).fill(
    f.factType + " | Current forecast\nproject.schedule | Next milestone",
  );
  if (f.taskContext)
    await page.getByLabel("Enable scheduled assessments for this project").check();
  await page.getByRole("button", { name: "Save policy revision", exact: true }).click();
  await expect(panel).toContainText("Reporting policy saved as an immutable revision.");
  const incomplete = await (async () => {
    if (f.taskContext) {
      // The required set is incomplete, so freshness uses project creation.
      // The fixture has already crossed the one-second policy boundary.
      const scanResponse = await runScheduledProjectUpdateScan(request, f.taskContext);
      const scanResponseBody = await scanResponse.text();
      expect(
        scanResponse.status(),
        "Scheduled project-update scan rejected the synthetic request: " + scanResponseBody,
      ).toBe(200);
      const scan = JSON.parse(scanResponseBody);
      expect([0, 1]).toContain(scan.processed);

      const policyResponse = await f.api(
        "pmo-portfolio",
        f.prefix + "/project-update-policy",
      );
      expect(policyResponse.status()).toBe(200);
      const scheduledPolicy = await policyResponse.json();
      expect(scheduledPolicy.scheduledScanEnabled).toBe(true);

      const latestResponse = await f.api(
        "pmo-portfolio",
        f.prefix + "/project-update-assessments/latest",
      );
      expect(latestResponse.status()).toBe(200);
      const latest = await latestResponse.json();
      expect(Date.parse(latest.assessedAt)).toBeGreaterThan(Date.parse(repeated.assessedAt));
      return latest;
    }

    const incompleteResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith(f.prefix + "/project-update-assessments") &&
        response.request().method() === "POST",
    );
    await panel.getByRole("button", { name: "Assess project", exact: true }).click();
    const incompleteResponseValue = await incompleteResponse;
    expect(incompleteResponseValue.status()).toBe(201);
    return incompleteResponseValue.json();
  })();
  expect(incomplete.preview.project).toMatchObject({
    code: f.payload.code,
    name: f.payload.name,
  });
  expect(incomplete.completeness).toMatchObject({
    state: "INCOMPLETE",
    confirmedCount: 1,
    requiredCount: 2,
  });
  expect(incomplete.freshness).toMatchObject({
    state: "STALE",
    sourceDateField: "project.createdAt",
  });
  expect(incomplete.obligation.id).not.toBe(firstObligationId);
  expect(incomplete.preview.requiredFacts).toContainEqual(
    expect.objectContaining({
      factType: "project.schedule",
      label: "Next milestone",
      state: "MISSING",
      reasonCodes: ["NO_CANONICAL_VALUE"],
    }),
  );
  expect(JSON.stringify(incomplete.preview)).not.toContain("First synthetic forecast");

  await open(page, f.payload.name, "1");
  const persisted = page.getByRole("region", {
    name: "Project update freshness and completeness",
    exact: true,
  });
  await expect(persisted).toContainText("Saved request preview · Draft");
  await expect(persisted).toContainText(`Project ${f.payload.code}: ${f.payload.name}.`);
  await expect(persisted).toContainText(observedAt);
  await expect(persisted).toContainText("Next milestone: MISSING");
  await expect(persisted).toContainText("NO_CANONICAL_VALUE");
  await expect(persisted).toContainText("First synthetic forecast");
  const saved = await (
    await f.api(
      "pmo-portfolio",
      f.prefix + "/project-update-assessments/latest",
    )
  ).json();
  expect(saved.preview.id).toBe(incomplete.preview.id);

  const historyAfter = await (
    await f.api("pmo-portfolio", f.prefix + "/facts/" + f.factType + "/history")
  ).json();
  expect(historyAfter.entries.map((entry: { id: string }) => entry.id)).toEqual(
    historyBefore.entries.map((entry: { id: string }) => entry.id),
  );

  const authorizedSchedule = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-schedule-preview",
  );
  expect(authorizedSchedule.status()).toBe(200);

  const accessPath = f.prefix + "/fact-sources/" + statement.entry.sourceId + "/access";
  const currentAccess = await (await f.api("pmo-portfolio", accessPath)).json();
  const revoked = await f.api("pmo-portfolio", accessPath, "POST", {
    projectId: f.projectId,
    sourceId: statement.entry.sourceId,
    expectedRevision: currentAccess.revision,
    state: "REVOKED",
    readers: [],
  });
  expect(revoked.status()).toBe(200);
  const protectedLatest = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-assessments/latest",
  );
  expect(protectedLatest.status()).toBe(200);
  const protectedView = await protectedLatest.json();
  expect(protectedView.knownPosition).toEqual([]);
  expect(protectedView.preview.evidence).toEqual([]);
  expect(JSON.stringify(protectedView)).not.toContain("First synthetic forecast");
  const deniedSchedule = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-schedule-preview",
  );
  expect(deniedSchedule.status()).toBe(404);
});

test("E2E-ADM-002: an administrator previews revision-pinned reminders without dispatch", async ({
  page,
  request,
}) => {
  const f = await fixture(request, null);
  const responsibleOwner = "synthetic-owner-4";
  const projectManager = "synthetic-owner-1";
  const nonManager = "synthetic-owner-2";
  const teamLead = "synthetic-owner-3";
  const policyPath = f.prefix + "/project-update-policy";
  const change = {
    expectedRevision: 0,
    freshnessWindowSeconds: 1,
    timeZone: "Asia/Kolkata",
    requiredFacts: [{ factType: "project.status", label: "Current status" }],
    responsibleSubject: responsibleOwner,
    scheduledScanEnabled: false,
    reminderBusinessDayOffsets: [1, 2],
    escalationAfterBusinessDays: 3,
    escalationRecipientSubject: projectManager,
    quietHoursStartLocal: "22:00",
    quietHoursEndLocal: "07:00",
  };

  const missingGrant = await f.api("pmo-portfolio", policyPath, "POST", change);
  expect(missingGrant.status()).toBe(404);
  const deniedPolicy = await f.api("pmo-portfolio", policyPath);
  expect(await deniedPolicy.json()).toBeNull();

  const nonManagerGrant = await f.api("pmo-portfolio", "/access-grants", "POST", {
    subject: nonManager,
    role: "project_manager",
    scopeType: "project",
    scopeId: f.projectId,
  });
  expect(nonManagerGrant.status()).toBe(204);
  const nonManagerPolicy = await f.api("pmo-portfolio", policyPath, "POST", {
    ...change,
    escalationRecipientSubject: nonManager,
  });
  expect(nonManagerPolicy.status()).toBe(400);

  const managerGrant = await f.api("pmo-portfolio", "/access-grants", "POST", {
    subject: projectManager,
    role: "project_manager",
    scopeType: "project",
    scopeId: f.projectId,
  });
  expect(managerGrant.status()).toBe(204);
  const leadEscalation = { afterBusinessDays: 5, recipientSubject: teamLead };
  expect((await f.api("pmo-portfolio", policyPath, "POST", { ...change, leadEscalation })).status()).toBe(404);
  expect((await f.api("pmo-portfolio", "/access-grants", "POST", {
    subject: teamLead, role: "team_lead", scopeType: "project", scopeId: f.projectId,
  })).status()).toBe(204);
  for (const timeZone of ["+01:00", "\u221201:00", "Mars/Olympus"]) {
    expect((await f.api("pmo-portfolio", policyPath, "POST", { ...change, leadEscalation, timeZone })).status()).toBe(400);
  }
  expect(await (await f.api("pmo-portfolio", policyPath)).json()).toBeNull();

  await open(page, f.payload.name, "");
  const panel = page.getByRole("region", {
    name: "Project update freshness and completeness",
    exact: true,
  });
  await panel.getByText("Reporting policy · PMO administration", { exact: true }).click();
  await page.getByLabel("Freshness window (seconds)", { exact: true }).fill("1");
  const timeZone = panel.getByLabel("Project time zone (IANA)", { exact: true });
  await timeZone.fill("+01:00");
  await page.getByLabel("Responsible owner subject", { exact: true }).fill(responsibleOwner);
  await panel.getByLabel(/^Required facts/).fill("project.status | Current status");
  await page.getByLabel("Reminder offsets (business days, comma separated)", { exact: true }).fill("1, 2");
  await page.getByLabel("Escalation after (business days; 0 disables)", { exact: true }).fill("3");
  await page.getByLabel("Escalation recipient subject", { exact: true }).fill(projectManager);
  await page.getByLabel("Team-lead escalation after (business days, 0 disables)", { exact: true }).fill("5");
  await page.getByLabel("Team-lead escalation recipient subject", { exact: true }).fill(teamLead);
  const channels = panel.getByRole("group", { name: "Email notifications by stage" });
  await channels.getByLabel("Reminder after 2 business days", { exact: true }).check();
  await channels.getByLabel("PM escalation", { exact: true }).check();
  await page.getByLabel("Quiet hours start (project local time)", { exact: true }).fill("22:00");
  await page.getByLabel("Quiet hours end (project local time)", { exact: true }).fill("07:00");
  const save = panel.getByRole("button", { name: "Save policy revision", exact: true });
  await save.click();
  await expect(panel).toContainText("Enter a named IANA time zone, such as Asia/Kolkata or UTC.");
  expect(await (await f.api("pmo-portfolio", policyPath)).json()).toBeNull();
  await timeZone.fill("Asia/Kolkata");
  await save.click();
  await expect(panel).toContainText("Reporting policy saved as an immutable revision.");

  await page.waitForTimeout(1200);
  const assessmentResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith(f.prefix + "/project-update-assessments") &&
      response.request().method() === "POST",
  );
  await panel.getByRole("button", { name: "Assess project", exact: true }).click();
  const assessmentResult = await assessmentResponse;
  expect(assessmentResult.status()).toBe(201);
  const assessment = await assessmentResult.json();
  expect(assessment.freshness).toMatchObject({
    state: "STALE",
    sourceDateField: "project.createdAt",
  });
  expect(assessment.obligation.state).toBe("OPEN");

  const scheduleResponse = page.waitForResponse((response) =>
    response.url().endsWith(f.prefix + "/project-update-schedule-preview"),
  );
  await panel.getByRole("button", { name: "Preview reminder schedule", exact: true }).click();
  const scheduleHttpResponse = await scheduleResponse;
  expect(scheduleHttpResponse.status()).toBe(200);
  const schedule = await scheduleHttpResponse.json();
  expect(schedule).toMatchObject({
    assessmentId: expect.any(String),
    assessmentPolicyRevision: assessment.policy.revision,
    policyRevision: assessment.policy.revision,
    asOf: assessment.assessedAt,
    timeZone: "Asia/Kolkata",
    sourceDateField: "project.createdAt",
    sourceTimeBasis: "PROJECT_CREATED_AT",
    logicalDueAt: assessment.obligation.dueAt,
  });
  expect(schedule.events.map(({ offsetBusinessDays, channel }: { offsetBusinessDays: number; channel: string }) =>
    [offsetBusinessDays, channel])).toEqual([
    [0, "IN_APP"], [1, "IN_APP"], [2, "EMAIL"], [3, "EMAIL"], [5, "IN_APP"], [5, "IN_APP"], [5, "IN_APP"],
  ]);
  expect(Date.parse(schedule.requestEligibleAt)).toBeGreaterThanOrEqual(
    Date.parse(schedule.logicalDueAt),
  );
  expect(schedule.events.map(({ kind, offsetBusinessDays, recipientSubject }: {
    kind: string; offsetBusinessDays: number; recipientSubject: string;
  }) => [kind, offsetBusinessDays, recipientSubject])).toEqual([
    ["REQUEST", 0, responsibleOwner],
    ["REMINDER", 1, responsibleOwner],
    ["REMINDER", 2, responsibleOwner],
    ["ESCALATION", 3, projectManager],
    ["ESCALATION", 5, responsibleOwner],
    ["ESCALATION", 5, projectManager],
    ["ESCALATION", 5, teamLead],
  ]);
  await expect(panel).toContainText("This is a schedule preview only; it has not been sent or queued.");
  await expect(panel.getByRole("button", { name: /send/i })).toHaveCount(0);

  const repeated = await f.api("pmo-portfolio", f.prefix + "/project-update-schedule-preview");
  expect(repeated.status()).toBe(200);
  expect(await repeated.json()).toEqual(schedule);
  const latest = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-assessments/latest",
  );
  expect(latest.status()).toBe(200);
  expect(await latest.json()).not.toHaveProperty("schedule");

  const changed = await f.api("pmo-portfolio", policyPath, "POST", {
    ...change,
    expectedRevision: 1,
    reminderBusinessDayOffsets: [],
    leadEscalation: null,
  });
  expect(changed.status()).toBe(200);
  expect(await changed.json()).not.toHaveProperty("leadEscalation");
  const staleRevisionPreview = await f.api(
    "pmo-portfolio",
    f.prefix + "/project-update-schedule-preview",
  );
  expect(staleRevisionPreview.status()).toBe(409);
});

async function fixture(
  request: APIRequestContext,
  taskContext: ProjectUpdateTaskContext | null,
) {
  const tokens: Record<string, string> = {};
  for (const persona of ["pmo-portfolio", "operator"]) {
    const response = await request.post("/api/auth/development", {
      data: { persona },
    });
    expect(response.status()).toBe(200);
    tokens[persona] = (await response.json()).token;
  }
  async function api(persona: string, path: string, method = "GET", data?: unknown) {
    return request.fetch("/api" + path, {
      method,
      headers: { Authorization: "Bearer " + tokens[persona] },
      ...(data === undefined ? {} : { data }),
    });
  }
  expect(
    (
      await api("operator", "/access-grants", "POST", {
        subject: "pmo-portfolio",
        role: "pmo_admin",
        scopeType: "portfolio",
        scopeId: portfolioId,
      })
    ).status(),
  ).toBe(204);
  const payload = {
    ...canonicalFixture(portfolioId),
    code: "UPD-" + randomUUID().slice(0, 12),
    name: "Synthetic update " + randomUUID().slice(0, 8),
  };
  const created = await api("pmo-portfolio", "/projects", "POST", payload);
  expect(created.status()).toBe(201);
  const project = await created.json();
  const projectId = project.id;
  const prefix = "/projects/" + projectId;
  const factType = "project.forecast";
  const effectiveAt = new Date(Date.now() - 3600000).toISOString();
  const statementValue = "First synthetic forecast";
  async function append() {
    const response = await api("pmo-portfolio", prefix + "/fact-statements", "POST", {
      projectId,
      factType,
      expectedRevision: 0,
      idempotencyKey: randomUUID(),
      value: { type: "text", value: statementValue },
      originalStatement: statementValue,
      effectiveAt,
      validUntil: null,
    });
    expect(response.status()).toBe(201);
    return response.json();
  }
  async function share(sourceId: string) {
    const path = prefix + "/fact-sources/" + sourceId + "/access";
    const current = await api("pmo-portfolio", path);
    expect(current.status()).toBe(200);
    const access = await current.json();
    const response = await api("pmo-portfolio", path, "POST", {
      projectId,
      sourceId,
      expectedRevision: access.revision,
      state: "AVAILABLE",
      readers: [
        "pmo-portfolio",
        ...(taskContext ? [taskContext.serviceSubject] : []),
      ],
    });
    expect(response.status()).toBe(200);
  }
  return {
    api,
    payload,
    projectId,
    prefix,
    factType,
    effectiveAt,
    append,
    share,
    taskContext,
  };
}

async function runScheduledProjectUpdateScan(
  request: APIRequestContext,
  context: ProjectUpdateTaskContext,
) {
  const path = "/internal/project-updates/scan";
  const body = Buffer.from("{}", "utf8");
  const headers = signConnectorTaskRequest({
    method: "POST",
    path,
    body,
    keyRing: context.keyRing,
  });
  return request.post(new URL(path, context.internalApiUrl).toString(), {
    data: body,
    headers: { "content-type": "application/json", ...headers },
  });
}

async function open(page: Page, name: string, expectedFreshness: string) {
  await page.goto("/");
  await page.getByRole("button", { name: /^PMO administrator / }).click();
  // Wait for the original policy response and the form's hydrated state.
  const policyLoaded = page.waitForResponse(
    (response) =>
      response.request().method() === "GET" &&
      /^\/api\/projects\/[0-9a-f-]+\/project-update-policy$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await page.getByRole("button", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { name: "Project evidence", exact: true })).toBeVisible();
  const policyResponse = await policyLoaded;
  expect(policyResponse.status()).toBe(200);
  const panel = page.getByRole("region", { name: "Project update freshness and completeness", exact: true });
  const summary = panel.getByText("Reporting policy · PMO administration", { exact: true });
  await summary.click();
  await expect(panel.getByLabel("Freshness window (seconds)", { exact: true })).toBeEnabled();
  await expect(panel.getByLabel("Freshness window (seconds)", { exact: true })).toHaveValue(expectedFreshness);
  await summary.click();
}
