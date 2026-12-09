// EXEC-015 Stage 2b; AC-UPD-007, FR-UPD-010, FR-ESC-006, NFR-REL-002 / NFR-SEC-001.
import { afterAll, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseConnectorRuntimeRepository, DatabaseProjectRepository } from "../packages/data/dist/index.js";
import {
  createDatabase, DatabaseCanonicalProjectRepository, DatabaseProjectUpdateRepository,
  DatabaseProjectFactRepository, DatabaseAuthorityRepository, DatabaseReplyProviderSelection, DatabaseOutboundShadow,
} from "../packages/data/dist/index.js";
import type { DatabaseProjectUpdateRepository as ProjectUpdateRepositorySource } from "../packages/data/src/project-updates.js";
import { CredentialKeyRingVault, loadConfig, loadReplyProviderCatalog } from "../packages/platform/dist/index.js";
import { atlasApprovalProjectCode, atlasCommentAuditEvents, atlasCommentTemplate, jiraCommentDecisionEvent, planProjectUpdateRecipientStage,
  type Actor, type CapturedReplyInterpreter, type ProjectUpdateZoneConfiguration } from "../packages/domain/src/index.js";
import { replyInterpretationAuditEvents } from "../packages/domain/src/project-workflow-audit.js";
import { createApp } from "../apps/api/dist/app.js";
import { installConnectorRoutes } from "../apps/api/dist/connector-routes.js";
import { canonicalFixture } from "../scripts/acceptance/canonical-projects.mjs";
import { seedEscalationHistory } from "../scripts/acceptance/escalation-history.mjs";
const url = process.env.PDAA_DATABASE_URL!;
if (!url || process.env.NODE_ENV === "production" || process.env.DATA_MODE !== "synthetic" ||
    !["localhost", "127.0.0.1"].includes(new URL(url).hostname) || !/^\/pdaa_test_[0-9]+$/.test(new URL(url).pathname))
  throw new Error("Engagement checks require an isolated synthetic database");
const db = createDatabase(url);
afterAll(async () => { await db.$disconnect(); });

// Birth-only synthetic timestamps: real append/creation transactions, triggers,
// receipts, authorization and immutable history remain in place.
function birthDatabase(createdAt?: Date, observedAt?: Date) {
  return {
    $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
      db.$transaction(async (tx) => operation(new Proxy(tx, { get(target, key) {
        if (key === "canonicalProject" && createdAt) return new Proxy(target.canonicalProject, { get(delegate, method) {
          if (method === "create") return (args: Parameters<typeof delegate.create>[0]) =>
            delegate.create({ ...args, data: { ...args.data, createdAt } });
          const value = Reflect.get(delegate, method);
          return typeof value === "function" ? value.bind(delegate) : value;
        } });
        if (key === "factEvidence" && observedAt) return new Proxy(target.factEvidence, { get(delegate, method) {
          if (method === "create") return (args: Parameters<typeof delegate.create>[0]) =>
            delegate.create({ ...args, data: { ...args.data, observedAt } });
          const value = Reflect.get(delegate, method);
          return typeof value === "function" ? value.bind(delegate) : value;
        } });
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } })), options as never),
  };
}
const apiDatabase = {
  $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
    db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
      return operation(tx);
    }, options as never),
  $queryRaw: (...args: Parameters<typeof db.$queryRaw>) => apiDatabase.$transaction(
    (tx) => (tx as typeof db).$queryRaw(...args), undefined),
};
async function fixture(options: { service?: string; recentProject?: boolean; atlasApproval?: boolean } = {}) {
  const now = (await db.$queryRawUnsafe<{ now: Date }[]>(
    "SELECT date_trunc('milliseconds',clock_timestamp()) AS now"))[0].now;
  const previousMonday = new Date(now);
  previousMonday.setUTCHours(12, 0, 0, 0);
  previousMonday.setUTCDate(previousMonday.getUTCDate() - (previousMonday.getUTCDay() + 6) % 7 - 7);
  const createdAt = options.recentProject ? new Date(now.getTime() - 600000) : previousMonday;
  const customerId = process.env.CUSTOMER_ID!;
  const portfolioId = randomUUID();
  const admin: Actor = { customerId, subject: "engagement-pmo-" + randomUUID(), roles: ["pmo_admin"] };
  const service = options.service ?? "engagement-service-" + randomUUID();
  await db.portfolio.create({ data: { id: portfolioId, customerId, name: "Synthetic engagement processing" } });
  await db.accessGrant.create({ data: { customerId, subject: admin.subject,
    scopeType: "portfolio", scopeId: portfolioId, role: "pmo_admin" } });
  const canonical = canonicalFixture(portfolioId);
  if (options.atlasApproval) canonical.code = atlasApprovalProjectCode;
  const project = await new DatabaseCanonicalProjectRepository(birthDatabase(createdAt) as never)
    .createProject(admin, canonical, randomUUID());
  for (const [subject, role] of [["synthetic-owner-4", "contributor"], ["synthetic-owner-1", "project_manager"]])
    await db.accessGrant.create({ data: { customerId, subject, scopeType: "project", scopeId: project.id, role } });
  const zones = { customerId, customerTimeZone: "UTC", recipientTimeZones: [] };
  const updates = new DatabaseProjectUpdateRepository(db, service, zones);
  const change = { expectedRevision: 0, freshnessWindowSeconds: 3600, timeZone: "UTC",
    requiredFacts: [{ factType: "project.status", label: "Current status" }, { factType: "project.forecast", label: "Current forecast" }],
    responsibleSubject: "synthetic-owner-4", scheduledScanEnabled: true,
    reminderBusinessDayOffsets: [20, 21], escalationAfterBusinessDays: 22,
    escalationRecipientSubject: "synthetic-owner-1", quietHoursStartLocal: null, quietHoursEndLocal: null };
  await updates.setPolicy(admin, project.id, change, randomUUID());
  const activate = () => updates.activateEngagement(admin, project.id, 1, randomUUID());
  const facts = new DatabaseProjectFactRepository(db);
  const authority = new DatabaseAuthorityRepository(db);
  const append = async (factType: string, observedAt?: Date, validityDurationMs = 31536000000) => {
    const fact = await db.projectFact.findFirst({ where: { customerId, projectId: project.id, factType } });
    const writer = observedAt ? new DatabaseProjectFactRepository(birthDatabase(undefined, observedAt) as never) : facts;
    const result = await writer.appendHumanStatement(admin, {
      projectId: project.id, factType, expectedRevision: fact?.revision ?? 0, idempotencyKey: randomUUID(),
      effectiveAt: (observedAt ?? now).toISOString(), value: { type: "text", value: "Private synthetic value" },
      originalStatement: "Private synthetic statement",
    }, { correlationId: randomUUID() });
    await facts.setSourceAccess(admin, { projectId: project.id, sourceId: result.entry.sourceId,
      expectedRevision: result.entry.sourceAccessRevision, state: "AVAILABLE",
      readers: [admin.subject, service] }, { correlationId: randomUUID() });
    if (!fact) await authority.appendPolicy(admin, { projectId: project.id, factType,
      expectedRevision: 0, idempotencyKey: randomUUID(), effectiveAt: "2026-01-01T00:00:00.000Z",
      definition: { tiers: [{ selectors: [{ sourceType: "human_statement", instanceId: null,
        requiredApproval: "NOT_REQUIRED", validity: { basis: "observedAt", durationMs: validityDurationMs } }] }],
        conflictBehavior: "REQUEST_RECONCILIATION" },
    }, { correlationId: randomUUID() });
    return result;
  };
  const retryEligible = () => db.projectUpdatePolicy.updateMany({ where: { customerId, projectId: project.id },
    data: { engagementProcessNextEligibleAt: null } });
  return { admin, service, zones, projectId: project.id, updates, activate, append, facts, change, now, retryEligible };
}

async function captureFixture(atlasApproval = false) {
  const f = await fixture({ atlasApproval });
  await db.$executeRawUnsafe('INSERT INTO public."ProjectUpdateIssuanceGate"("customerId") VALUES($1::uuid) ON CONFLICT DO NOTHING', f.admin.customerId);
  const gate = await db.projectUpdateIssuanceGate.findUniqueOrThrow({ where: { customerId: f.admin.customerId } });
  if (!gate.issuanceEnabled) {
  const audit = await db.auditEvent.create({ data: { customerId: f.admin.customerId, actor: f.admin.subject,
    event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { fixture: "capture integration" } } });
  await db.$executeRaw`
    UPDATE public."ProjectUpdateIssuanceGate"
    SET "issuanceEnabled"=true, revision=revision+1, "changedAt"=date_trunc('milliseconds',clock_timestamp()),
      "auditEventId"=${audit.id}::uuid
    WHERE "customerId"=${f.admin.customerId}::uuid AND revision=${gate.revision}
  `;
  }
  const configuration = { customerId: f.admin.customerId, mode: "CAPTURE", invitationLifetimeSeconds: 3600,
    contentRetentionSeconds: 86400, issuanceEpoch: gate.issuanceEpoch, responseReviewerSubjects: [f.admin.subject] };
  const owner: Actor = { customerId: f.admin.customerId, subject: "synthetic-owner-4", roles: ["contributor"] };
  const capture = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration }), atlasApproval);
  return { ...f, capture, owner, configuration };
}

function useBusinessDayCalendar(updates: DatabaseProjectUpdateRepository) {
  const repository = updates as unknown as {
    notificationCalendar: ProjectUpdateRepositorySource["notificationCalendar"];
  };
  const plan = repository.notificationCalendar.bind(repository);
  // Use a Monday for the calendar check only. Claims, captures and audit
  // records still use PostgreSQL's live clock.
  const planOnMonday: typeof plan = (stage, policy) => plan(stage, policy, "2026-11-30T12:00:00.000Z");
  return vi.spyOn(repository, "notificationCalendar").mockImplementation(planOnMonday);
}

async function processOnBusinessDay(updates: DatabaseProjectUpdateRepository) {
  const calendar = useBusinessDayCalendar(updates);
  try {
    return await updates.processEngagements(1);
  } finally {
    calendar.mockRestore();
  }
}

it("AC-UPD-003 / FR-UPD-006: capture commits a complete request, raw retry/correction stay unconfirmed, revocation denies replay", async () => {
  const f = await captureFixture();
  const activation = await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID());
  expect(activation?.mode).toBe("CAPTURE");
  expect(await f.capture.processEngagements(1)).toBe(1);
  const history = await f.capture.captureHistory(f.owner, f.projectId);
  const weekend = [0, 6].includes(new Date().getUTCDay());
  if (weekend) {
    expect(history.entries).toEqual([]);
    expect(await db.projectUpdateOutbox.count({ where: { customerId: f.admin.customerId, projectId: f.projectId, state: "READY" } })).toBeGreaterThan(0);
    return;
  }
  expect(history.entries).toHaveLength(1);
  expect(history.entries[0]?.recipientPath).toMatch(/^\/update-requests\//);
  const locator = history.entries[0]!.recipientPath!.split("/").at(-1)!;
  const view = await f.capture.invitation(f.owner, locator);
  expect(view.body).toContain("No Jira change");
  const before = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation!.engagementId } });
  const command = { text: "<script>untrusted reply</script> Forecast remains unconfirmed.", idempotencyKey: randomUUID() };
  const receipt = await f.capture.submitResponse(f.owner, locator, command, randomUUID());
  expect(receipt.state).toBe("UNCONFIRMED");
  expect(await f.capture.submitResponse(f.owner, locator, command, randomUUID())).toEqual(receipt);
  await expect(f.capture.submitResponse(f.owner, locator, { ...command, text: "Changed payload" }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  const correction = await f.capture.submitResponse(f.owner, locator,
    { text: "Corrected unconfirmed reply", idempotencyKey: randomUUID(), correctsResponseId: receipt.responseId }, randomUUID());
  expect(correction.responseId).not.toBe(receipt.responseId);
  expect((await f.capture.invitation(f.owner, locator)).responses).toHaveLength(2);
  const after = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation!.engagementId } });
  expect(after.sourceSatisfiedFactTypes).toEqual(before.sourceSatisfiedFactTypes);
  expect(after.generation).toBe(before.generation);
  expect(await db.projectUpdateOutbox.count({ where: { customerId: f.admin.customerId, projectId: f.projectId, state: "READY" } })).toBe(4);
  await expect(f.capture.invitation({ ...f.owner, subject: "other" }, locator)).rejects.toMatchObject({ code: "DENIED" });
  await db.accessGrant.deleteMany({ where: { customerId: f.admin.customerId, subject: f.owner.subject, scopeId: f.projectId } });
  await expect(f.capture.submitResponse(f.owner, locator, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
});

it.each(["ACCEPTED", "UNKNOWN", "RETRYABLE"] as const)("TR-MSG-001: the engagement worker settles a single email handoff (%s)", async (outcome) => {
  const f = await captureFixture();
  const { admin, owner, projectId } = f;
  const scope = { customerId: admin.customerId, projectId };
  const send = vi.fn(async ({ outboxId, recipientSubject, locator }: {
    outboxId: string; recipientSubject: string; locator: string;
  }) => {
    expect(recipientSubject).toBe(owner.subject);
    expect(await db.projectUpdateOutbox.findUniqueOrThrow({ where: { id: outboxId } })).toMatchObject({
      ...scope, state: "HANDED_OFF", claimGeneration: 1, handoffAt: expect.any(Date),
    });
    expect(await db.projectUpdateInvitation.findFirstOrThrow({ where: { ...scope, locator } }))
      .toMatchObject({ recipientSubject });
    return outcome;
  });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), false, undefined, undefined, null, undefined,
    { hasRecipient: (subject) => subject === owner.subject, send });
  await updates.setPolicy(admin, projectId, { ...f.change, expectedRevision: 1, emailStages: ["REQUEST"] }, randomUUID());
  const active = (await updates.activateEngagement(admin, projectId, 2, randomUUID()))!;
  const request = await db.projectUpdateStage.findFirstOrThrow({ where: { engagementId: active.engagementId, kind: "REQUEST" } });
  expect(request.mode).toBe("EMAIL");
  expect(await processOnBusinessDay(updates)).toBe(1);
  expect(send).toHaveBeenCalledOnce();
  const [{ locator, outboxId }] = send.mock.calls[0]!;
  const state = outcome === "ACCEPTED" ? "SENT" : outcome === "RETRYABLE" ? "READY" : "UNKNOWN";
  const reason = state === "SENT" ? null : state === "READY" ? "EMAIL_RETRY" : "HANDOFF_UNCERTAIN";
  expect(await db.projectUpdateOutbox.findUniqueOrThrow({ where: { id: outboxId } })).toMatchObject({
    state, claimGeneration: 1, reason,
  });
  const history = await db.projectUpdateDispatchAttempt.findMany({ where: { ...scope, outboxId } });
  expect(history.map(({ event }) => event).sort()).toEqual(
    ["ENQUEUED", "CLAIMED", "HANDED_OFF", state === "READY" ? "RELEASED" : state].sort());
  const audit = await updates.projectWorkflowAudit(admin, projectId, {
    event: state === "SENT" ? "project_update.stage.sent"
      : state === "READY" ? "project_update.stage.retry_scheduled" : "project_update.stage.handoff_unverified",
  });
  expect(audit.entries).toContainEqual(expect.objectContaining({ emailHandoff: {
    outboxId, outcome, ...(state === "READY" && { retryAt: expect.any(String) }),
  } }));
  const view = await updates.invitation(owner, locator);
  const response = await updates.submitResponse(owner, locator,
    { text: "Synthetic reply after the email handoff.", idempotencyKey: randomUUID() }, randomUUID());
  expect(response).toMatchObject({ requestId: view.requestId, state: "UNCONFIRMED" });
  await f.retryEligible();
  expect(await processOnBusinessDay(updates)).toBe(0);
  expect(send).toHaveBeenCalledOnce();
});

it.each(["PENDING", "TERMINAL"] as const)(
  "TR-MSG-001: automatic replanning preserves the email approval epoch until PMO approval (%s)", async (state) => {
  const f = await captureFixture();
  const { admin, owner, projectId, configuration } = f;
  const { customerId } = admin;
  const send = vi.fn(async () => "ACCEPTED" as const);
  const mail = { hasRecipient: (subject: string) => subject === owner.subject, send };
  const repository = (zones: ProjectUpdateZoneConfiguration = f.zones) => new DatabaseProjectUpdateRepository(
    apiDatabase as never, f.service, zones, () => ({ globalShadowMode: "false", configuration }), false,
    undefined, undefined, null, undefined, mail);
  const updates = repository();
  const policy = { ...f.change, emailStages: ["REQUEST"],
    ...(state === "TERMINAL" && { reminderBusinessDayOffsets: [], escalationAfterBusinessDays: 0, escalationRecipientSubject: null }) };
  await updates.setPolicy(admin, projectId, { ...policy, expectedRevision: 1 }, randomUUID());
  const active = (await updates.activateEngagement(admin, projectId, 2, randomUUID()))!;
  const initial = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: active.engagementId } });
  const earlierSends = state === "TERMINAL" ? 1 : 0;
  if (state === "TERMINAL") {
    expect(await processOnBusinessDay(updates)).toBe(1);
    expect(await outbox(initial.id)).toMatchObject([{ state: "SENT" }]);
  }
  const previous = configuration.issuanceEpoch;
  const next = randomUUID();
  for (const enabled of [false, true]) {
    const audit = await db.auditEvent.create({ data: { customerId, actor: "synthetic-operator",
      event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { enabled } } });
    const expectedEpoch = enabled ? next : previous;
    expect(await db.$executeRaw`
      UPDATE public."ProjectUpdateIssuanceGate" SET "issuanceEnabled"=${enabled},"issuanceEpoch"=${next}::uuid,
        revision=revision+1,"changedAt"=date_trunc('milliseconds',clock_timestamp()),"auditEventId"=${audit.id}::uuid
      WHERE "customerId"=${customerId}::uuid AND "issuanceEpoch"=${expectedEpoch}::uuid`).toBe(1);
  }
  configuration.issuanceEpoch = next;
  const replanned = repository({ ...f.zones, recipientTimeZones: [{ subject: owner.subject, timeZone: "Asia/Kolkata" }] });
  if (state === "TERMINAL")
    await replanned.setPolicy(admin, projectId, { ...policy, expectedRevision: 2 }, randomUUID());
  const reassessed = await replanned.assess(admin, projectId, randomUUID());
  const current = await db.projectUpdateEngagement.findFirstOrThrow({ where: {
    customerId, projectId, obligationId: reassessed.obligation!.id, state: "ACTIVE",
  } });
  expect(current.generation).toBe(state === "TERMINAL" ? 1 : initial.generation + 1);
  const request = await db.projectUpdateStage.findFirstOrThrow({ where: {
    engagementId: current.id, generation: current.generation, kind: "REQUEST",
  } });
  const birth = await db.auditEvent.findUniqueOrThrow({ where: { id: request.auditEventId } });
  expect(birth.detail).toMatchObject({ captureIssuanceEpoch: previous });
  await f.retryEligible();
  expect(await processOnBusinessDay(replanned)).toBe(1);
  expect(send).toHaveBeenCalledTimes(earlierSends);
  expect(await db.projectUpdateOutbox.findFirstOrThrow({ where: { stageId: request.id } }))
    .toMatchObject({ state: "READY", reason: "EMAIL_GATE_CLOSED" });
  await replanned.beginCaptureGeneration(admin, projectId, {
    expectedEngagementGeneration: current.generation, expectedPolicyRevision: current.policyRevision,
  }, randomUUID());
  await f.retryEligible();
  expect(await processOnBusinessDay(replanned)).toBe(1);
  expect(send).toHaveBeenCalledTimes(earlierSends + 1);
});

it("AC-APP-002 / AC-APP-003 / AC-APP-006: only the assigned PM can approve the exact Jira comment revision", async () => {
  const f = await captureFixture();
  const { admin, owner, projectId } = f;
  const pm: Actor = { customerId: admin.customerId, subject: f.change.escalationRecipientSubject, roles: ["project_manager"] };
  const base = {
    sourceId: randomUUID(), recordId: randomUUID(), revisionId: randomUUID(),
    externalRecordId: "95001",
    revision: "2026-11-29T01:22:34.000Z", currentStatus: "To Do", origin: "https://tenant.atlassian.net",
    sourceHash: "a".repeat(64), availableUntil: new Date(f.now.getTime() + 3600000),
    configRevision: 1, mappingRevision: 1,
  };
  const readJiraCommentBase = vi.fn(async () => base);
  let globalShadowMode = "false";
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode, configuration: f.configuration }), false, undefined, { readJiraCommentBase });
  await updates.activateEngagement(admin, projectId, 1, randomUUID());
  expect(await processOnBusinessDay(updates)).toBe(1);
  const request = (await updates.captureHistory(owner, projectId)).entries[0]!;
  const locator = request.recipientPath!.split("/").at(-1)!;
  const original = "Raw working notes with a private detail.";
  const { responseId, receivedAt } = await updates.submitResponse(owner, locator, { text: original, idempotencyKey: randomUUID() }, randomUUID());
  const status = "Integration testing is blocked.";
  const confirmation = await updates.confirmCapturedStatus(admin, projectId,
    { requestId: request.requestId, responseId, expectedRevision: 0, status }, randomUUID());
  globalShadowMode = "true";
  const target = { issueKey: "SAFE-77", factType: "project.status" };
  await expect(updates.jiraCommentReview(owner, projectId, target)).rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.jiraCommentReview(pm, projectId, target)).resolves.toBeNull();
  expect(readJiraCommentBase).not.toHaveBeenCalled();
  const fact = await db.projectFactVersion.findFirstOrThrow({
    where: { customerId: admin.customerId, projectId, fact: { factType: "project.status" } },
  });
  const access = await f.facts.getSourceAccess(admin, { projectId, sourceId: fact.sourceId });
  await f.facts.setSourceAccess(admin, { projectId, sourceId: fact.sourceId, expectedRevision: access!.revision, state: "AVAILABLE",
    readers: [admin.subject, pm.subject] }, { correlationId: randomUUID() });
  readJiraCommentBase.mockRejectedValueOnce({ code: "55P03" });
  await expect(updates.jiraCommentReview(pm, projectId, target)).rejects.toMatchObject({ code: "CONFLICT" });
  const first = (await updates.jiraCommentReview(pm, projectId, target))!;
  expect(first).toMatchObject({ ...target, currentStatus: "To Do", proposedComment: `Confirmed project status: ${status}`,
    approvalPolicy: { riskClass: "MATERIAL", approvalClass: "PROJECT_MANAGER" },
    confirmationId: confirmation.receiptId, evidenceId: fact.evidenceId, approver: pm.subject, responseId, decision: null });
  expect(JSON.stringify(first)).not.toContain(original);
  const command = { ...target, comparisonDigest: first.comparisonDigest, decision: "APPROVED" };
  readJiraCommentBase.mockResolvedValue({ ...base, revision: "2026-11-29T01:45:00.000Z", revisionId: randomUUID(),
    currentStatus: "In Progress", sourceHash: "b".repeat(64) });
  await expect(updates.decideJiraCommentReview(pm, projectId, command, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  const refreshed = (await updates.jiraCommentReview(pm, projectId, target))!;
  expect(refreshed.currentStatus).toBe("In Progress");
  expect(refreshed.datedComment?.text).toBe(`${refreshed.proposedComment}\nOwner reply received: ${receivedAt.slice(0, 10)} (UTC).`);
  const refreshedCommand = { ...command, comparisonDigest: refreshed.comparisonDigest };
  const updated = { ...refreshedCommand, editedCommentDigest: refreshed.datedComment!.payloadDigest,
    reason: "SOURCE_EVIDENCE" };
  await expect(updates.decideJiraCommentReview(owner, projectId, updated, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.decideJiraCommentReview(pm, projectId, { ...updated, reason: original }, randomUUID()))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(updates.decideJiraCommentReview(pm, projectId, { ...updated, editedCommentDigest: first.datedComment!.payloadDigest }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const approvalRequest = randomUUID();
  const approved = await updates.decideJiraCommentReview(pm, projectId, updated, approvalRequest);
  expect(approved.decision).toMatchObject({ choice: "APPROVED", reason: "SOURCE_EVIDENCE" });
  expect(approved.proposedComment).toBe(refreshed.datedComment!.text);
  expect(approved.datedComment).toBeUndefined();
  await expect(updates.jiraCommentReview(pm, projectId, target)).resolves.toEqual(approved);
  await expect(updates.decideJiraCommentReview(pm, projectId, updated, randomUUID())).resolves.toEqual(approved);
  await expect(updates.decideJiraCommentReview(pm, projectId, { ...updated, reason: "COMMENT_TIMING" }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.decideJiraCommentReview(pm, projectId, refreshedCommand, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.decideJiraCommentReview(pm, projectId, { ...refreshedCommand, decision: "REJECTED" }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const audits = await db.auditEvent.findMany({ where: { customerId: admin.customerId,
    event: jiraCommentDecisionEvent, detail: { path: ["projectId"], equals: projectId } } });
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({ id: approved.decision?.id, actor: pm.subject,
    detail: { comparisonDigest: refreshed.comparisonDigest, factVersionId: fact.id, decision: "APPROVED",
      includeReplyDate: true, payloadDigest: updated.editedCommentDigest, reason: updated.reason,
      externalRecordId: base.externalRecordId } });
  expect(JSON.stringify(audits[0])).not.toContain(status);
  const newBase = { ...base, revision: "2026-11-29T02:00:00.000Z", revisionId: randomUUID(), sourceHash: "c".repeat(64) };
  readJiraCommentBase.mockResolvedValue(newBase);
  const replacement = (await updates.jiraCommentReview(pm, projectId, target))!;
  const rejection = { ...target, comparisonDigest: replacement.comparisonDigest, decision: "REJECTED",
    reason: "NEED_FOR_COMMENT" };
  const rejectionRequest = randomUUID();
  const rejected = await updates.decideJiraCommentReview(pm, projectId, rejection, rejectionRequest);
  expect(rejected.decision).toMatchObject({ choice: "REJECTED", reason: "NEED_FOR_COMMENT" });
  await expect(updates.jiraCommentReview(pm, projectId, target)).resolves.toEqual(rejected);
  readJiraCommentBase.mockResolvedValue({ ...newBase, availableUntil: new Date(0) });
  await expect(updates.jiraCommentReview(pm, projectId, target)).resolves.toBeNull();
  await expect(updates.decideJiraCommentReview(pm, projectId, rejection, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const auditSearch = { event: jiraCommentDecisionEvent, actor: pm.subject };
  const reviewAudit = await updates.projectWorkflowAudit(admin, projectId, auditSearch);
  const auditEntry = { event: jiraCommentDecisionEvent, actor: pm.subject, actorKind: "human" };
  expect(reviewAudit.entries).toHaveLength(2);
  expect(reviewAudit.entries).toEqual(expect.arrayContaining([
    { ...auditEntry, id: approved.decision!.id, occurredAt: approved.decision!.decidedAt, correlationId: approvalRequest,
      jiraDecision: { choice: "APPROVED", reason: updated.reason } },
    { ...auditEntry, id: rejected.decision!.id, occurredAt: rejected.decision!.decidedAt, correlationId: rejectionRequest,
      jiraDecision: { choice: "REJECTED", reason: rejection.reason } },
  ]));
  await expect(updates.projectWorkflowAudit(pm, projectId, auditSearch)).rejects.toMatchObject({ code: "DENIED" });
});

it("INT-PRV-002: expires opted-in AI audit events and preserves material audit", async () => {
  const { admin, projectId, updates, now } = await fixture();
  const event = replyInterpretationAuditEvents.started;
  const actor = admin.subject;
  const oldTime = new Date(now.getTime() - 7_200_000);
  const otherCustomer = randomUUID();
  await db.customer.create({ data: { id: otherCustomer, name: "AI audit retention isolation" } });
  const base = { customerId: admin.customerId, actor, event, detail: { projectId } };
  const suppliedDeadline = oldTime.getTime() + 3_600_000;
  const legacy = await db.auditEvent.create({ data: { ...base, correlationId: randomUUID(), occurredAt: oldTime,
    detail: { projectId, aiRetentionDeadlineMs: suppliedDeadline } } });
  expect(legacy.detail).toEqual({ projectId });
  const [expired, current, material, outside] = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL pdaa.ai_audit_retention_hours='1'");
    return [
      await tx.auditEvent.create({ data: { ...base, correlationId: randomUUID(), occurredAt: oldTime } }),
      await tx.auditEvent.create({ data: { ...base, correlationId: randomUUID(), occurredAt: now } }),
      await tx.auditEvent.create({ data: { ...base, event: jiraCommentDecisionEvent, correlationId: randomUUID(),
        detail: { projectId, decision: "REJECTED", aiRetentionDeadlineMs: suppliedDeadline }, occurredAt: oldTime } }),
      await tx.auditEvent.create({ data: { ...base, customerId: otherCustomer, correlationId: randomUUID(), occurredAt: oldTime } }),
    ];
  });
  expect(current.detail).toEqual({ projectId, aiRetentionDeadlineMs: now.getTime() + 3_600_000 });
  expect(material.detail).toEqual({ projectId, decision: "REJECTED" });
  const page = await updates.projectWorkflowAudit(admin, projectId, { event, actor });
  expect(page.entries.map((entry) => entry.id)).toEqual([current.id, legacy.id]);
  await expect(apiDatabase.$transaction((tx) => (tx as typeof db).auditEvent.delete({ where: { id: expired.id } }), undefined))
    .rejects.toThrow();
  const purge = (jobId: string) => db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET SESSION AUTHORIZATION "pdaa_worker"');
    try {
      const [batch] = await tx.$queryRaw<{ count: number }[]>`
        SELECT public.purge_expired_ai_audit_events(${admin.customerId}::uuid,${jobId}::text) AS count`;
      return batch?.count;
    } finally { await tx.$executeRawUnsafe("RESET SESSION AUTHORIZATION"); }
  });
  expect(await purge("2501")).toBe(1);
  expect(await purge("2502")).toBe(0);
  const retained = await db.auditEvent.findMany({ where: { id: { in: [expired.id, current.id, legacy.id, material.id, outside.id] } } });
  expect(retained.map((row) => row.id).sort()).toEqual([current.id, legacy.id, material.id, outside.id].sort());
  expect(await new DatabaseProjectRepository(db).listScheduledRetentionRuns({ ...admin, roles: ["system_admin"] }))
    .toContainEqual(expect.objectContaining({ event: "ai.activity.retention_purged", workerJobId: "2501", counts: { purgedCount: 1 } }));
});

it.each(["service-readable", "reviewer-private"] as const)("AC-EVD-006 / AC-UPD-006: records a %s status", async (visibility) => {
  const f = await captureFixture();
  const projectId = f.projectId, customerId = f.admin.customerId;
  const prior = await f.append("project.status", new Date(f.now.getTime() - 7200000));
  const shared = visibility === "service-readable";
  const reviewer: Actor = shared ? f.admin : { ...f.admin, subject: "status-reviewer-" + randomUUID() };
  if (!shared) {
    await db.accessGrant.create({ data: { customerId, subject: reviewer.subject, scopeId: projectId,
      scopeType: "project", role: "pmo_admin" } });
    f.configuration.responseReviewerSubjects.push(reviewer.subject);
  }
  const access = await f.facts.getSourceAccess(f.admin, { projectId, sourceId: prior.entry.sourceId });
  await f.facts.setSourceAccess(f.admin, { projectId, sourceId: prior.entry.sourceId,
    expectedRevision: access!.revision, state: "AVAILABLE",
    readers: [...new Set([f.admin.subject, f.owner.subject, f.service, reviewer.subject])],
  }, { correlationId: randomUUID() });
  const activation = (await f.capture.activateEngagement(f.admin, projectId, 1, randomUUID()))!;
  await f.capture.processEngagements(1);
  const ownerHistory = await f.capture.captureHistory(f.owner, projectId);
  if ([0, 6].includes(new Date().getUTCDay())) {
    expect(ownerHistory.entries).toEqual([]);
    return;
  }
  const request = ownerHistory.entries[0]!;
  expect(request.contentExpiresAt).toBe(new Date(Date.parse(request.capturedAt) +
    f.configuration.contentRetentionSeconds * 1000).toISOString());
  const locator = request.recipientPath!.split("/").at(-1)!;
  const original = "Unstructured synthetic update with a private detail.";
  const response = await f.capture.submitResponse(f.owner, locator, { text: original, idempotencyKey: randomUUID() }, randomUUID());
  const reviewed = (await f.capture.captureHistory(reviewer, projectId)).entries.find((entry) => entry.requestId === request.requestId)!;
  expect(reviewed.statusReview).toMatchObject({ state: "PENDING", responseId: response.responseId, expectedRevision: 1 });
  expect((await f.capture.captureHistory(f.owner, projectId)).entries[0]?.statusReview).toBeUndefined();
  const command = { requestId: request.requestId, responseId: response.responseId, expectedRevision: 1,
    status: "Integration testing remains blocked by API access." };
  const confirm = (actor: Actor, value: unknown = command) => f.capture.confirmCapturedStatus(actor, projectId, value, randomUUID());
  await expect(confirm(f.owner)).rejects.toMatchObject({ code: "DENIED" });
  const reviewers = f.configuration.responseReviewerSubjects;
  f.configuration.responseReviewerSubjects = [];
  try {
    await expect(confirm(reviewer)).rejects.toMatchObject({ code: "DENIED" });
    expect((await f.capture.captureHistory(reviewer, projectId)).entries[0]?.statusReview).toBeUndefined();
  } finally { f.configuration.responseReviewerSubjects = reviewers; }
  await expect(confirm(reviewer, { ...command, expectedRevision: 0 })).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.projectFactVersion.count({ where: { customerId, projectId } })).toBe(1);

  const receipt = await confirm(reviewer);
  expect(receipt).toMatchObject({ responseId: response.responseId, confirmedBy: reviewer.subject, factSatisfied: shared });
  const event = await db.auditEvent.findUniqueOrThrow({ where: { id: receipt.receiptId } });
  expect(event.actor).toBe(reviewer.subject);
  expect(receipt.confirmedAt).toBe(event.occurredAt.toISOString());
  expect(event.detail).toMatchObject({ projectId, requestId: request.requestId, responseId: response.responseId,
    factId: prior.factId, versionId: expect.any(String), evidenceId: expect.any(String) });
  const submitted = await db.projectUpdateResponse.findFirstOrThrow({
    where: { customerId, projectId, requestId: request.requestId, id: response.responseId },
  });
  expect(submitted.submittedBy).toBe(f.owner.subject);
  const retained = await db.projectUpdateResponseContent.findFirstOrThrow({
    where: { customerId, projectId, responseId: submitted.id },
  });
  expect(retained).toMatchObject({ state: "PRESENT", body: original });
  const version = await db.projectFactVersion.findFirstOrThrow({ where: { customerId, projectId, factId: prior.factId,
    revision: 2 }, include: { evidence: true } });
  expect(version).toMatchObject({ value: { type: "text", value: command.status }, provenance: "HUMAN_CONFIRMED",
    evidence: { originalStatement: command.status } });
  expect(event.detail).toMatchObject({ versionId: version.id, evidenceId: version.evidenceId });
  expect(JSON.stringify(event.detail)).not.toContain(original);
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation.engagementId } }))
    .toMatchObject({ state: "ACTIVE", generation: shared ? 2 : 1, sourceSatisfiedFactTypes: shared ? ["project.status"] : [] });
  const related = await stages(activation.engagementId);
  const replacement = related.filter((stage) => stage.generation === 2);
  expect((await outbox(activation.engagementId)).some((row) => row.reason === "REQUIRED_FACTS_SATISFIED")).toBe(shared);
  if (shared) {
    expect(replacement.length).toBeGreaterThan(0);
    expect(replacement.every((stage) => stage.factTypes.join() === "project.forecast")).toBe(true);
    await expect(confirm(reviewer)).rejects.toMatchObject({ code: "DENIED" });
  } else {
    expect(replacement).toHaveLength(0);
    expect((await db.factSourceReader.findMany({ where: { customerId, projectId, sourceId: version.sourceId } }))
      .map((reader) => reader.subject)).toEqual([reviewer.subject]);
    expect(await confirm(reviewer)).toEqual(receipt);
  }
  const saved = (await f.capture.captureHistory(reviewer, projectId)).entries.find((entry) => entry.requestId === request.requestId);
  expect(saved?.statusReview).toEqual({ state: "CONFIRMED", ...receipt });
  expect(await db.projectFactVersion.count({ where: { customerId, projectId } })).toBe(2);
});

it(
  "INT-UPD-006 / INT-ADM-004 / INT-AUD-008 / FAIL-027 / AC-AI-002 / FAIL-007 / FAIL-008 / GOLDEN-014: reviews captured replies and preserves the audit trail after a failed Jira comment", async () => {
  const f = await captureFixture(true);
  const { projectId } = f, customerId = f.admin.customerId;
  const pm: Actor = { customerId, subject: f.change.escalationRecipientSubject, roles: ["project_manager"] };
  // Leave enough time for a weekend due date to roll forward before the live outbox claim.
  const prior = new Date(f.now.getTime() - 4 * 24 * 60 * 60 * 1000);
  for (const factType of ["project.status", "project.forecast"]) {
    const statement = await f.append(factType, prior);
    const sourceId = statement.entry.sourceId;
    const access = await f.facts.getSourceAccess(f.admin, { projectId, sourceId });
    await f.facts.setSourceAccess(f.admin, { projectId, sourceId, expectedRevision: access!.revision,
      state: "AVAILABLE", readers: [f.admin.subject, f.owner.subject, f.service, pm.subject] }, { correlationId: randomUUID() });
  }
  const activation = (await f.capture.activateEngagement(f.admin, projectId, 1, randomUUID()))!;
  expect(await processOnBusinessDay(f.capture)).toBe(1);
  const ownerHistory = await f.capture.captureHistory(f.owner, projectId);
  const { requestId, recipientPath, expiresAt } = ownerHistory.entries[0]!;
  const privateNote = "Synthetic private note for the reviewer.";
  const reply = `Status: Integration is progressing.\nForecast: 2026-12-08\n${privateNote}`;
  const locator = recipientPath!.split("/").at(-1)!;
  const response = await f.capture.submitResponse(f.owner, locator, {
    text: reply, idempotencyKey: randomUUID(),
  }, randomUUID());
  const scope = { customerId, projectId }, responseId = response.responseId;
  const requested = (await f.capture.captureHistory(f.admin, projectId)).entries[0]!;
  expect(requested.statusReview).toEqual({ state: "PENDING", responseId, expectedRevision: 1,
    suggestedValue: "Integration is progressing." });
  expect(requested.forecastReview).toEqual({ state: "PENDING", responseId, expectedRevision: 1,
    suggestedValue: "2026-12-08" });
  expect(await db.projectFactVersion.count({ where: scope })).toBe(2);
  const status = { factType: "project.status", expectedRevision: 1, value: "Integration is progressing." };
  const forecast = { factType: "project.forecast", expectedRevision: 1, value: "2026-12-08" };
  const proposed = [{ factType: status.factType, value: status.value }, { factType: forecast.factType, value: forecast.value }];
  const interpret = vi.fn(async () => ({ suggestions: proposed }));
  const complete = (output: unknown) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify(output) } }] });
  const transport = vi.fn<typeof fetch>(async () => complete({ suggestions: [proposed[1]] }));
  const endpoint = "https://alternate-provider.example.test/v1/chat/completions";
  const directory = await mkdtemp(join(tmpdir(), "pdaa-reply-contract-"));
  const catalog = join(directory, "catalog.json"), profile = join(directory, "profile.json"), bearer = join(directory, "bearer");
  const approved = new Map<string, CapturedReplyInterpreter>();
  try {
    await writeFile(bearer, "synthetic-alternate-provider-bearer\n", { mode: 0o600 });
    await writeFile(profile, JSON.stringify({ dataClass: "CONFIDENTIAL", endpoint, model: "alternate-fixture",
      bearerFile: bearer, allowForecastDates: true, allowedStatusValues: [] }));
    await writeFile(catalog, JSON.stringify({ profiles: [{ id: "alternate", file: profile }] }));
    approved.set("alternate", loadReplyProviderCatalog(catalog, { DATA_MODE: "customer", DEPLOYMENT_MODE: "customer",
      NODE_ENV: "production", AUTH_MODE: "oidc" }, transport)!.get("alternate")!);
  } finally {
    await Promise.all([catalog, profile, bearer].map((file) => unlink(file).catch(() => {})));
    await rmdir(directory);
  }
  approved.set("fixture-a", {
    metadata: { provider: "FIXTURE", model: "fixture-model", promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1" },
    interpret,
  });
  const nonUtcApi = { ...apiDatabase, $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
    apiDatabase.$transaction(async (tx) => {
      await (tx as typeof db).$executeRawUnsafe("SET LOCAL TIME ZONE 'Asia/Kolkata'");
      return operation(tx);
    }, options) };
  const provider = new DatabaseReplyProviderSelection(nonUtcApi as never, customerId, approved);
  const operator: Actor = { ...f.admin, roles: ["system_admin"] };
  const legacySelection = await provider.read();
  await db.auditEvent.create({ data: {
    customerId, actor: operator.subject, event: "ai.reply_provider.selected",
    correlationId: randomUUID(), detail: { providerId: null, revision: legacySelection.revision + 1 },
  } });
  const initial = await provider.read();
  expect(initial.providerId).toBeNull();
  expect(initial.revision).toBe(legacySelection.revision + 1);
  const selection = { providerId: "fixture-a", expectedRevision: initial.revision };
  expect(await provider.choose(f.admin, selection, randomUUID())).toEqual({ state: "DENIED" });
  const selectionId = randomUUID();
  expect(await provider.choose(operator, selection, selectionId)).toMatchObject({ state: "SELECTED" });
  expect(await provider.choose(operator, { ...selection, providerId: null }, randomUUID())).toEqual({ state: "STALE" });
  const reloadedProvider = new DatabaseReplyProviderSelection(apiDatabase as never, customerId, approved);
  expect(await reloadedProvider.read()).toEqual({
    providerId: "fixture-a", revision: initial.revision + 1, approvedProviderIds: ["alternate", "fixture-a"],
  });
  expect(await db.auditEvent.findFirst({ where: { customerId, correlationId: selectionId } })).toMatchObject({
    actor: operator.subject, event: "ai.reply_provider.selected",
    detail: { providerId: "fixture-a", revision: initial.revision + 1, actorKind: "human" },
  });
  const checkId = randomUUID();
  const checkedProfile = { providerId: "fixture-a", revision: initial.revision + 1 };
  await expect(provider.recordCheck(f.admin, checkedProfile, "STARTED", checkId)).rejects.toThrow();
  expect(await db.auditEvent.count({ where: { customerId, correlationId: checkId } })).toBe(0);
  await provider.recordCheck(operator, checkedProfile, "STARTED", checkId);
  await provider.recordCheck(operator, checkedProfile, "AVAILABLE", checkId);
  const providerChecks = await db.auditEvent.findMany({ where: { customerId, correlationId: checkId },
    select: { actor: true, event: true, detail: true, occurredAt: true } });
  const probeMetadata = { ...checkedProfile, actorKind: "human", actionKind: "ai_assisted", purpose: "REPLY_PROVIDER_CHECK",
    provider: "FIXTURE", model: "fixture-model", promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1",
    sourceIds: [] };
  expect(providerChecks).toHaveLength(2);
  expect(providerChecks).toContainEqual({
    actor: operator.subject, event: "ai.reply_provider.check_started", detail: { ...probeMetadata, outcome: "STARTED" },
    occurredAt: expect.any(Date),
  });
  expect(providerChecks).toContainEqual({
    actor: operator.subject, event: "ai.reply_provider.checked",
    detail: { ...probeMetadata, outcome: "AVAILABLE" },
    occurredAt: expect.any(Date),
  });
  for (const check of providerChecks) expect(Math.abs(check.occurredAt.getTime() - Date.now())).toBeLessThan(120_000);
  const reader = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), false,
    reloadedProvider);
  const command = { requestId, responseId };
  await expect(reader.interpretCapturedReply(f.owner, projectId, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  expect(interpret).not.toHaveBeenCalled();
  expect((await reader.captureHistory(f.admin, projectId)).entries[0]?.interpretationAvailable).toBe(true);
  const expectStoppedRun = async (requestCorrelation: string,
    event: typeof replyInterpretationAuditEvents.blocked | typeof replyInterpretationAuditEvents.withheld,
    outcome: "ACCESS_CHANGED" | "REPLY_UNAVAILABLE") => {
    const events = await db.auditEvent.findMany({ where: { customerId, correlationId: requestCorrelation } });
    expect(events).toHaveLength(2);
    const run = events.find((entry) => entry.event === replyInterpretationAuditEvents.started);
    expect(run).toBeDefined();
    expect(events.find((entry) => entry.event === event)).toMatchObject({
      actor: f.admin.subject, detail: { projectId, requestId, responseId, runId: run!.id, outcome, proposedFactTypes: [],
        actorKind: "human", actionKind: "ai_assisted" },
    });
    expect(JSON.stringify(events)).not.toContain(privateNote);
    expect(JSON.stringify(events)).not.toContain(status.value);
  };
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT date_trunc('milliseconds',clock_timestamp()) AS now`;
  const checkedAt = clock!.now, expiry = new Date(expiresAt);
  const auditClock = vi.spyOn(reader as unknown as { now(tx: unknown): Promise<Date> }, "now");
  try {
    const beforeDispatch = randomUUID();
    auditClock.mockResolvedValueOnce(checkedAt).mockResolvedValueOnce(expiry);
    await expect(reader.interpretCapturedReply(f.admin, projectId, command, beforeDispatch))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(interpret).not.toHaveBeenCalled();
    expect(await db.auditEvent.count({ where: { customerId, correlationId: beforeDispatch } })).toBe(0);

    const afterStart = randomUUID();
    auditClock.mockResolvedValueOnce(checkedAt).mockResolvedValueOnce(checkedAt)
      .mockResolvedValueOnce(expiry);
    await expect(reader.interpretCapturedReply(f.admin, projectId, command, afterStart))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(interpret).not.toHaveBeenCalled();
    await expectStoppedRun(afterStart, replyInterpretationAuditEvents.blocked, "REPLY_UNAVAILABLE");

    const beforeDisclosure = randomUUID();
    for (let i = 0; i < 6; i++) auditClock.mockResolvedValueOnce(checkedAt);
    auditClock.mockResolvedValueOnce(expiry);
    await expect(reader.interpretCapturedReply(f.admin, projectId, command, beforeDisclosure))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(interpret).toHaveBeenCalledTimes(1);
    await expectStoppedRun(beforeDisclosure, replyInterpretationAuditEvents.withheld, "REPLY_UNAVAILABLE");
  } finally { auditClock.mockRestore(); }
  const correlationId = randomUUID();
  expect(await reader.interpretCapturedReply(f.admin, projectId, command, correlationId))
    .toEqual({ ...command, classification: "AGENT_INFERENCE", suggestions: proposed });
  expect(interpret).toHaveBeenLastCalledWith(reply, ["project.status", "project.forecast"]);
  const audit = await db.auditEvent.findMany({ where: { customerId, correlationId } });
  expect(audit).toHaveLength(2);
  const started = audit.find(({ event }) => event === "project_update.response.interpretation_started");
  const kind = { actorKind: "human", actionKind: "ai_assisted" };
  expect(started).toMatchObject({ actor: f.admin.subject,
    detail: { ...kind, providerId: "fixture-a", providerSelectionRevision: initial.revision + 1,
      allowedFactTypes: ["project.status", "project.forecast"] } });
  expect(audit.find(({ event }) => event === "project_update.response.interpreted")).toMatchObject({ actor: f.admin.subject,
    detail: { ...kind, requestId, responseId, provider: "FIXTURE", outcome: "PROPOSED", runId: started!.id,
      proposedFactTypes: proposed.map(({ factType }) => factType) } });
  expect(JSON.stringify(audit)).not.toContain(privateNote);
  expect(JSON.stringify(audit)).not.toContain(status.value);
  const providerAudit = await reader.projectWorkflowAudit(f.admin, projectId, { correlationId });
  expect(providerAudit.entries).toHaveLength(2);
  expect(providerAudit.entries).toMatchObject(audit.map(() => ({ actorKind: "human", aiAssisted: true })));
  expect(JSON.stringify(providerAudit)).not.toContain(privateNote);
  interpret.mockRejectedValueOnce(new Error("Synthetic provider unavailable"));
  expect((await reader.interpretCapturedReply(f.admin, projectId, command, randomUUID())).suggestions).toEqual([]);
  const grant = await db.accessGrant.findFirstOrThrow({ where: { customerId, subject: f.admin.subject } });
  interpret.mockImplementationOnce(async () => {
    await db.accessGrant.delete({ where: { id: grant.id } });
    return { suggestions: proposed };
  });
  const revokedResult = randomUUID();
  try {
    await expect(reader.interpretCapturedReply(f.admin, projectId, command, revokedResult)).rejects.toMatchObject({ code: "DENIED" });
  } finally { await db.accessGrant.create({ data: grant }); }
  await expectStoppedRun(revokedResult, replyInterpretationAuditEvents.withheld, "ACCESS_CHANGED");
  const content = () => db.projectUpdateResponseContent.findFirstOrThrow({ where: { ...scope, responseId } });
  const original = await content();
  expect(original.body).toBe(reply);
  expect(transport).not.toHaveBeenCalled();
  expect(await provider.choose(operator, { providerId: "alternate", expectedRevision: initial.revision + 1 }, randomUUID()))
    .toMatchObject({ state: "SELECTED" });
  const alternateRun = randomUUID();
  const interpretation = { ...command, classification: "AGENT_INFERENCE", suggestions: [proposed[1]] };
  expect(await reader.interpretCapturedReply(f.admin, projectId, command, alternateRun)).toEqual(interpretation);
  expect(String(transport.mock.lastCall?.[0])).toBe(endpoint);
  const payload = JSON.parse(String(transport.mock.lastCall?.[1]?.body));
  expect(payload).not.toHaveProperty("tools");
  expect(payload).not.toHaveProperty("functions");
  expect(JSON.parse(payload.messages[1].content)).toEqual({
    allowedFactTypes: ["project.forecast"], reply: "Forecast: 2026-12-08",
  });
  const outcome = (correlationId: string) => db.auditEvent.findFirstOrThrow({ where: {
    customerId, correlationId, event: "project_update.response.interpreted",
  } });
  expect(await outcome(alternateRun)).toMatchObject({ detail: { ...command, provider: "OPENAI_COMPATIBLE", model: "alternate-fixture",
    promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1", outcome: "PROPOSED", proposedFactTypes: ["project.forecast"] } });
  const accessStatus = "ACCESS_PENDING";
  const { approvalId } = await f.capture.confirmAtlasReply(f.owner, locator, { responseId, accessStatus }, randomUUID());
  const approval = await f.capture.atlasApproval(pm, projectId);
  expect(approval).toMatchObject({ approvalId, decision: "PENDING", receipt: null });
  transport.mockResolvedValueOnce(complete({ suggestions: "invalid shape" }))
    .mockRejectedValueOnce(new DOMException("Synthetic provider timeout", "TimeoutError"))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify({ suggestions: [proposed[1]] }),
        tool_calls: [{ id: "synthetic-approval", type: "function",
          function: { name: "approve_jira_comment", arguments: "{}" } }] } }] }));
  for (const expected of ["MANUAL_REVIEW", "UNAVAILABLE", "UNAVAILABLE"]) {
    const failed = randomUUID();
    expect(await reader.interpretCapturedReply(f.admin, projectId, command, failed))
      .toEqual({ ...interpretation, suggestions: [] });
    const recorded = await outcome(failed);
    expect(recorded).toMatchObject({ detail: { ...command, outcome: expected, proposedFactTypes: [] } });
    expect(JSON.stringify(recorded.detail)).not.toContain(privateNote);
  }
  expect(await content()).toEqual(original);
  expect((await reader.captureHistory(f.admin, projectId)).entries[0]?.forecastReview).toEqual(requested.forecastReview);
  expect(await db.projectFactVersion.count({ where: scope })).toBe(2);
  expect(await db.auditEvent.count({ where: { customerId, event: { in: Object.values(atlasCommentAuditEvents) },
    detail: { path: ["projectId"], equals: projectId } } })).toBe(0);
  await expect(reader.interpretCapturedReply(pm, projectId, command, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  await expect(reader.interpretCapturedReply(pm, projectId, { ...command, approvalId, decision: "APPROVED" }, randomUUID()))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  expect(transport).toHaveBeenCalledTimes(4);
  expect(await f.capture.atlasApproval(pm, projectId)).toEqual(approval);

  const revision = initial.revision + 2;
  const chooseProvider = (providerId: string | null, expectedRevision: number) =>
    provider.choose(operator, { providerId, expectedRevision }, randomUUID());
  const interruptAfterStart = (change: () => Promise<void>) => {
    let started = false;
    const database = { ...apiDatabase, $transaction: async (...args: Parameters<typeof apiDatabase.$transaction>) => {
      const result = await apiDatabase.$transaction(...args);
      if (!started) {
        started = true;
        await change();
      }
      return result;
    } };
    return new DatabaseProjectUpdateRepository(database as never, f.service, f.zones,
      () => ({ globalShadowMode: "false", configuration: f.configuration }), false, reloadedProvider);
  };
  const revokedReview = randomUUID();
  const revokedReader = interruptAfterStart(async () => {
    await db.accessGrant.delete({ where: { id: grant.id } });
  });
  try {
    await expect(revokedReader.interpretCapturedReply(f.admin, projectId, command, revokedReview))
      .rejects.toMatchObject({ code: "DENIED" });
    expect(transport).toHaveBeenCalledTimes(4);
  } finally { await db.accessGrant.create({ data: grant }); }
  await expectStoppedRun(revokedReview, replyInterpretationAuditEvents.blocked, "ACCESS_CHANGED");
  const stoppedAudit = await reader.projectWorkflowAudit(f.admin, projectId, { correlationId: revokedReview });
  expect(stoppedAudit.entries).toContainEqual(expect.objectContaining({
    event: replyInterpretationAuditEvents.blocked, correlationId: revokedReview, actorKind: "human", aiAssisted: true,
  }));

  const changingReader = interruptAfterStart(async () => {
    expect(await chooseProvider(null, revision)).toMatchObject({ state: "SELECTED" });
    expect(await chooseProvider("alternate", revision + 1)).toMatchObject({ state: "SELECTED" });
  });
  const blockedDispatch = randomUUID();
  await expect(changingReader.interpretCapturedReply(f.admin, projectId, command, blockedDispatch))
    .resolves.toEqual({ ...interpretation, suggestions: [] });
  expect(transport).toHaveBeenCalledTimes(4);
  expect(await outcome(blockedDispatch)).toMatchObject({ detail: { providerId: "alternate",
    providerSelectionRevision: revision, outcome: "ROUTING_CHANGED", proposedFactTypes: [] } });

  transport.mockImplementationOnce(async () => {
    expect(await chooseProvider(null, revision + 2)).toMatchObject({ state: "SELECTED" });
    return complete({ suggestions: [proposed[1]] });
  });
  let routingTransactions = 0;
  const observeLock = { ...apiDatabase, $transaction: (
    operation: Parameters<typeof apiDatabase.$transaction>[0], options: unknown,
  ) => apiDatabase.$transaction(async (tx) => {
    const step = ++routingTransactions;
    const result = await operation(tx);
    if (step === 2 || step === 3) {
      expect(transport).toHaveBeenCalledTimes(5);
      const key = "reply-provider-selection:" + customerId;
      const [lock] = await db.$queryRaw<{ available: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${key},0)) AS available`;
      expect(lock?.available).toBe(false);
    }
    return result;
  }, options) };
  const observedReader = new DatabaseProjectUpdateRepository(observeLock as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), false, reloadedProvider);
  const blockedResult = randomUUID();
  await expect(observedReader.interpretCapturedReply(f.admin, projectId, command, blockedResult))
    .resolves.toEqual({ ...interpretation, suggestions: [] });
  expect(routingTransactions).toBe(3);
  expect(transport).toHaveBeenCalledTimes(5);
  expect(await outcome(blockedResult)).toMatchObject({ detail: { providerId: "alternate",
    providerSelectionRevision: revision + 2, outcome: "ROUTING_CHANGED", proposedFactTypes: [] } });
  await expect(reader.interpretCapturedReply(f.admin, projectId, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  expect((await reader.captureHistory(f.admin, projectId)).entries[0]?.interpretationAvailable).toBeUndefined();
  expect(await content()).toEqual(original);
  expect(await f.capture.decideAtlasApproval(pm, projectId, { approvalId, decision: "APPROVED" }, randomUUID()))
    .toMatchObject({ approvalId, decision: "APPROVED", receipt: null });
  const cutover = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), true,
    undefined, undefined, null, { blocks: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true) });
  const vetoed = randomUUID();
  await expect(cutover.recordAtlasComment(pm, projectId, { approvalId }, vetoed))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const vetoedEvents = await db.auditEvent.findMany({ where: { customerId, correlationId: vetoed } });
  const vetoedAttempt = vetoedEvents.find(({ event }) => event === "atlas_demo.comment.attempt_started");
  expect(vetoedAttempt).toBeDefined();
  expect(vetoedEvents).toHaveLength(2);
  expect(vetoedEvents).toContainEqual(expect.objectContaining({
    event: "atlas_demo.comment.shadow_suppressed",
    detail: expect.objectContaining({ approvalId, attemptId: vetoedAttempt!.id, reason: "SHADOW_MODE" }),
  }));
  expect((await f.capture.atlasApproval(pm, projectId))?.executionPending).toBeUndefined();
  const commentFailure = vi.fn();
  const brokenComment = new DatabaseProjectUpdateRepository(
    captureFault((sql, values) => sql.includes('INSERT INTO public."AuditEvent"') &&
      values[3] === "atlas_demo.fixture.comment_posted", commentFailure) as never,
    f.service, f.zones, () => ({ globalShadowMode: "false", configuration: f.configuration }), true,
  );
  const failedComment = randomUUID();
  await expect(brokenComment.recordAtlasComment(pm, projectId, { approvalId }, failedComment))
    .rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(commentFailure).toHaveBeenCalledOnce();
  const attemptEvents = await db.auditEvent.findMany({ where: { customerId, correlationId: failedComment } });
  expect(attemptEvents).toHaveLength(2);
  const attempt = attemptEvents.find(({ event }) => event === "atlas_demo.comment.attempt_started")!;
  expect(attemptEvents).toContainEqual(expect.objectContaining({
    actor: pm.subject, event: "atlas_demo.comment.reconciliation_unverified", correlationId: failedComment,
    detail: expect.objectContaining({ approvalId, attemptId: attempt.id, errorClass: "DISPATCH_UNVERIFIED" }),
  }));
  const confirm = (facts: unknown[]) => f.capture.confirmCapturedFacts(f.admin, projectId, { requestId, responseId, facts }, randomUUID());
  await expect(confirm([status, { ...forecast, value: "2026-02-30" }])).rejects.toMatchObject({ code: "INVALID_REQUEST" });
  await expect(confirm([status, { ...forecast, expectedRevision: 0 }])).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.projectFactVersion.count({ where: scope })).toBe(2);
  const beforeSuppression = await outbox(activation.engagementId);
  expect(beforeSuppression.some(({ state }) => state === "READY")).toBe(true);
  const suppressionFault = vi.fn();
  const broken = new DatabaseProjectUpdateRepository(
    captureFault(`UPDATE public."ProjectUpdateOutbox" SET state='SUPPRESSED'`, suppressionFault) as never,
    f.service, f.zones, () => ({ globalShadowMode: "false", configuration: f.configuration }),
  );
  const failedConfirmation = randomUUID();
  await expect(broken.confirmCapturedFacts(f.admin, projectId, { ...command, facts: [status, forecast] }, failedConfirmation))
    .rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(suppressionFault).toHaveBeenCalledOnce();
  expect(await db.projectFactVersion.count({ where: scope })).toBe(2);
  expect(await db.auditEvent.count({ where: { customerId, correlationId: failedConfirmation } })).toBe(0);
  const afterFailure = await outbox(activation.engagementId);
  expect(afterFailure).toHaveLength(beforeSuppression.length);
  expect(afterFailure).toEqual(expect.arrayContaining(beforeSuppression));

  const receipts = await confirm([status, forecast]);
  expect(receipts).toMatchObject([
    { factType: status.factType, responseId, factSatisfied: true },
    { factType: forecast.factType, responseId, factSatisfied: true },
  ]);
  const date = await db.projectFact.findFirstOrThrow({ where: { ...scope, factType: forecast.factType } });
  const version = await db.projectFactVersion.findFirstOrThrow({ where: { ...scope, factId: date.id, revision: 2 } });
  expect(version).toMatchObject({ value: { type: "date", value: forecast.value }, provenance: "HUMAN_CONFIRMED" });
  const event = await db.auditEvent.findUniqueOrThrow({ where: { id: receipts[1]!.receiptId } });
  expect(event).toMatchObject({ customerId,
    detail: { projectId, requestId, responseId, versionId: version.id, evidenceId: version.evidenceId } });
  expect((await outbox(activation.engagementId)).some(({ state }) => state === "READY")).toBe(false);
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation.engagementId } })).toMatchObject({
    state: "CLOSED", sourceSatisfiedFactTypes: ["project.forecast", "project.status"],
  });
  const capturedRequests = await db.projectUpdateCapturedRequest.count({ where: scope });
  await f.retryEligible();
  expect(await f.capture.processEngagements(1)).toBe(0);
  expect(await db.projectUpdateCapturedRequest.count({ where: scope })).toBe(capturedRequests);
  await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(f.capture.atlasApproval(f.owner, projectId)).rejects.toMatchObject({ code: "DENIED" });
  expect(await f.capture.atlasApproval(pm, projectId)).toMatchObject({ approvalId, executionPending: true, receipt: null });
  const { decisionId, captureIssuanceEpoch, payloadDigest, marker } = attempt.detail as Record<string, string>;
  const fixtureEffect = { projectId, approvalId, responseId, decisionId, captureIssuanceEpoch, payloadDigest, marker,
    attemptId: attempt.id, fixtureRevision: 1, accessStatus, template: atlasCommentTemplate };
  await db.auditEvent.create({ data: { customerId, actor: pm.subject, correlationId: randomUUID(),
    event: "atlas_demo.fixture.comment_posted", detail: { ...fixtureEffect, projectId: randomUUID() },
  } });
  await expect(f.capture.recordAtlasComment(pm, projectId, { approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.capture.recordAtlasComment(pm, projectId, { approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const unresolvedAudit = await f.capture.atlasCommentAudit(f.admin, projectId, { approvalId,
    event: "atlas_demo.comment.reconciliation_unverified",
  });
  expect(unresolvedAudit.entries).toHaveLength(2);
  expect(unresolvedAudit.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ attemptId: attempt.id, outcome: "UNVERIFIED", errorClass: "MATCH_NOT_FOUND" }),
    expect.objectContaining({ attemptId: attempt.id, outcome: "UNVERIFIED", errorClass: "DISPATCH_UNVERIFIED" }),
  ]));
  expect(await db.auditEvent.count({ where: { customerId, actor: pm.subject, event: "atlas_demo.fixture.comment_posted",
    AND: [{ detail: { path: ["approvalId"], equals: approvalId } }, { detail: { path: ["projectId"], equals: projectId } }],
  } })).toBe(0);

  // The synthetic Jira fixture can later confirm the exact attempted effect.
  await db.auditEvent.create({ data: { customerId, actor: pm.subject, correlationId: randomUUID(),
    event: "atlas_demo.fixture.comment_posted", detail: fixtureEffect,
  } });
  const recovered = await f.capture.recordAtlasComment(pm, projectId, { approvalId }, randomUUID());
  expect(recovered).toMatchObject({ approvalId, fixtureRevision: 1, result: "SIMULATED" });
  expect((await db.auditEvent.findUniqueOrThrow({ where: { id: recovered.id } })).detail).toEqual({
    projectId, approvalId, responseId, decisionId, captureIssuanceEpoch, payloadDigest, fixtureRevision: 1,
    accessStatus, template: atlasCommentTemplate,
  });
  expect((await f.capture.atlasCommentAudit(f.admin, projectId, { approvalId: approvalId.toUpperCase(),
    event: "atlas_demo.comment.recorded",
  })).entries).toEqual([expect.objectContaining({
    id: recovered.id, attemptId: attempt.id, decisionId, fixtureRevision: 1, outcome: "SIMULATED", errorClass: null,
  })]);
  expect(await f.capture.recordAtlasComment(pm, projectId, { approvalId }, randomUUID())).toEqual(recovered);
  expect((await outbox(activation.engagementId)).some(({ state }) => state === "READY")).toBe(false);
});

it("GOLDEN-006: asks the owner to clarify an ambiguous reply before allowing status confirmation", async () => {
  const f = await captureFixture();
  const { projectId } = f;
  const customerId = f.admin.customerId;
  const activation = (await f.capture.activateEngagement(f.admin, projectId, 1, randomUUID()))!;
  await f.capture.processEngagements(1);
  const history = await f.capture.captureHistory(f.owner, projectId);
  if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
  const request = history.entries[0]!;
  const locator = request.recipientPath!.split("/").at(-1)!;
  const initial = await f.capture.submitResponse(f.owner, locator, {
    text: "It should be fine next week once they sort it.", idempotencyKey: randomUUID(),
  }, randomUUID());
  const command = { requestId: request.requestId, responseId: initial.responseId };
  const clarify = (actor: Actor) => f.capture.requestCapturedStatusClarification(actor, projectId, command, randomUUID());
  await expect(clarify(f.owner)).rejects.toMatchObject({ code: "DENIED" });
  const receipt = await clarify(f.admin);
  expect(await clarify(f.admin)).toEqual(receipt);
  expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]?.statusReview)
    .toEqual({ state: "CLARIFICATION_REQUESTED", ...receipt });
  expect((await f.capture.invitation(f.owner, locator)).clarification).toEqual({
    responseId: initial.responseId, question: expect.stringMatching(/who is responsible.*exact calendar date/u),
  });
  const saved = await db.auditEvent.findUniqueOrThrow({ where: { id: receipt.clarificationId } });
  expect(saved.detail).toEqual({ projectId, ...command, captureIssuanceEpoch: f.configuration.issuanceEpoch });
  await expect(f.capture.confirmCapturedStatus(f.admin, projectId, {
    ...command, expectedRevision: 0, status: "Unverified implied status",
  }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.projectFactVersion.count({ where: { customerId, projectId } })).toBe(0);
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation.engagementId } }))
    .toMatchObject({ state: "ACTIVE", generation: 1, sourceSatisfiedFactTypes: [] });

  const forecastClarification = await f.capture.requestCapturedStatusClarification(f.admin, projectId, {
    ...command, factType: "project.forecast",
  }, randomUUID());
  expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]?.forecastReview)
    .toEqual({ state: "CLARIFICATION_REQUESTED", ...forecastClarification });
  expect((await f.capture.invitation(f.owner, locator)).clarification).toEqual({
    responseId: initial.responseId, question: expect.stringMatching(/current project status.*forecast finish date/u),
  });

  const corrected = await f.capture.submitResponse(f.owner, locator, {
    text: "Casey owns the fix. The expected date is 6 December 2026 and work is still blocked.",
    idempotencyKey: randomUUID(), correctsResponseId: initial.responseId,
  }, randomUUID());
  expect((await f.capture.invitation(f.owner, locator)).clarification).toBeUndefined();
  await expect(clarify(f.admin)).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]?.statusReview)
    .toEqual({ state: "PENDING", responseId: corrected.responseId, expectedRevision: 0 });
});

it.each(["reviewer-private", "source-qualified"] as const)(
  "FR-UPD-008/009: confirms the %s forecast while the owner clarifies status", async (mode) => {
    const f = await captureFixture();
    const { projectId } = f;
    const scope = { customerId: f.admin.customerId, projectId };
    const shared = mode === "source-qualified";
    const expectedRevision = shared ? 1 : 0;
    if (shared) {
      const statement = await f.append("project.forecast", new Date(f.now.getTime() - 7200000));
      const sourceId = statement.entry.sourceId;
      const access = await f.facts.getSourceAccess(f.admin, { projectId, sourceId });
      await f.facts.setSourceAccess(f.admin, { projectId, sourceId, expectedRevision: access!.revision,
        state: "AVAILABLE", readers: [f.admin.subject, f.owner.subject, f.service] }, { correlationId: randomUUID() });
    }
    await f.capture.activateEngagement(f.admin, projectId, 1, randomUUID());
    await f.capture.processEngagements(1);
    const history = await f.capture.captureHistory(f.owner, projectId);
    if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
    const { requestId, recipientPath } = history.entries[0]!;
    const locator = recipientPath!.split("/").at(-1)!;
    const { responseId } = await f.capture.submitResponse(f.owner, locator, {
      text: "It may be blocked.\nForecast: 2026-12-08", idempotencyKey: randomUUID(),
    }, randomUUID());
    const command = { requestId, responseId };
    const clarification = await f.capture.requestCapturedStatusClarification(f.admin, projectId, {
      ...command, factType: "project.status",
    }, randomUUID());
    expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]).toMatchObject({
      statusReview: { state: "CLARIFICATION_REQUESTED", ...clarification },
      forecastReview: { state: "PENDING", responseId, expectedRevision, suggestedValue: "2026-12-08" },
    });

    const forecast = { factType: "project.forecast", expectedRevision, value: "2026-12-08" } as const;
    const confirm = (facts: unknown[]) => f.capture.confirmCapturedFacts(f.admin, projectId, {
      ...command, facts,
    }, randomUUID());
    await expect(confirm([forecast, { factType: "project.status", expectedRevision: 0, value: "Blocked" }]))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(await db.projectFactVersion.count({ where: scope })).toBe(expectedRevision);
    const [receipt] = await confirm([forecast]);
    expect(receipt).toMatchObject({ factType: "project.forecast", responseId, confirmedBy: f.admin.subject, factSatisfied: shared });
    if (shared) {
      await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
      await f.retryEligible();
      await f.capture.processEngagements(1);
      const next = (await f.capture.captureHistory(f.owner, projectId)).entries.find((entry) => entry.status === "ACTIVE")!;
      const followUp = await f.capture.invitation(f.owner, next.recipientPath!.split("/").at(-1)!);
      expect(next.recipientPath).not.toBe(recipientPath);
      expect(followUp.requiredFacts).toEqual([{ factType: "project.status", label: "Current status" }]);
      expect(followUp.body).toMatch(/current project status.*who is responsible.*exact calendar date/u);
      expect(followUp.body).not.toContain("It may be blocked.");
      expect(followUp.responses).toEqual([]);
      const reviewerHistory = (await f.capture.captureHistory(f.admin, projectId)).entries;
      expect(reviewerHistory.find((entry) => entry.requestId === next.requestId)?.body).toBe(followUp.body);
      expect(reviewerHistory.find((entry) => entry.requestId === requestId)?.forecastReview)
        .toMatchObject({ state: "CONFIRMED", responseId, receiptId: receipt!.receiptId });
      return;
    }
    expect(await confirm([forecast])).toEqual([receipt]);
    expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]).toMatchObject({
      statusReview: { state: "CLARIFICATION_REQUESTED", ...clarification },
      forecastReview: { state: "CONFIRMED", responseId, receiptId: receipt!.receiptId },
    });
    expect((await f.capture.invitation(f.owner, locator)).clarification).toMatchObject({
      responseId, question: expect.stringMatching(/current project status/u),
    });
  },
);

it("FR-UPD-009: asks for the exact date when a forecast is the only captured fact", async () => {
  const f = await captureFixture();
  const { projectId } = f;
  await f.capture.setPolicy(f.admin, projectId, { ...f.change, expectedRevision: 1,
    requiredFacts: [{ factType: "project.forecast", label: "Current forecast" }] }, randomUUID());
  await f.capture.activateEngagement(f.admin, projectId, 2, randomUUID());
  await f.capture.processEngagements(1);
  const history = await f.capture.captureHistory(f.owner, projectId);
  if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
  const requestId = history.entries[0]!.requestId;
  const locator = history.entries[0]!.recipientPath!.split("/").at(-1)!;
  const { responseId } = await f.capture.submitResponse(f.owner, locator, {
    text: "It should be ready next week.", idempotencyKey: randomUUID(),
  }, randomUUID());
  const command = { requestId, responseId };
  await expect(f.capture.requestCapturedStatusClarification(f.admin, projectId, {
    ...command, factType: "project.status",
  }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  const receipt = await f.capture.requestCapturedStatusClarification(f.admin, projectId, command, randomUUID());
  const review = (await f.capture.captureHistory(f.admin, projectId)).entries[0]!;
  expect(review.statusReview).toBeUndefined();
  expect(review.forecastReview).toEqual({ state: "CLARIFICATION_REQUESTED", ...receipt });
  expect((await f.capture.invitation(f.owner, locator)).clarification).toEqual({
    responseId, question: "What is the current forecast finish date? Please provide the exact calendar date, if known.",
  });
  await expect(f.capture.confirmCapturedFacts(f.admin, projectId, { ...command, facts: [
    { factType: "project.forecast", expectedRevision: 0, value: "2026-12-08" },
  ] }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  const clarified = await f.capture.submitResponse(f.owner, locator, {
    text: "Forecast: 2026-12-08", idempotencyKey: randomUUID(), correctsResponseId: responseId,
  }, randomUUID());
  expect((await f.capture.invitation(f.owner, locator)).clarification).toBeUndefined();
  expect((await f.capture.captureHistory(f.admin, projectId)).entries[0]?.forecastReview)
    .toEqual({ state: "PENDING", responseId: clarified.responseId, expectedRevision: 0, suggestedValue: "2026-12-08" });
});

it("FR-ESC-006: overdue reminders wait for actual capture and cannot reuse an earlier generation's initial request", async () => {
  const f = await captureFixture();
  await f.capture.setPolicy(f.admin, f.projectId, { ...f.change, expectedRevision: 1,
    reminderBusinessDayOffsets: [1, 2], escalationAfterBusinessDays: 3 }, randomUUID());
  await f.capture.activateEngagement(f.admin, f.projectId, 2, randomUUID());
  await f.capture.processEngagements(1);
  await f.retryEligible();
  await f.capture.processEngagements(1);
  const rows = await db.projectUpdateCapturedRequest.findMany({ where: { customerId: f.admin.customerId, projectId: f.projectId } });
  if ([0, 6].includes(new Date().getUTCDay())) { expect(rows).toEqual([]); return; }
  expect(rows).toHaveLength(1);
  const pending = await db.projectUpdateOutbox.findMany({ where: { customerId: f.admin.customerId, projectId: f.projectId, state: "READY" } });
  expect(pending).toHaveLength(4);
  expect(pending.every((row) => row.reason === "UNANSWERED_STAGE_WAIT")).toBe(true);
  expect(pending.every((row) => row.availableAt > f.now)).toBe(true);
  // Replan while the old capture still exists; a suppressed new REQUEST must
  // leave reminders waiting for their current generation's actual capture.
  const current = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, {
    ...f.zones, recipientTimeZones: [{ subject: "synthetic-owner-1", timeZone: "Asia/Kolkata" }],
  }, () => ({ globalShadowMode: "false", configuration: f.configuration }));
  await current.assess(f.admin, f.projectId, randomUUID());
  const engagement = await db.projectUpdateEngagement.findFirstOrThrow({ where: { projectId: f.projectId, state: "ACTIVE" } });
  expect(engagement.generation).toBe(2);
  const request = await db.projectUpdateStage.findFirstOrThrow({ where: { engagementId: engagement.id, generation: 2, kind: "REQUEST" } });
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
    const audit = await tx.auditEvent.create({ data: { customerId: f.admin.customerId, actor: f.service,
      event: "project_update.stage.suppressed", correlationId: randomUUID(), detail: { stageId: request.id, reason: "SOURCE_REASSESSMENT_REQUIRED" } } });
    expect(await tx.$executeRawUnsafe(`UPDATE public."ProjectUpdateOutbox" SET state='SUPPRESSED',
      reason='SOURCE_REASSESSMENT_REQUIRED',"completedAt"=date_trunc('milliseconds',clock_timestamp()),
      "auditEventId"=$2::uuid WHERE "stageId"=$1::uuid AND state='READY'`, request.id, audit.id)).toBe(1);
  });
  const beforeProcess = (await db.$queryRawUnsafe<{ now: Date }[]>("SELECT clock_timestamp() AS now"))[0].now;
  await f.retryEligible();
  expect(await current.processEngagements(1)).toBe(4);
  expect(await db.projectUpdateCapturedRequest.count({ where: { projectId: f.projectId } })).toBe(1);
  expect(await db.projectUpdateInvitation.count({ where: { projectId: f.projectId } })).toBe(1);
  const reminder = await db.projectUpdateStage.findFirstOrThrow({ where: { engagementId: engagement.id,
    generation: 2, kind: "REMINDER", ordinal: 1, recipientRole: "OWNER" } });
  const deferred = await db.projectUpdateOutbox.findFirstOrThrow({ where: { stageId: reminder.id } });
  expect(deferred).toMatchObject({ state: "READY", reason: "UNANSWERED_STAGE_WAIT" });
  // Missing predecessor uses five minutes; using the old capture instead would
  // schedule a business day later. Neither path is allowed to capture now.
  expect(deferred.availableAt.getTime() - beforeProcess.getTime()).toBeGreaterThanOrEqual(300000);
  expect(deferred.availableAt.getTime() - beforeProcess.getTime()).toBeLessThan(360000);

});
it.each(["missing", "captured", "shared PM after grant revocation"] as const)("FR-ESC-004: the team-lead cascade anchors to %s", async (predecessor) => {
  const shared = predecessor === "shared PM after grant revocation";
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, includeTeamLead: true, capturePm: predecessor !== "missing", teamLeadSharesPm: shared,
  });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }));
  const stages = await db.projectUpdateStage.findMany({
    where: { engagementId: f.engagementId, kind: "ESCALATION", ordinal: 5 },
    orderBy: { recipientRole: "asc" },
  });
  expect(stages.map(({ recipientRole, recipientSubject }) => [recipientRole, recipientSubject])).toEqual([
    ["OWNER", f.owner.subject], ["PROJECT_MANAGER", f.pm.subject],
    ...(!shared ? [["TEAM_LEAD", f.lead!.subject]] : []),
  ]);
  if (shared) await db.accessGrant.deleteMany({
    where: { customerId: f.customerId, scopeId: f.projectId, subject: f.pm.subject, role: "project_manager" },
  });
  if (predecessor === "missing") {
    const firstPm = await db.projectUpdateStage.findFirstOrThrow({
      where: { engagementId: f.engagementId, kind: "ESCALATION", ordinal: 3, recipientRole: "PROJECT_MANAGER" },
    });
    // A live claim keeps the PM stage pending regardless of the worker's row order.
    await apiDatabase.$transaction(async (txValue) => {
      const tx = txValue as typeof db;
      const audit = await tx.auditEvent.create({ data: {
        customerId: f.customerId, actor: f.service, correlationId: randomUUID(),
        event: "project_update.stage.claimed", detail: { stageId: firstPm.id, mode: "CAPTURE" },
      } });
      expect(await tx.$executeRaw`UPDATE public."ProjectUpdateOutbox"
        SET state='CLAIMED',"claimGeneration"="claimGeneration"+1,"leaseUntil"=clock_timestamp()+interval '2 minutes',
          "auditEventId"=${audit.id}::uuid
        WHERE "customerId"=${f.customerId}::uuid AND "projectId"=${f.projectId}::uuid
          AND "stageId"=${firstPm.id}::uuid AND state='READY'`).toBe(1);
    }, undefined);
  }
  const stageIds = stages.map(({ id }) => id);
  const [before] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  expect(await processOnBusinessDay(updates)).toBeGreaterThanOrEqual(stages.length);
  const outbox = await db.projectUpdateOutbox.findMany({ where: { stageId: { in: stageIds } } });
  expect(outbox).toHaveLength(stages.length);
  for (const row of outbox) {
    expect(row).toMatchObject({ state: "READY", reason: "UNANSWERED_STAGE_WAIT" });
    const wait = row.availableAt.getTime() - before.now.getTime();
    expect(wait).toBeGreaterThanOrEqual(300000);
    if (predecessor === "missing") expect(wait).toBeLessThan(360000);
    else {
      const stage = stages.find(({ id }) => id === row.stageId)!;
      const expected = planProjectUpdateRecipientStage({
        kind: "ESCALATION", ordinal: 5, businessDayOffset: 2,
        recipientRole: stage.recipientRole as "OWNER" | "PROJECT_MANAGER" | "TEAM_LEAD",
        recipientSubject: stage.recipientSubject, logicalDueAt: stage.logicalDueAt.toISOString(),
        anchorAt: f.escalation!.capturedAt, recipientTimeZone: stage.timeZone,
        projectTimeZone: "UTC", customerTimeZone: "UTC", quietHoursStartLocal: null, quietHoursEndLocal: null,
      });
      expect(row.availableAt.toISOString()).toBe(expected.scheduledAt);
    }
  }
  expect(await db.projectUpdateCapturedRequest.count({ where: { stageId: { in: stageIds } } })).toBe(0);
});

it.each([false, true])("FR-ESC-004 / FR-ESC-005: the lead can find their captured escalation until access is revoked (shared PM %s)", async (shared) => {
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, includeTeamLead: true, captureTeamLead: true, teamLeadSharesPm: shared,
  });
  const choice = "The integration forecast needs a review.";
  const configuration = { ...f.configuration, responseChoices: [choice] };
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration }));
  const lead = f.lead as Actor;
  if (shared) await db.accessGrant.deleteMany({
    where: { customerId: f.customerId, scopeId: f.projectId, subject: f.pm.subject, role: "project_manager" },
  });
  const { recipientPath } = (await updates.captureHistory(lead, f.projectId)).entries
    .find(({ requestId }) => requestId === f.leadEscalation!.requestId)!;
  expect(recipientPath).toMatch(/^\/update-requests\//);
  const locator = recipientPath!.split("/").at(-1)!;
  const view = await updates.invitation(lead, locator);
  expect(view.escalationContext).toMatchObject({ state: "AVAILABLE", originalRequestId: f.request.requestId });
  expect(view.escalationContext?.entries.map(({ requestId }) => requestId)).toContain(f.escalation!.requestId);
  expect(JSON.stringify(view)).not.toContain(f.privateResponse);
  expect(view.responseChoices).toEqual([choice]);
  await expect(updates.invitation(f.pm as Actor, locator)).rejects.toMatchObject({ code: "DENIED" });
  const reply = { text: choice, responseType: "CONFIGURED_CHOICE", idempotencyKey: randomUUID() };
  const receipt = await updates.submitResponse(lead, locator, reply, randomUUID());
  expect(receipt).toMatchObject({ requestId: view.requestId, state: "UNCONFIRMED" });
  await db.accessGrant.deleteMany({ where: { customerId: f.customerId, subject: lead.subject, role: "team_lead" } });
  await expect(updates.invitation(lead, locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.submitResponse(lead, locator, reply, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
});

it("NFR-REL-002: disabling and rotating issuance denies old locators and replay after explicit re-enable", async () => {
  const f = await captureFixture();
  await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID());
  await f.capture.processEngagements(1);
  const history = await f.capture.captureHistory(f.owner, f.projectId);
  if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
  const locator = history.entries[0]!.recipientPath!.split("/").at(-1)!;
  const command = { text: "Retained raw response", idempotencyKey: randomUUID() };
  const receipt = await f.capture.submitResponse(f.owner, locator, command, randomUUID());
  const previous = await db.projectUpdateIssuanceGate.findUniqueOrThrow({ where: { customerId: f.admin.customerId } });
  const nextEpoch = randomUUID();
  const audit = await db.auditEvent.create({ data: { customerId: f.admin.customerId, actor: "synthetic-operator",
    event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { enabled: false } } });
  expect(await db.$executeRaw`
    UPDATE public."ProjectUpdateIssuanceGate"
    SET "issuanceEnabled"=false, "issuanceEpoch"=${nextEpoch}::uuid, revision=revision+1,
      "changedAt"=date_trunc('milliseconds',clock_timestamp()), "auditEventId"=${audit.id}::uuid
    WHERE "customerId"=${f.admin.customerId}::uuid AND revision=${previous.revision}
  `).toBe(1);
  await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(f.capture.submitResponse(f.owner, locator, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  expect((await f.capture.captureHistory(f.owner, f.projectId)).entries[0]).toMatchObject({
    status: "QUARANTINED", contentState: "RESTRICTED", body: null, recipientPath: null,
  });
  const enableAudit = await db.auditEvent.create({ data: { customerId: f.admin.customerId, actor: "synthetic-operator",
    event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { enabled: true } } });
  expect(await db.$executeRaw`
    UPDATE public."ProjectUpdateIssuanceGate"
    SET "issuanceEnabled"=true, revision=revision+1,
      "changedAt"=date_trunc('milliseconds',clock_timestamp()), "auditEventId"=${enableAudit.id}::uuid
    WHERE "customerId"=${f.admin.customerId}::uuid AND revision=${previous.revision + 1}
  `).toBe(1);
  f.configuration.issuanceEpoch = nextEpoch;
  await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(f.capture.submitResponse(f.owner, locator, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  const retained = (await f.capture.captureHistory(f.owner, f.projectId)).entries[0]!;
  expect(retained).toMatchObject({ status: "QUARANTINED", contentState: "PRESENT", recipientPath: null });
  expect(retained.body).toContain("No Jira change");
  expect(retained.responses).toEqual([expect.objectContaining({ id: receipt.responseId, text: command.text, state: "UNCONFIRMED" })]);
  expect(await db.projectUpdateResponse.count({ where: { requestId: retained.requestId } })).toBe(1);
  const active = (await f.capture.captureHistory(f.admin, f.projectId)).engagement!;
  const change = { expectedEngagementGeneration: active.generation, expectedPolicyRevision: active.policyRevision };
  const replacement = await f.capture.beginCaptureGeneration(f.admin, f.projectId, change, randomUUID());
  expect(replacement.mode).toBe("CAPTURE");
  await expect(f.capture.beginCaptureGeneration(f.admin, f.projectId, change, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.capture.beginCaptureGeneration(f.admin, f.projectId, { ...change,
    expectedEngagementGeneration: active.generation + 1 }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  await f.retryEligible();
  await f.capture.processEngagements(1);
  const recovered = await f.capture.captureHistory(f.owner, f.projectId);
  const fresh = recovered.entries.find((entry) => entry.status === "ACTIVE")!;
  expect(fresh.stageKind).toBe("REQUEST");
  expect(fresh.recipientPath).not.toBe(history.entries[0]!.recipientPath);
  await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
  expect((await f.capture.invitation(f.owner, fresh.recipientPath!.split("/").at(-1)!)).responses).toEqual([]);
});
it("NFR-SEC-005: raw history intersects frozen reviewers with current configuration and grants", async () => {
  const f = await captureFixture();
  await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID());
  await f.capture.processEngagements(1);
  const initial = (await f.capture.captureHistory(f.owner, f.projectId)).entries;
  if ([0, 6].includes(new Date().getUTCDay())) { expect(initial).toEqual([]); return; }
  const locator = initial[0]!.recipientPath!.split("/").at(-1)!;
  await f.capture.submitResponse(f.owner, locator, { text: "Private unconfirmed reviewer fixture", idempotencyKey: randomUUID() }, randomUUID());
  expect((await f.capture.captureHistory(f.admin, f.projectId)).entries[0]!.responses).toHaveLength(1);
  f.configuration.responseReviewerSubjects = [];
  const restricted = (await f.capture.captureHistory(f.admin, f.projectId)).entries[0];
  expect(restricted).toMatchObject({
    contentState: "RESTRICTED", body: null, responses: [], recipientPath: null,
  });
  expect(restricted).not.toHaveProperty("contentExpiresAt");
  expect((await f.capture.invitation(f.owner, locator)).responses).toHaveLength(1);
  const added: Actor = { ...f.admin, subject: "new-reviewer-" + randomUUID() };
  await db.accessGrant.create({ data: { customerId: added.customerId, subject: added.subject,
    role: "pmo_admin", scopeType: "project", scopeId: f.projectId } });
  f.configuration.responseReviewerSubjects = [f.admin.subject, added.subject];
  expect((await f.capture.captureHistory(added, f.projectId)).entries[0]).toMatchObject({
    contentState: "RESTRICTED", body: null, responses: [],
  });
  await db.accessGrant.deleteMany({ where: { customerId: f.admin.customerId, subject: f.admin.subject } });
  await expect(f.capture.captureHistory(f.admin, f.projectId)).rejects.toMatchObject({ code: "DENIED" });
  expect((await f.capture.invitation(f.owner, locator)).responses).toHaveLength(1);
});

it("NFR-SEC-001/005: revoking a captured source denies invitation and replay and withholds raw history", async () => {
  const f = await captureFixture();
  const source = await f.append("project.status", new Date(f.now.getTime() - 7200000));
  const access = await f.facts.getSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId });
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: access!.revision, state: "AVAILABLE", readers: [f.admin.subject, f.service, f.owner.subject] }, { correlationId: randomUUID() });
  await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID());
  await f.capture.processEngagements(1);
  const history = await f.capture.captureHistory(f.owner, f.projectId);
  if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
  const locator = history.entries[0]!.recipientPath!.split("/").at(-1)!;
  expect((await f.capture.invitation(f.owner, locator)).body).toContain("Private synthetic value");
  const command = { text: "Private raw source-linked response", idempotencyKey: randomUUID() };
  await f.capture.submitResponse(f.owner, locator, command, randomUUID());
  const current = await f.facts.getSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId });
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: current!.revision, state: "REVOKED", readers: [] }, { correlationId: randomUUID() });
  await expect(f.capture.invitation(f.owner, locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(f.capture.submitResponse(f.owner, locator, command, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  for (const viewer of [f.owner, f.admin])
    expect((await f.capture.captureHistory(viewer, f.projectId)).entries[0]).toMatchObject({
      contentState: "RESTRICTED", body: null, responses: [], recipientPath: null,
    });
  expect(await db.projectUpdateResponse.count({ where: { requestId: history.entries[0]!.requestId } })).toBe(1);
});

it.each(["partial-source", "pm-zone"] as const)(
  "FR-ESC-006: %s replanning after capture retains a fresh owner request", async (cause) => {
    const f = await captureFixture();
    const initial = (await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
    await f.capture.processEngagements(1);
    const original = (await f.capture.captureHistory(f.owner, f.projectId)).entries;
    if ([0, 6].includes(new Date().getUTCDay())) { expect(original).toEqual([]); return; }
    const oldLocator = original[0]!.recipientPath!.split("/").at(-1)!;
    let current = f.capture;
    if (cause === "partial-source") {
      const source = await f.append("project.status");
      const access = await f.facts.getSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId });
      await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
        expectedRevision: access!.revision, state: "AVAILABLE", readers: [f.admin.subject, f.service, f.owner.subject] }, { correlationId: randomUUID() });
    } else {
      current = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, {
        ...f.zones, recipientTimeZones: [{ subject: "synthetic-owner-1", timeZone: "Asia/Kolkata" }],
      }, () => ({ globalShadowMode: "false", configuration: f.configuration }));
    }
    await current.assess(f.admin, f.projectId, randomUUID());
    const engagement = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } });
    expect(engagement.generation).toBe(2);
    expect(engagement.sourceSatisfiedFactTypes).toEqual(cause === "partial-source" ? ["project.status"] : []);
    const replacements = await db.projectUpdateStage.findMany({ where: { engagementId: initial.engagementId, generation: 2 } });
    expect(replacements).toHaveLength(5);
    expect(replacements.filter((entry) => entry.kind === "REQUEST")).toHaveLength(1);
    expect(replacements.every((entry) => entry.factTypes.includes("project.forecast"))).toBe(true);
    await expect(current.invitation(f.owner, oldLocator)).rejects.toMatchObject({ code: "DENIED" });
    await f.retryEligible();
    await current.processEngagements(1);
    const next = (await current.captureHistory(f.owner, f.projectId)).entries.find((entry) => entry.status === "ACTIVE")!;
    expect(next.stageKind).toBe("REQUEST");
    expect(next.recipientPath).not.toBe(original[0]!.recipientPath);
    const view = await current.invitation(f.owner, next.recipientPath!.split("/").at(-1)!);
    expect(view.requiredFacts.map((entry) => entry.factType).sort()).toEqual(cause === "partial-source"
      ? ["project.forecast"] : ["project.forecast", "project.status"]);
    expect(view.responses).toEqual([]);
    expect(await db.projectUpdateCapturedRequest.count({ where: { customerId: f.admin.customerId, projectId: f.projectId } })).toBe(2);
  });

it("FR-UPD-010 / FR-ESC-006: same-mask source recovery preserves the request prepared during an UNKNOWN replan", async () => {
  const f = await captureFixture();
  const initial = (await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
  await f.capture.processEngagements(1);
  const original = (await f.capture.captureHistory(f.owner, f.projectId)).entries;
  if ([0, 6].includes(new Date().getUTCDay())) { expect(original).toEqual([]); return; }
  // A stale authorized fact remains unresolved, so revocation and restoration
  // change source availability without changing the unresolved fact mask.
  const source = await f.append("project.status", new Date(f.now.getTime() - 7200000));
  let access = await f.facts.getSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId });
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: access!.revision, state: "REVOKED", readers: [] }, { correlationId: randomUUID() });
  const current = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, {
    ...f.zones, recipientTimeZones: [{ subject: "synthetic-owner-1", timeZone: "Asia/Kolkata" }],
  }, () => ({ globalShadowMode: "false", configuration: f.configuration }));
  await current.assess(f.admin, f.projectId, randomUUID());
  const blocked = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } });
  expect(blocked).toMatchObject({ generation: 2, sourceSatisfiedFactTypes: [] });
  const assessment = await db.projectUpdateAssessment.findUniqueOrThrow({ where: { id: blocked.sourceAssessmentId! } });
  expect(assessment.result).toMatchObject({ engagementFacts: expect.arrayContaining([
    expect.objectContaining({ factType: "project.status", state: "UNRESOLVED", sourceState: "UNKNOWN" }),
  ]) });
  const prepared = await db.projectUpdateStage.findMany({ where: { engagementId: initial.engagementId, generation: 2 } });
  expect(prepared).toHaveLength(5);
  const request = prepared.filter((stage) => stage.kind === "REQUEST");
  expect(request).toHaveLength(1);
  expect([...request[0]!.factTypes].sort()).toEqual(["project.forecast", "project.status"]);
  expect(await db.projectUpdateCapturedRequest.count({ where: { stageId: request[0]!.id } })).toBe(0);
  await expect(current.invitation(f.owner, original[0]!.recipientPath!.split("/").at(-1)!))
    .rejects.toMatchObject({ code: "DENIED" });
  access = await f.facts.getSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId });
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: access!.revision, state: "AVAILABLE", readers: [f.admin.subject, f.service, f.owner.subject] },
    { correlationId: randomUUID() });
  await current.assess(f.admin, f.projectId, randomUUID());
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } }))
    .toMatchObject({ generation: 2, sourceSatisfiedFactTypes: [] });
  expect(await db.projectUpdateStage.findMany({ where: { engagementId: initial.engagementId, generation: 2 } })).toEqual(prepared);
  await f.retryEligible();
  expect(await current.processEngagements(1)).toBe(1);
  const captured = await db.projectUpdateCapturedRequest.findMany({ where: { stageId: request[0]!.id } });
  expect(captured).toHaveLength(1);
  const active = (await current.captureHistory(f.owner, f.projectId)).entries.find((entry) => entry.status === "ACTIVE")!;
  expect(active.stageKind).toBe("REQUEST");
  const view = await current.invitation(f.owner, active.recipientPath!.split("/").at(-1)!);
  expect(view.requiredFacts.map((entry) => entry.factType).sort()).toEqual(["project.forecast", "project.status"]);
  expect(view.responses).toEqual([]);
  expect(await db.projectUpdateCapturedRequest.count({ where: { projectId: f.projectId } })).toBe(2);
});

it("NFR-REL-002 / FR-ESC-006: epoch rotation cannot replace a still-claimed capture generation", async () => {
  const f = await captureFixture();
  const initial = (await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
  const stage = await db.projectUpdateStage.findFirstOrThrow({ where: { engagementId: initial.engagementId, kind: "REQUEST" } });
  const pending = await db.projectUpdateOutbox.findFirstOrThrow({ where: { stageId: stage.id } });
  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
    const audit = await tx.auditEvent.create({ data: { customerId: f.admin.customerId, actor: f.service,
      event: "project_update.stage.claimed", correlationId: randomUUID(), detail: { stageId: stage.id, mode: "CAPTURE" } } });
    expect(await tx.$executeRawUnsafe(`UPDATE public."ProjectUpdateOutbox" SET state='CLAIMED',
      "claimGeneration"="claimGeneration"+1,"leaseUntil"=clock_timestamp()+interval '2 minutes',
      "auditEventId"=$2::uuid WHERE id=$1::uuid AND state='READY' AND "availableAt"<=clock_timestamp()`,
      pending.id, audit.id)).toBe(1);
  });
  const previous = await db.projectUpdateIssuanceGate.findUniqueOrThrow({ where: { customerId: f.admin.customerId } });
  const epoch = randomUUID();
  const audit = await db.auditEvent.create({ data: { customerId: f.admin.customerId, actor: "synthetic-operator",
    event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { enabled: false } } });
  expect(await db.$executeRaw`
    UPDATE public."ProjectUpdateIssuanceGate"
    SET "issuanceEpoch"=${epoch}::uuid,"issuanceEnabled"=false,revision=revision+1,
      "changedAt"=date_trunc('milliseconds',clock_timestamp()),"auditEventId"=${audit.id}::uuid
    WHERE "customerId"=${f.admin.customerId}::uuid AND revision=${previous.revision}
  `).toBe(1);
  const enableAudit = await db.auditEvent.create({ data: { customerId: f.admin.customerId, actor: "synthetic-operator",
    event: "project_update.issuance.changed", correlationId: randomUUID(), detail: { enabled: true } } });
  expect(await db.$executeRaw`
    UPDATE public."ProjectUpdateIssuanceGate"
    SET "issuanceEnabled"=true,revision=revision+1,
      "changedAt"=date_trunc('milliseconds',clock_timestamp()),"auditEventId"=${enableAudit.id}::uuid
    WHERE "customerId"=${f.admin.customerId}::uuid AND revision=${previous.revision + 1}
  `).toBe(1);
  const current = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: { ...f.configuration, issuanceEpoch: epoch } }));
  const beforeStages = await stages(initial.engagementId), beforeOutbox = await outbox(initial.engagementId);
  const beforeEngagement = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } });
  const auditCount = await db.auditEvent.count({ where: { customerId: f.admin.customerId } });
  await expect(current.beginCaptureGeneration(f.admin, f.projectId,
    { expectedEngagementGeneration: 1, expectedPolicyRevision: 1 }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect(await stages(initial.engagementId)).toEqual(beforeStages);
  expect(await outbox(initial.engagementId)).toEqual(beforeOutbox);
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } })).toEqual(beforeEngagement);
  expect(await db.auditEvent.count({ where: { customerId: f.admin.customerId } })).toBe(auditCount);
  expect(await db.projectUpdateCapturedRequest.count({ where: { projectId: f.projectId } })).toBe(0);
  expect(await db.projectUpdateDispatchAttempt.count({ where: { outboxId: pending.id, event: "CLAIMED" } })).toBe(1);
});

function captureFault(fragment: string | ((sql: string, values: unknown[]) => boolean), onFault?: () => void) {
  return {
    $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
      apiDatabase.$transaction(async (value) => {
        const tx = value as Parameters<Parameters<typeof db.$transaction>[0]>[0];
        return operation(new Proxy(tx, { get(target, key) {
          if (key === "$executeRawUnsafe") return async (sql: string, ...args: unknown[]) => {
            if (typeof fragment === "string" ? sql.includes(fragment) : fragment(sql, args)) {
              onFault?.();
              throw new Error("Synthetic capture precommit fault");
            }
            return target.$executeRawUnsafe(sql, ...args);
          };
          const selected = Reflect.get(target, key);
          return typeof selected === "function" ? selected.bind(target) : selected;
        } }));
      }, options),
  };
}

it.each(['INSERT INTO public."ProjectUpdateInvitation"', 'INSERT INTO public."ProjectUpdateRequestContent"'])(
  "NFR-REL-002: a fault at %s rolls back capture metadata, content and receipts", async (fragment) => {
    const f = await captureFixture();
    const activation = (await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
    if ([0, 6].includes(new Date().getUTCDay())) return;
    const before = await outbox(activation.engagementId);
    const broken = new DatabaseProjectUpdateRepository(captureFault(fragment) as never, f.service, f.zones,
      () => ({ globalShadowMode: "false", configuration: f.configuration }));
    await expect(broken.processEngagements(1)).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await outbox(activation.engagementId)).toEqual(before);
    for (const delegate of [db.projectUpdateCapturedRequest, db.projectUpdateInvitation,
      db.projectUpdateRequestContent, db.projectUpdateResponse, db.projectUpdateResponseContent])
      expect(await delegate.count({ where: { customerId: f.admin.customerId, projectId: f.projectId } })).toBe(0);
    expect(await db.auditEvent.count({ where: { customerId: f.admin.customerId, actor: f.service } })).toBe(0);
    await f.retryEligible();
    await f.capture.processEngagements(1);
    expect((await f.capture.captureHistory(f.owner, f.projectId)).entries).toHaveLength(1);
  });

it("NFR-REL-002: response-content failure rolls back metadata and audit before idempotent retry", async () => {
  const f = await captureFixture();
  await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID());
  await f.capture.processEngagements(1);
  const history = await f.capture.captureHistory(f.owner, f.projectId);
  if ([0, 6].includes(new Date().getUTCDay())) { expect(history.entries).toEqual([]); return; }
  const locator = history.entries[0]!.recipientPath!.split("/").at(-1)!;
  const broken = new DatabaseProjectUpdateRepository(captureFault('INSERT INTO public."ProjectUpdateResponseContent"') as never,
    f.service, f.zones, () => ({ globalShadowMode: "false", configuration: f.configuration }));
  const correlationId = randomUUID(), command = { text: "Atomic unconfirmed retry", idempotencyKey: randomUUID() };
  await expect(broken.submitResponse(f.owner, locator, command, correlationId)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await db.projectUpdateResponse.count({ where: { requestId: history.entries[0]!.requestId } })).toBe(0);
  expect(await db.auditEvent.count({ where: { correlationId } })).toBe(0);
  const receipt = await f.capture.submitResponse(f.owner, locator, command, randomUUID());
  expect(await f.capture.submitResponse(f.owner, locator, command, randomUUID())).toEqual(receipt);
  expect((await f.capture.invitation(f.owner, locator)).responses).toHaveLength(1);
});
const stages = (engagementId: string) => db.projectUpdateStage.findMany({ where: { engagementId } });
const outbox = async (engagementId: string) => {
  const ids = (await stages(engagementId)).map((stage) => stage.id);
  return db.projectUpdateOutbox.findMany({ where: { stageId: { in: ids } } });
};

it("FR-ESC-006: a shared owner and PM get one escalation and the authorized PM history", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, sharedRecipient: true });
  const { customerId, projectId, engagementId, request, reminder, secondReminder, escalation } = f;
  const capture = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }));
  const planned = (await stages(engagementId)).filter(({ kind }) => kind === "ESCALATION");
  expect(planned).toMatchObject([{ id: escalation.stageId, recipientSubject: f.pm.subject, recipientRole: "OWNER" }]);
  const intents = await outbox(engagementId);
  expect(intents).toHaveLength(4);
  expect(intents.filter(({ stageId }) => stageId === escalation.stageId)).toMatchObject([{ state: "CAPTURED" }]);

  const pmView = await capture.invitation(f.pm as Actor, escalation.locator);
  expect(pmView.requiredFacts.map(({ factType }) => factType)).toEqual(["project.forecast"]);
  expect(pmView.escalationContext).toMatchObject({ state: "AVAILABLE", originalRequestId: request.requestId,
    impact: { baseline: "2026-06-30", forecast: "2026-07-15", movementDays: 15 } });
  expect(pmView.escalationContext?.entries.map(({ requestId }) => requestId)).toEqual([
    request.requestId, reminder.requestId, secondReminder.requestId,
  ]);
  const ownerView = await capture.invitation(f.owner as Actor, escalation.locator);
  expect(ownerView.body).toBe(pmView.body);
  expect(ownerView.escalationContext).toBeNull();
  await db.accessGrant.deleteMany({ where: { customerId, scopeType: "project", scopeId: projectId,
    subject: f.pm.subject, role: "project_manager" } });
  await expect(capture.invitation(f.pm as Actor, escalation.locator)).rejects.toMatchObject({ code: "DENIED" });
  expect(await capture.invitation(f.owner as Actor, escalation.locator)).toEqual(ownerView);
});

it("AC-UPD-006: a worker skips due reminders when confirmation commits after project selection", async () => {
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, atlasApproval: true, atlasIntake: false, captureLaterStages: false,
  });
  const { customerId, projectId, engagementId } = f;
  const scope = { customerId, projectId };
  const boundary = () => ({ globalShadowMode: "false", configuration: f.configuration });
  const reviewer = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones, boundary);
  const reminder = (await stages(engagementId)).find((stage) => stage.kind === "REMINDER" && stage.ordinal === 1)!;
  const reminderOutbox = () => db.projectUpdateOutbox.findFirstOrThrow({ where: { ...scope, stageId: reminder.id } });
  const ready = await reminderOutbox();
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  expect(ready).toMatchObject({ state: "READY", claimGeneration: 0, handoffAt: null });
  expect(ready.availableAt.getTime()).toBeLessThan(clock!.now.getTime());

  const { requestId } = f.request;
  const { id: responseId } = await db.projectUpdateResponse.findFirstOrThrow({ where: { ...scope, requestId } });
  expect(await db.projectUpdateCapturedRequest.count({ where: scope })).toBe(1);
  const confirmationId = randomUUID(), wakeId = randomUUID();
  let transactions = 0;
  const dbWithConfirmation = { ...apiDatabase, $transaction: async (...args: Parameters<typeof apiDatabase.$transaction>) => {
    const result = await apiDatabase.$transaction(...args);
    if (++transactions === 1) {
      expect(result).toBe(projectId);
      expect(await reminderOutbox()).toEqual(ready);
      const receipts = await reviewer.confirmCapturedFacts(f.admin as Actor, projectId, { requestId, responseId, facts: [
        { factType: "project.status", expectedRevision: 1, value: "Integration verification has resumed." },
        { factType: "project.forecast", expectedRevision: 1, value: "2026-12-08" },
      ] }, confirmationId);
      expect(receipts.map(({ factSatisfied }) => factSatisfied)).toEqual([true, true]);
      expect(await reminderOutbox()).toMatchObject({
        state: "SUPPRESSED", reason: "REQUIRED_FACTS_SATISFIED", claimGeneration: 0, handoffAt: null,
      });
    }
    return result;
  } };
  const worker = new DatabaseProjectUpdateRepository(dbWithConfirmation as never, f.service, f.zones, boundary);
  expect(await worker.processEngagements(1, wakeId, "42")).toBe(0);
  expect(transactions).toBe(2);
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } })).toMatchObject({
    state: "CLOSED", sourceSatisfiedFactTypes: ["project.forecast", "project.status"],
  });
  const intents = (await outbox(engagementId)).filter((row) => row.stageId !== f.request.stageId);
  expect(intents).toHaveLength(4);
  expect(intents.every((intent) => intent.state === "SUPPRESSED" && intent.claimGeneration === 0 && !intent.handoffAt)).toBe(true);
  expect(await db.projectUpdateDispatchAttempt.count({
    where: { outboxId: { in: intents.map(({ id }) => id) }, event: "CLAIMED" },
  })).toBe(0);
  expect(await db.projectUpdateCapturedRequest.count({ where: scope })).toBe(1);
});

it("AC-UPD-009 / FAIL-011: a PM escalation reply can satisfy one fact and leave the lead follow-up for the other", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, atlasApproval: true, atlasIntake: false,
    includeTeamLead: true, reviewerOwnsForecast: true });
  const { customerId, projectId, engagementId } = f;
  const scope = { customerId, projectId };
  const admin = f.admin as Actor, pm = f.pm as Actor, owner = f.owner as Actor;
  const forecast = { factType: "project.forecast", expectedRevision: 1, value: "2026-12-08" };
  const choice = "Forecast: " + forecast.value;
  const configuration = { ...f.configuration, responseChoices: [choice] };
  const interpret = vi.fn(async () => ({ suggestions: [] }));
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration }), false, {
      metadata: { provider: "FIXTURE", model: "fixture-model", promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1" },
      interpret,
    });
  const { requestId, locator, capturedAt, stageId } = f.escalation!;
  const original = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } });
  const pendingIds = (await stages(engagementId)).filter(({ ordinal }) => ordinal === 5).map(({ id }) => id);
  const attempts = () => db.projectUpdateOutbox.findMany({ where: { ...scope, stageId: { in: pendingIds } },
    orderBy: { id: "asc" } });
  const before = await attempts();
  expect(before).toHaveLength(3);
  for (const row of before) expect(row).toMatchObject({ state: "READY", claimGeneration: 0 });
  expect((await outbox(engagementId)).find((row) => row.stageId === stageId)).toMatchObject({ state: "CAPTURED" });

  const view = await updates.invitation(pm, locator);
  expect(view.responseChoices).toEqual([choice]);
  const correctsResponseId = view.responses[0]!.id;
  const reply = { text: choice, correctsResponseId, responseType: "CONFIGURED_CHOICE", idempotencyKey: randomUUID() };
  await expect(updates.submitResponse(owner, locator, reply, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  const saved = await updates.submitResponse(pm, locator, reply, randomUUID());
  expect(saved).toMatchObject({ requestId, state: "UNCONFIRMED" });
  expect(Date.parse(saved.receivedAt)).toBeGreaterThanOrEqual(Date.parse(capturedAt));
  expect(await attempts()).toEqual(before);

  const confirmation = { requestId, responseId: saved.responseId, facts: [forecast] };
  await expect(updates.confirmCapturedFacts(pm, projectId, confirmation, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  const review = (await updates.captureHistory(admin, projectId)).entries.find((entry) => entry.requestId === requestId);
  expect(review?.forecastReview).toMatchObject({ state: "PENDING", responseId: saved.responseId, suggestedValue: forecast.value });
  expect(review?.interpretationAvailable).toBeUndefined();
  await expect(updates.interpretCapturedReply(admin, projectId, { requestId, responseId: saved.responseId }, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  expect(interpret).not.toHaveBeenCalled();
  await updates.requestCapturedStatusClarification(admin, projectId,
    { requestId, responseId: saved.responseId, factType: "project.status" }, randomUUID());
  expect((await updates.invitation(pm, locator)).clarification).toMatchObject({ responseId: saved.responseId });
  const [confirmed] = await updates.confirmCapturedFacts(admin, projectId, confirmation, randomUUID());
  expect(confirmed).toMatchObject({ factType: forecast.factType, responseId: saved.responseId, factSatisfied: true });
  expect(Date.parse(confirmed!.confirmedAt)).toBeGreaterThanOrEqual(Date.parse(saved.receivedAt));

  for (const row of await attempts()) expect(row).toMatchObject({
    state: "SUPPRESSED", reason: "REQUIRED_FACTS_SATISFIED", claimGeneration: 0, handoffAt: null,
  });
  const engagement = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } });
  expect(engagement).toMatchObject({ state: "ACTIVE", obligationId: original.obligationId,
    generation: original.generation + 1, sourceSatisfiedFactTypes: [forecast.factType] });
  const remaining = (await stages(engagementId)).filter(({ generation }) => generation === engagement.generation);
  expect(remaining).toHaveLength(4);
  expect(remaining.map(({ factTypes }) => factTypes)).toEqual(Array.from({ length: 4 }, () => ["project.status"]));
  expect(remaining.filter(({ ordinal }) => ordinal === 5).map(({ replacesStageId }) => replacesStageId).sort())
    .toEqual(pendingIds.sort());
  expect(remaining).toContainEqual(expect.objectContaining({ kind: "REQUEST", recipientSubject: owner.subject }));

  // Use the worker's real scheduling query under the API role. The
  // synthetic clock need not elapse two business days to verify the anchor.
  const repository = updates as unknown as {
    captureSequenceWait: ProjectUpdateRepositorySource["captureSequenceWait"];
    loadPolicy: ProjectUpdateRepositorySource["loadPolicy"];
    pendingStages: ProjectUpdateRepositorySource["pendingStages"];
  };
  const worker = { customerId, subject: f.service, roles: [] };
  const leadSchedule = () => apiDatabase.$transaction(async (tx) => {
    const policy = (await repository.loadPolicy(tx as never, customerId, projectId))!;
    const stage = (await repository.pendingStages(tx as never, worker, projectId, engagementId))
      .find(({ recipientRole }) => recipientRole === "TEAM_LEAD")!;
    return { stage, eligibleAt: await repository.captureSequenceWait(tx as never, worker, projectId, stage, policy, owner.subject) };
  }, undefined);
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  const retryDelay = Date.parse((await leadSchedule()).eligibleAt!) - clock!.now.getTime();
  expect(retryDelay).toBeGreaterThanOrEqual(300000);
  expect(retryDelay).toBeLessThan(360000);
  expect(await processOnBusinessDay(updates)).toBeGreaterThan(0);
  const clarification = await db.projectUpdateCapturedRequest.findFirstOrThrow({
    where: { ...scope, stageId: remaining.find(({ kind }) => kind === "REQUEST")!.id },
  });
  expect(clarification.requiredFacts).toMatchObject([{ factType: "project.status" }]);
  const { stage, eligibleAt } = await leadSchedule();
  const planned = planProjectUpdateRecipientStage({
    kind: stage.kind, ordinal: stage.ordinal, businessDayOffset: 2, recipientRole: stage.recipientRole,
    recipientSubject: stage.recipientSubject, logicalDueAt: stage.logicalDueAt, anchorAt: capturedAt,
    recipientTimeZone: stage.timeZone, projectTimeZone: "UTC", customerTimeZone: "UTC",
    quietHoursStartLocal: null, quietHoursEndLocal: null,
  });
  expect(eligibleAt).toBe(planned.scheduledAt);
});

it("FR-ESC-007: an authorized PMO pauses, resumes and closes the current update cycle", async () => {
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, atlasApproval: true, atlasIntake: false, captureLaterStages: false,
  });
  const { customerId, projectId, engagementId } = f;
  const scope = { customerId, projectId };
  const admin = f.admin as Actor, owner = f.owner as Actor;
  const boundary = () => ({ globalShadowMode: "false", configuration: f.configuration });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones, boundary);
  const status = async () => (await updates.captureHistory(admin, projectId)).engagementStatus!;
  const initial = await status();
  expect(initial).toMatchObject({ engagementId, state: "ACTIVE" });
  const pause = { engagementId, expectedAuditEventId: initial.auditEventId, action: "PAUSE" as const, reason: "Owner unavailable." };
  expect((await updates.captureHistory(owner, projectId)).engagementStatus).toBeUndefined();
  await expect(updates.controlEngagement(owner, projectId, pause, randomUUID())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(updates.controlEngagement({ ...admin, subject: "unassigned-pmo" }, projectId, pause, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.controlEngagement(admin, projectId, { ...pause, reason: " " }, randomUUID()))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const pauseRequest = randomUUID();
  expect(await updates.controlEngagement(admin, projectId, pause, pauseRequest)).toMatchObject({ state: "PAUSED" });
  await expect(updates.controlEngagement(admin, projectId, pause, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.invitation(owner, f.request.locator)).rejects.toMatchObject({ code: "DENIED" });
  expect(await updates.processEngagements(1)).toBeGreaterThan(0);
  expect(await outbox(engagementId)).toEqual(expect.arrayContaining([
    expect.objectContaining({ state: "READY", reason: "ENGAGEMENT_PAUSED", handoffAt: null }),
  ]));
  expect(await db.projectUpdateCapturedRequest.count({ where: scope })).toBe(1);

  const paused = await status();
  expect(paused.state).toBe("PAUSED");
  const resumed = await updates.controlEngagement(admin, projectId, {
    engagementId, expectedAuditEventId: paused.auditEventId, action: "RESUME", reason: "Owner has returned.",
  }, randomUUID());
  expect(resumed.state).toBe("ACTIVE");
  expect((await updates.invitation(owner, f.request.locator)).requestId).toBe(f.request.requestId);

  const closed = await updates.controlEngagement(admin, projectId, {
    engagementId, expectedAuditEventId: resumed.auditEventId, action: "CLOSE", reason: "This cycle is complete.",
  }, randomUUID());
  expect(closed).toEqual(await status());
  expect(closed.state).toBe("CLOSED");
  const intents = (await outbox(engagementId)).filter((row) => row.stageId !== f.request.stageId);
  expect(intents).toHaveLength(4);
  expect(intents.every((intent) => intent.state === "SUPPRESSED" && intent.reason === "OBLIGATION_ENDED" && !intent.handoffAt)).toBe(true);
  await expect(updates.invitation(owner, f.request.locator)).rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.controlEngagement(admin, projectId, {
    engagementId, expectedAuditEventId: closed.auditEventId, action: "RESUME", reason: "Reopen old cycle.",
  }, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  expect((await updates.latest(admin, projectId))?.obligation).toBeNull();
  expect((await updates.assess(admin, projectId, randomUUID())).obligation).toBeNull();
  expect(await db.projectUpdateCapturedRequest.count({ where: scope })).toBe(1);
  expect((await updates.projectWorkflowAudit(admin, projectId, { correlationId: pauseRequest })).entries).toMatchObject([
    { id: expect.any(String), actorKind: "human", engagementChange: { action: "PAUSE", reason: pause.reason } },
  ]);

  const oldCycle = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } });
  const refreshedAt = new Date(oldCycle.changedAt.getTime() + 1000);
  const facts = new DatabaseProjectFactRepository(birthDatabase(undefined, refreshedAt) as never);
  for (const [factType, value] of [
    ["project.status", { type: "text", value: "Access review completed." }],
    ["project.forecast", { type: "date", value: "2026-12-15" }],
  ] as const) {
    const fact = await db.projectFact.findFirstOrThrow({ where: { ...scope, factType } });
    await facts.appendHumanStatement(admin, { projectId, factType, value, expectedRevision: fact.revision,
      idempotencyKey: randomUUID(), effectiveAt: refreshedAt.toISOString(), originalStatement: "Authorized follow-up update." },
    { correlationId: randomUUID() });
  }
  // The scheduler missed the entire fresh period after the new update.
  const clock = vi.spyOn(updates as unknown as { now(tx: unknown): Promise<Date> }, "now")
    .mockResolvedValue(new Date(refreshedAt.getTime() + 8 * 86400000));
  try {
    const later = await updates.assess(admin, projectId, randomUUID());
    expect(later.freshness).toMatchObject({ state: "STALE", sourceDate: refreshedAt.toISOString() });
    expect(later.obligation).toMatchObject({ id: expect.any(String), state: "OPEN" });
    expect(later.obligation?.id).not.toBe(oldCycle.obligationId);
    expect(await status()).toBeUndefined();
  } finally { clock.mockRestore(); }
});

it("FR-UPD-011: the recipient can record cadence requests for their configured PM and scoped PMO", async () => {
  const delegateSubject = "synthetic-delegate";
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, atlasApproval: true, atlasIntake: false, captureLaterStages: false, delegateSubject,
  });
  const { customerId, projectId, engagementId } = f;
  const scope = { customerId, projectId };
  const owner = f.owner as Actor, admin = f.admin as Actor, pm = f.pm as Actor;
  const runtimeDb = { ...apiDatabase, $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
    apiDatabase.$transaction(async (tx) => {
      await (tx as typeof db).$executeRawUnsafe("SET LOCAL TIME ZONE 'Asia/Kolkata'");
      return operation(tx);
    }, options),
  };
  const updates = new DatabaseProjectUpdateRepository(runtimeDb as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }));
  const { locator, requestId } = f.request;
  const responses = await db.projectUpdateResponse.count({ where: scope });
  const before = await outbox(engagementId);
  const absence = { idempotencyKey: randomUUID(), change: { kind: "ABSENCE", until: "2099-01-02" } };
  await expect(updates.submitCadenceRequest(pm, locator, absence, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.submitCadenceRequest(owner, locator, { ...absence, change: { kind: "ABSENCE", until: "2000-01-01" } }, randomUUID()))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const clock = async () => (await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now`)[0]!.now;
  const beforeWrite = await clock();
  const receipt = await updates.submitCadenceRequest(owner, locator, absence, randomUUID());
  expect(Date.parse(receipt.receivedAt)).toBeGreaterThanOrEqual(beforeWrite.getTime());
  expect(Date.parse(receipt.receivedAt)).toBeLessThanOrEqual((await clock()).getTime());
  expect(receipt).toMatchObject({ requestId, change: absence.change });
  expect(await updates.submitCadenceRequest(owner, locator, absence, randomUUID())).toEqual(receipt);
  await expect(updates.submitCadenceRequest(owner, locator, { ...absence, change: { kind: "REASSIGNMENT" } }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.submitCadenceRequest(owner, locator, { idempotencyKey: randomUUID(),
    change: { kind: "NOMINATION", delegateSubject: "unassigned-owner" } }, randomUUID())).rejects.toMatchObject({ code: "INVALID_REQUEST" });

  for (const change of [{ kind: "NOT_APPLICABLE" }, { kind: "REASSIGNMENT" }, { kind: "NOMINATION", delegateSubject }]) {
    const saved = await updates.submitCadenceRequest(owner, locator, { idempotencyKey: randomUUID(), change }, randomUUID());
    expect(saved.change).toEqual(change);
  }
  const latest = (await updates.invitation(owner, locator)).cadenceRequest;
  expect(latest).toMatchObject({ change: { kind: "NOMINATION", delegateSubject } });
  for (const reviewer of [pm, admin]) {
    const history = await updates.captureHistory(reviewer, projectId);
    expect(history.cadenceRequests).toEqual([{ ...latest, submittedBy: owner.subject }]);
  }
  expect((await updates.captureHistory(owner, projectId)).cadenceRequests).toBeUndefined();
  expect(await db.projectUpdateResponse.count({ where: scope })).toBe(responses);
  expect(await outbox(engagementId)).toEqual(before);
});

it("FR-UPD-011: authorized reassignment moves the open cycle and its pending stages to the delegate", async () => {
  const delegateSubject = "synthetic-delegate";
  const f = await seedEscalationHistory(url, {
    isolatedCustomer: true, atlasApproval: true, atlasIntake: false, captureLaterStages: false, delegateSubject,
  });
  const { customerId, projectId, engagementId } = f;
  const scope = { customerId, projectId };
  const owner = f.owner as Actor, admin = f.admin as Actor;
  const delegate: Actor = { customerId, subject: delegateSubject, roles: ["contributor"] };
  const boundary = () => ({ globalShadowMode: "false", configuration: f.configuration });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones, boundary);
  const status = (await updates.captureHistory(admin, projectId)).engagementStatus!;
  const initial = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } });
  expect((await updates.invitation(owner, f.request.locator)).requestId).toBe(f.request.requestId);
  const command = { engagementId, expectedAuditEventId: status.auditEventId, action: "REASSIGN" as const,
    delegateSubject, reason: "The alternate owner is covering this update." };
  await expect(updates.controlEngagement(owner, projectId, command, randomUUID())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(updates.controlEngagement(admin, projectId, { ...command, delegateSubject: "unassigned-user" }, randomUUID()))
    .rejects.toMatchObject({ code: "DENIED" });
  const pause = await updates.controlEngagement(admin, projectId, {
    engagementId, expectedAuditEventId: status.auditEventId, action: "PAUSE", reason: "Confirming coverage.",
  }, randomUUID());
  const approved = { ...command, expectedAuditEventId: pause.auditEventId };
  const before = await outbox(engagementId);
  let failedAtStage = false;
  const failingDb = { ...apiDatabase, $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
    apiDatabase.$transaction((tx) => operation(new Proxy(tx as typeof db, {
      get(target, key) {
        if (key === "$executeRawUnsafe") return (sql: string, ...args: unknown[]) => {
          if (sql.startsWith('INSERT INTO public."ProjectUpdateStage"')) {
            failedAtStage = true;
            throw new Error("Synthetic replacement-stage failure");
          }
          return target.$executeRawUnsafe(sql, ...args);
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    })), options),
  };
  const failing = new DatabaseProjectUpdateRepository(failingDb as never, f.service, f.zones, boundary);
  await expect(failing.controlEngagement(admin, projectId, approved, randomUUID())).rejects.toThrow();
  expect(failedAtStage).toBe(true);
  expect((await updates.captureHistory(admin, projectId)).engagementStatus).toEqual(pause);
  expect(await outbox(engagementId)).toEqual(before);

  const correlationId = randomUUID();
  expect(await updates.controlEngagement(admin, projectId, approved, correlationId))
    .toMatchObject({ engagementId, ownerSubject: delegateSubject, state: "ACTIVE" });
  const reassigned = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: engagementId } });
  expect(reassigned).toMatchObject({ obligationId: initial.obligationId, generation: initial.generation + 1, ownerSubject: delegateSubject });
  const preview = await updates.schedulePreview(admin, projectId);
  expect(preview.events.filter(({ kind }) => kind === "REQUEST" || kind === "REMINDER").map(({ recipientSubject }) => recipientSubject))
    .toEqual([delegateSubject, delegateSubject, delegateSubject]);
  const allStages = await stages(engagementId);
  const replacements = allStages.filter(({ generation }) => generation === reassigned.generation);
  expect(replacements).toHaveLength(5);
  expect(replacements.filter(({ recipientRole }) => recipientRole === "OWNER").map(({ recipientSubject }) => recipientSubject))
    .toEqual(Array.from({ length: 4 }, () => delegateSubject));
  expect((await outbox(engagementId)).filter(({ id }) => before.some((intent) => intent.id === id && intent.stageId !== f.request.stageId)))
    .toEqual(Array.from({ length: 4 }, () => expect.objectContaining({ state: "SUPPRESSED", reason: "OWNER_CHANGED", handoffAt: null })));
  await expect(updates.invitation(owner, f.request.locator)).rejects.toMatchObject({ code: "DENIED" });
  expect(await processOnBusinessDay(updates)).toBeGreaterThan(0);
  const requestStage = replacements.find(({ kind }) => kind === "REQUEST")!;
  const captured = await db.projectUpdateCapturedRequest.findMany({ where: { ...scope, stageId: { in: replacements.map(({ id }) => id) } } });
  expect(captured).toMatchObject([{ stageId: requestStage.id, recipientSubject: delegateSubject }]);
  const invitation = await db.projectUpdateInvitation.findFirstOrThrow({ where: { ...scope, requestId: captured[0]!.id } });
  expect((await updates.invitation(delegate, invitation.locator)).requestId).toBe(captured[0]!.id);
  expect((await updates.projectWorkflowAudit(admin, projectId, { correlationId })).entries).toContainEqual(expect.objectContaining({
    actorKind: "human", engagementChange: { action: "REASSIGN", reason: approved.reason, delegateSubject },
  }));
});

async function assertCalendarOutcome(engagementId: string) {
  const ids = (await outbox(engagementId)).map((row) => row.id);
  const claimed = await db.projectUpdateDispatchAttempt.findMany({ where: {
    outboxId: { in: ids }, event: "CLAIMED",
  } });
  expect(claimed).toHaveLength(1);
  const outcome = await db.projectUpdateOutbox.findUniqueOrThrow({ where: { id: claimed[0].outboxId } });
  const weekend = [0, 6].includes(claimed[0].recordedAt.getUTCDay());
  expect(outcome).toMatchObject({ state: weekend ? "READY" : "SUPPRESSED",
    reason: weekend ? "WEEKEND" : "SHADOW_MODE", claimGeneration: 1, handoffAt: null });
  const history = await db.projectUpdateDispatchAttempt.findMany({ where: { outboxId: outcome.id } });
  expect(history.map((row) => row.event).sort()).toEqual(
    ["CLAIMED", "ENQUEUED", weekend ? "RELEASED" : "SUPPRESSED"].sort());
  if (weekend) expect(outcome.availableAt.getTime()).toBeGreaterThan(claimed[0].recordedAt.getTime());
}

it("INT-AUD-008: records a source conflict after an Atlas attempt starts", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, atlasApproval: true, atlasIntake: false });
  const { customerId, projectId } = f;
  const owner = f.owner as Actor, pm = f.pm as Actor, admin = f.admin as Actor;
  const reply = await db.projectUpdateResponse.findFirstOrThrow({ where: { requestId: f.request.requestId } });
  const options = () => ({ globalShadowMode: "false", configuration: f.configuration });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones, options, true);
  const { approvalId } = await updates.confirmAtlasReply(owner, f.request.locator,
    { responseId: reply.id, accessStatus: "ACCESS_PENDING" }, randomUUID());
  await updates.decideAtlasApproval(pm, projectId, { approvalId, decision: "APPROVED" }, randomUUID());

  const correlationId = randomUUID();
  const currentComment = "Infrastructure revised its access verification plan.";
  let insertFixtureChange = true;
  const dispatchDatabase = { ...apiDatabase, $transaction: async (...args: Parameters<typeof apiDatabase.$transaction>) => {
    const result = await apiDatabase.$transaction(...args);
    if (insertFixtureChange) {
      insertFixtureChange = false;
      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM public."Project" WHERE "customerId"=${customerId}::uuid
          AND id=${projectId}::uuid FOR UPDATE`;
        await tx.auditEvent.create({ data: {
          customerId, actor: "atlas-jira-fixture", event: "atlas_demo.fixture.changed", correlationId: randomUUID(),
          detail: { projectId, fixtureRevision: 1, comment: currentComment },
        } });
      });
    }
    return result;
  } };
  const dispatch = new DatabaseProjectUpdateRepository(dispatchDatabase as never, f.service, f.zones, options, true);
  await expect(dispatch.recordAtlasComment(pm, projectId, { approvalId }, correlationId))
    .rejects.toMatchObject({ code: "CONFLICT" });

  const audit = await updates.atlasCommentAudit(admin, projectId, { approvalId });
  const attempt = audit.entries.find(({ event }) => event === atlasCommentAuditEvents.attempt);
  expect(audit.entries).toHaveLength(3);
  expect(attempt).toBeDefined();
  expect(audit.entries).toContainEqual(expect.objectContaining({
    event: atlasCommentAuditEvents.conflicted, outcome: "SOURCE_CONFLICT", errorClass: "SOURCE_CHANGED",
    approvalId, actor: pm.subject, attemptId: attempt!.id, decisionId: attempt!.decisionId, correlationId,
    sourceRevision: 0, fixtureRevision: null,
  }));
  const replacement = (await updates.atlasApproval(pm, projectId))!;
  expect(replacement).toMatchObject({
    replacesApprovalId: approvalId, sourceRevision: 1, currentComment, decision: "PENDING", receipt: null,
  });
  await expect(updates.recordAtlasComment(pm, projectId, { approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.recordAtlasComment(pm, projectId, { approvalId: replacement.approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const effectCount = () => db.auditEvent.count({
    where: { customerId, event: "atlas_demo.fixture.comment_posted", detail: { path: ["projectId"], equals: projectId } },
  });
  expect(await effectCount()).toBe(0);
  await updates.decideAtlasApproval(pm, projectId, { approvalId: replacement.approvalId, decision: "APPROVED" }, randomUUID());
  await expect(updates.recordAtlasComment(pm, projectId, { approvalId: replacement.approvalId }, randomUUID()))
    .resolves.toMatchObject({ approvalId: replacement.approvalId, fixtureRevision: 2, result: "SIMULATED" });
  expect(await effectCount()).toBe(1);
});

it("INT-AUD-008: stops a claimed Atlas attempt when the PM loses access", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, atlasApproval: true, atlasIntake: false });
  const { customerId, projectId } = f;
  const owner = f.owner as Actor, pm = f.pm as Actor, admin = f.admin as Actor;
  const reply = await db.projectUpdateResponse.findFirstOrThrow({ where: { requestId: f.request.requestId } });
  const options = () => ({ globalShadowMode: "false", configuration: f.configuration });
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones, options, true);
  const { approvalId } = await updates.confirmAtlasReply(owner, f.request.locator,
    { responseId: reply.id, accessStatus: "ACCESS_PENDING" }, randomUUID());
  await updates.decideAtlasApproval(pm, projectId, { approvalId, decision: "APPROVED" }, randomUUID());
  const grant = await db.accessGrant.findFirstOrThrow({ where: { customerId, subject: pm.subject, role: "project_manager" } });
  let changeAccess = true;
  const dispatchDatabase = { ...apiDatabase, $transaction: async (...args: Parameters<typeof apiDatabase.$transaction>) => {
    const result = await apiDatabase.$transaction(...args);
    if (changeAccess) {
      changeAccess = false;
      await db.accessGrant.delete({ where: { id: grant.id } });
    }
    return result;
  } };
  const dispatch = new DatabaseProjectUpdateRepository(dispatchDatabase as never, f.service, f.zones, options, true);
  const correlationId = randomUUID();
  try {
    await expect(dispatch.recordAtlasComment(pm, projectId, { approvalId }, correlationId))
      .rejects.toMatchObject({ code: "DENIED" });
  } finally {
    if (!changeAccess) await db.accessGrant.create({ data: grant });
  }
  const audit = await updates.atlasCommentAudit(admin, projectId, { approvalId });
  const attempt = audit.entries.find(({ event }) => event === atlasCommentAuditEvents.attempt);
  expect(attempt).toBeDefined();
  expect(audit.entries).toContainEqual(expect.objectContaining({
    event: atlasCommentAuditEvents.blocked, outcome: "PREFLIGHT_BLOCKED", errorClass: "ACCESS_CHANGED",
    approvalId, attemptId: attempt!.id, decisionId: attempt!.decisionId, correlationId, sourceRevision: 0, fixtureRevision: null,
  }));
  const restored = await updates.atlasApproval(pm, projectId);
  expect(restored).toMatchObject({ approvalId, decision: "APPROVED", executionBlocked: true, receipt: null });
  expect(restored?.executionPending).toBeUndefined();
  await expect(updates.recordAtlasComment(pm, projectId, { approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect((await updates.atlasCommentAudit(admin, projectId, { approvalId })).entries).toEqual(audit.entries);
  expect(await db.auditEvent.count({ where: { customerId, event: "atlas_demo.fixture.comment_posted",
    detail: { path: ["projectId"], equals: projectId } } })).toBe(0);
});

it("AC-APP-003 / FR-APP-004: retains an Atlas comment rejection without creating a dispatch attempt", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, atlasApproval: true, atlasIntake: false });
  const { customerId, projectId } = f;
  const pm = f.pm as Actor, admin = f.admin as Actor;
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), true);
  const { id: responseId } = await db.projectUpdateResponse.findFirstOrThrow({ where: { requestId: f.request.requestId } });
  const { approvalId } = await updates.confirmAtlasReply(f.owner as Actor, f.request.locator,
    { responseId, accessStatus: "ACCESS_PENDING" }, randomUUID());
  expect(await updates.atlasApproval(pm, projectId)).toMatchObject({ approvalId, responseId, decision: "PENDING" });

  const command = { approvalId, decision: "REJECTED", reason: "Confirm the next access window before proposing a comment." };
  const requestId = randomUUID();
  const rejected = await updates.decideAtlasApproval(pm, projectId, command, requestId);
  expect(rejected).toMatchObject({ ...command, responseId, receipt: null });
  expect(await updates.atlasApproval(pm, projectId)).toMatchObject(rejected);
  await expect(updates.decideAtlasApproval(pm, projectId, command, randomUUID())).resolves.toEqual(rejected);
  await expect(updates.decideAtlasApproval(pm, projectId, { approvalId, decision: "APPROVED" }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  await expect(updates.recordAtlasComment(pm, projectId, { approvalId }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });

  const audit = await updates.atlasCommentAudit(admin, projectId, { approvalId, correlationId: requestId });
  expect(audit.entries).toEqual([expect.objectContaining({
    event: atlasCommentAuditEvents.decision, approvalId, outcome: "REJECTED", attemptId: null,
    actor: pm.subject, correlationId: requestId,
  })]);
  expect(JSON.stringify(audit)).not.toContain(command.reason);
  expect((await updates.atlasCommentAudit(admin, projectId, { approvalId })).entries).toEqual(audit.entries);
  expect(await db.auditEvent.count({ where: { customerId, event: "atlas_demo.fixture.comment_posted" } })).toBe(0);
});

it("AC-APP-001 / AC-APP-004: refreshes a stale Atlas diff before approval and blocks expired dispatch", async () => {
  const f = await seedEscalationHistory(url, { isolatedCustomer: true, atlasApproval: true, atlasIntake: false });
  const owner = f.owner as Actor, pm = f.pm as Actor;
  const reply = await db.projectUpdateResponse.findFirstOrThrow({ where: { requestId: f.request.requestId } });
  const project = f.projectId;
  const shadow = { blocks: vi.fn<DatabaseOutboundShadow["blocks"]>() };
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), true, undefined, undefined, null, shadow);
  const { approvalId: originalId } = await updates.confirmAtlasReply(owner, f.request.locator,
    { responseId: reply.id, accessStatus: "ACCESS_PENDING" }, randomUUID());
  const original = await updates.atlasApproval(pm, project);
  expect(original).toMatchObject({ approvalId: originalId, sourceRevision: 0, decision: "PENDING" });
  const sourceComment = "Infrastructure is preparing an access verification window.";
  await db.auditEvent.create({ data: { customerId: f.customerId, actor: "atlas-jira-fixture",
    event: "atlas_demo.fixture.changed", correlationId: randomUUID(),
    detail: { projectId: project, fixtureRevision: 1, comment: sourceComment },
  } });
  const staleDecision = { approvalId: originalId, decision: "APPROVED",
    proposedComment: "Access verification remains open.", reason: "Reviewed the earlier source revision." };
  const staleRequest = randomUUID();
  await expect(updates.decideAtlasApproval(pm, project, staleDecision, staleRequest))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.auditEvent.findMany({ where: { customerId: f.customerId, correlationId: staleRequest },
    select: { event: true },
  })).toEqual([{ event: "atlas_demo.proposal.refreshed" }]);
  const replacement = (await updates.atlasApproval(pm, project))!;
  expect(replacement).toMatchObject({ replacesApprovalId: originalId, responseId: reply.id, sourceRevision: 1,
    currentComment: sourceComment, proposedComment: original?.proposedComment, decision: "PENDING", receipt: null });
  expect(replacement.approvalId).not.toBe(originalId);
  await expect(updates.decideAtlasApproval(pm, project, staleDecision, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  const { approvalId } = replacement;
  const reason = "The owner confirmed the dependency is still open.";
  const decision = { approvalId, decision: "APPROVED", reason };
  await expect(updates.decideAtlasApproval(pm, project, { ...decision, reason: "   " }, randomUUID()))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const approval = await updates.decideAtlasApproval(pm, project, decision, randomUUID());
  expect(approval.reason).toBe(reason);
  const events = () => db.auditEvent.findMany({ where: { customerId: f.customerId,
    detail: { path: ["approvalId"], equals: approvalId } }, orderBy: { event: "asc" } });
  const approved = await events();
  expect(approved).toEqual([expect.objectContaining({ event: atlasCommentAuditEvents.decision })]);
  expect(approved[0]?.detail).not.toHaveProperty("reason");
  const reasons = () => db.auditEvent.findMany({ where: { customerId: f.customerId, actor: pm.subject,
    event: "atlas_demo.approval.reason_recorded", correlationId: approved[0]?.correlationId } });
  const savedReason = await reasons();
  expect(savedReason).toEqual([expect.objectContaining({ detail: expect.objectContaining({
    projectId: project, decisionId: approved[0]?.id, reason,
  }) })]);
  expect((await updates.atlasApproval(pm, project))?.reason).toBe(reason);
  await expect(updates.decideAtlasApproval(pm, project, decision, randomUUID())).resolves.toEqual(approval);
  await expect(updates.decideAtlasApproval(pm, project, { ...decision, reason: "Different reason." }, randomUUID()))
    .rejects.toMatchObject({ code: "CONFLICT" });
  expect(await reasons()).toEqual(savedReason);
  const clock = vi.spyOn(updates as unknown as { now(tx: unknown): Promise<Date> }, "now");
  const expiry = new Date(approval.expiresAt);
  shadow.blocks.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    // The claim and dispatch preflight have checked the real database clock.
    // Cross the deadline while the dispatch transaction checks shadow policy.
    clock.mockResolvedValue(expiry);
    return false;
  });
  try {
    const correlationId = randomUUID();
    await expect(updates.recordAtlasComment(pm, project, { approvalId }, correlationId))
      .rejects.toMatchObject({ code: "CONFLICT" });
    expect(shadow.blocks).toHaveBeenCalledTimes(2);
    const history = await events();
    expect(history).toEqual([approved[0], expect.objectContaining({
      event: atlasCommentAuditEvents.attempt, actor: pm.subject, correlationId,
      detail: expect.objectContaining({ projectId: project, approvalId, decisionId: approved[0]?.id }),
    }), expect.objectContaining({
      event: atlasCommentAuditEvents.blocked, actor: pm.subject, correlationId,
      detail: expect.objectContaining({ projectId: project, approvalId, decisionId: approved[0]?.id,
        attemptId: history[1]?.id, sourceRevision: 1, errorClass: "APPROVAL_EXPIRED" }),
    })]);
    expect(history[1]!.occurredAt.getTime()).toBeLessThan(expiry.getTime());
    expect(await db.auditEvent.count({ where: { customerId: f.customerId, event: "atlas_demo.fixture.comment_posted",
      detail: { path: ["projectId"], equals: project } } })).toBe(0);
    await expect(updates.recordAtlasComment(pm, project, { approvalId }, randomUUID()))
      .rejects.toMatchObject({ code: "DENIED" });
    expect(await events()).toEqual(history);
    expect(shadow.blocks).toHaveBeenCalledTimes(2);
  } finally { clock.mockRestore(); }
});

it("FAIL-012 / AC-WFL-001: replacement Graphile workers resume durable engagement without repeating capture", async () => {
  const f = await captureFixture();
  const activation = (await f.capture.activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
  const keyId = "restart-" + randomUUID();
  const keys = { currentKeyId: keyId, keys: { [keyId]: randomBytes(32).toString("base64url") } };
  const config = { ...loadConfig(process.env), projectUpdateTaskKeys: keys };
  const connector = new DatabaseConnectorRuntimeRepository(apiDatabase as never, new CredentialKeyRingVault(config.credentialKeys));
  const taskPath = "/internal/project-updates/process";
  type Boundary = { status?: number; processed?: number; requestId?: string | number | string[] };
  let reached = Promise.withResolvers<Boundary>();
  let checkpoint: "before-dispatch" | "before-ack" | "replacement" = "before-dispatch";
  const { app } = await createApp(config, new DatabaseProjectRepository(db),
    undefined, undefined, undefined, undefined, undefined, undefined, (target) => {
      target.use((request: IncomingMessage, response: ServerResponse & { json: (body: unknown) => unknown }, next: () => void) => {
        if (request.url !== taskPath) return next();
        if (checkpoint === "before-dispatch") { reached.resolve({}); return; }
        const sendJson = response.json.bind(response);
        response.json = (body) => {
          reached.resolve({ status: response.statusCode, processed: (body as Boundary).processed,
            requestId: response.getHeader("x-request-id") });
          if (checkpoint === "replacement") return sendJson(body);
          return response;
        };
        next();
      });
      installConnectorRoutes(target, config, connector, {} as never, f.capture);
    });
  const state = async () => ({
    obligation: await db.projectUpdateObligation.findUniqueOrThrow({ where: { id: activation.obligationId } }),
    engagement: await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: activation.engagementId } }),
    outbox: await db.projectUpdateOutbox.findMany({ where: { projectId: f.projectId }, orderBy: { id: "asc" } }),
    attempts: await db.projectUpdateDispatchAttempt.findMany({ where: { projectId: f.projectId }, orderBy: { id: "asc" } }),
    captures: await db.projectUpdateCapturedRequest.findMany({ where: { projectId: f.projectId }, orderBy: { id: "asc" } }),
    invitations: await db.projectUpdateInvitation.findMany({ where: { projectId: f.projectId }, orderBy: { id: "asc" } }),
  });
  const nonces = () => db.connectorTaskReceipt.count({ where: { keyId } });
  const taskKey = (phase: typeof checkpoint) => `${keyId}:${phase}`;
  const queued = (client: Pick<typeof db, "$queryRaw"> = db) => client.$queryRaw<{ id: string; key: string; lockedBy: string | null }[]>`
    SELECT job.id::text, job.key, job.locked_by AS "lockedBy" FROM graphile_worker.jobs job
    WHERE job.key IN (${taskKey("before-dispatch")}, ${taskKey("before-ack")}, ${taskKey("replacement")})
    ORDER BY job.id`;
  const cleanup = () => db.$transaction(async (tx) => {
    const [schema] = await tx.$queryRaw<{ present: boolean }[]>`
      SELECT to_regclass('graphile_worker.jobs') IS NOT NULL AS present`;
    if (schema?.present) {
      for (const { key, lockedBy } of await queued(tx)) {
        if (lockedBy) await tx.$executeRaw`SELECT graphile_worker.force_unlock_workers(ARRAY[${lockedBy}]::text[])`;
        await tx.$executeRaw`SELECT graphile_worker.remove_job(${key}::text)`;
      }
      expect(await queued(tx)).toEqual([]);
    }
  });
  const worker = async (phase: typeof checkpoint, enqueue = true) => {
    checkpoint = phase;
    reached = Promise.withResolvers<Boundary>();
    // A worker either starts with a normal wake job or drains unlocked work.
    const child = spawn(process.execPath, ["--input-type=module", "--eval", `
      import { addJobAdhoc, Logger, runOnce } from "graphile-worker";
      import { signConnectorTaskRequest } from "@pdaa/platform";
      import { createTasks } from "./dist/tasks.js";
      const options = { connectionString: process.env.PDAA_DATABASE_URL,
        schema: "graphile_worker", logger: new Logger(() => () => {}) };
      const config = { INTERNAL_API_URL: process.env.PDAA_RESTART_API,
        projectUpdateTaskKeys: JSON.parse(process.env.PDAA_RESTART_KEYS) };
      const tasks = createTasks({ recordHeartbeat: async () => {} }, config, fetch, signConnectorTaskRequest);
      const task = "project_update_engagement_dispatch";
      if (process.env.PDAA_RESTART_JOB)
        await addJobAdhoc(options, task, {}, { jobKey: process.env.PDAA_RESTART_JOB });
      await runOnce({ ...options, taskList: { [task]: tasks[task] },
        preset: { worker: { completeJobBatchDelay: 0, failJobBatchDelay: 0 } } });
    `], {
      cwd: fileURLToPath(new URL("../apps/worker/", import.meta.url)),
      env: { ...process.env, PDAA_RESTART_API: await app.getUrl(),
        PDAA_RESTART_KEYS: JSON.stringify(keys), PDAA_RESTART_JOB: enqueue ? taskKey(phase) : "" },
      stdio: "ignore", windowsHide: true,
    });
    const exited = once(child, "close");
    const end = async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      return exited;
    };
    const boundary = Promise.race([reached.promise, exited.then(([code, signal]) => {
      throw new Error(`Graphile worker exited before ${phase} (${code ?? signal})`);
    }), once(AbortSignal.timeout(12_000), "abort").then(() => {
      throw new Error(`Graphile worker did not reach ${phase}`);
    })]);
    return { boundary, exited, end };
  };
  const calendar = useBusinessDayCalendar(f.capture);
  const dispatch = vi.spyOn(f.capture, "processEngagements");
  let current: Awaited<ReturnType<typeof worker>> | undefined;
  try {
    await app.listen(0, "127.0.0.1");
    const pending = await state();
    expect(pending.captures).toEqual([]);
    expect(pending.outbox.filter((row) => row.availableAt <= f.now)).toEqual([
      expect.objectContaining({ state: "READY", claimGeneration: 0 }),
    ]);
    current = await worker("before-dispatch");
    await current.boundary;
    expect(await current.end()).toEqual([null, "SIGKILL"]);
    expect(await nonces()).toBe(0);
    expect(await state()).toEqual(pending);
    expect(await queued()).toEqual([{
      id: expect.stringMatching(/^[1-9][0-9]*$/u), key: taskKey("before-dispatch"), lockedBy: expect.any(String),
    }]);

    current = await worker("before-ack");
    const dispatched = await current.boundary;
    expect(dispatched).toMatchObject({ status: 200, processed: 1, requestId: expect.any(String) });
    expect(await current.end()).toEqual([null, "SIGKILL"]);
    expect(await nonces()).toBe(1);
    const committed = await state();
    const claimed = committed.attempts.filter((row) => row.event === "CLAIMED");
    expect(claimed).toHaveLength(1);
    expect(committed.obligation).toMatchObject({ state: "OPEN" });
    expect(committed.outbox.find((row) => row.id === claimed[0]!.outboxId)).toMatchObject({
      state: "CAPTURED", claimGeneration: 1, reason: null,
    });
    expect(committed.captures).toHaveLength(1);
    expect(committed.invitations).toHaveLength(1);
    const attempts = committed.attempts.filter((row) => row.outboxId === claimed[0]!.outboxId);
    expect(attempts.map((row) => row.event).sort())
      .toEqual(["CAPTURED", "CLAIMED", "ENQUEUED"]);
    const dispatchAudit = await db.auditEvent.findMany({ where: {
      id: { in: attempts.filter((row) => row.event !== "ENQUEUED").map((row) => row.auditEventId) },
    }, select: { correlationId: true, detail: true } });
    const [dispatchJob] = await db.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM graphile_worker.jobs WHERE key=${taskKey("before-ack")}`;
    expect(dispatchJob?.id).toMatch(/^[1-9][0-9]{0,18}$/);
    expect(dispatchAudit).toHaveLength(2);
    for (const event of dispatchAudit) expect(event).toMatchObject({
      correlationId: dispatched.requestId, detail: { actorKind: "worker", jobId: dispatchJob!.id },
    });
    const workflow = await f.capture.projectWorkflowAudit(f.admin, f.projectId,
      { correlationId: String(dispatched.requestId).toUpperCase() });
    const auditedAttempts = workflow.entries.filter((entry) => entry.event.startsWith("project_update.stage."));
    expect(auditedAttempts.map((entry) => entry.event).sort()).toEqual([
      "project_update.stage.claimed", "project_update.stage.captured",
    ].sort());
    expect(auditedAttempts.map((entry) => entry.correlationId)).toEqual([dispatched.requestId, dispatched.requestId]);
    expect(auditedAttempts.map((entry) => entry.workerJobId)).toEqual([dispatchJob!.id, dispatchJob!.id]);
    const orphaned = await queued();
    expect(orphaned).toEqual(["before-dispatch", "before-ack"].map((phase) => ({
      id: expect.stringMatching(/^[1-9][0-9]*$/u),
      key: `${keyId}:${phase}`, lockedBy: expect.any(String),
    })));

    // Skip only the minute-long wake throttle. Outbox timestamps and claims
    // remain exactly as committed by the previous worker's API request.
    await f.retryEligible();
    current = await worker("replacement");
    expect(await current.boundary).toMatchObject({ status: 200, processed: 0, requestId: expect.any(String) });
    expect(await Promise.race([current.exited, once(AbortSignal.timeout(5_000), "abort")])).toEqual([0, null]);
    expect(await nonces()).toBe(2);
    expect(await state()).toEqual(committed);
    expect(await queued()).toEqual(orphaned);

    // Both owning processes have exited. Recover just their queue claims and
    // run the existing tasks on the original job IDs without adding a wake job.
    const abandonedWorkers = orphaned.map(({ lockedBy }) => lockedBy!);
    await db.$executeRaw`SELECT graphile_worker.force_unlock_workers(${abandonedWorkers}::text[])`;
    expect(await queued()).toEqual(orphaned.map((job) => ({ ...job, lockedBy: null })));
    await f.retryEligible();
    dispatch.mockClear();
    current = await worker("replacement", false);
    expect(await current.boundary).toMatchObject({ status: 200, processed: 0 });
    expect(await Promise.race([current.exited, once(AbortSignal.timeout(5_000), "abort")])).toEqual([0, null]);
    expect(dispatch.mock.calls.map(([, , jobId]) => jobId).sort()).toEqual(orphaned.map(({ id }) => id).sort());
    expect(await nonces()).toBe(4);
    expect(await state()).toEqual(committed);
    expect(await queued()).toEqual([]);
  } finally {
    try { await current?.end(); } finally {
      calendar.mockRestore();
      dispatch.mockRestore();
      await Promise.all([app.close(), cleanup()]);
    }
  }
}, 55_000);

it("activates server-selected stages idempotently and denies stale revisions or read-only actors", async () => {
  const f = await fixture();
  const first = (await f.activate())!;
  expect(first).toMatchObject({ mode: "SHADOW", stageCount: 5, configurationActions: [],
    remainingFactTypes: ["project.forecast", "project.status"] });
  expect((await f.activate())!.engagementId).toBe(first.engagementId);
  expect(await stages(first.engagementId)).toHaveLength(5);
  expect(await outbox(first.engagementId)).toHaveLength(5);
  expect(await db.projectUpdateDispatchAttempt.count({
    where: { outboxId: { in: (await outbox(first.engagementId)).map((row) => row.id) }, event: "ENQUEUED" },
  })).toBe(5);
  const before = await stages(first.engagementId);
  await expect(f.updates.activateEngagement(f.admin, f.projectId, 2, randomUUID())).rejects.toMatchObject({ code: "CONFLICT" });
  await expect(f.updates.activateEngagement({ ...f.admin, roles: ["leadership"] }, f.projectId, 1, randomUUID())).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(f.updates.activateEngagement({ ...f.admin, customerId: randomUUID() }, f.projectId, 1, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  expect(await stages(first.engagementId)).toEqual(before);
});

it("keeps owner stages when the configured PM loses current authorization", async () => {
  const f = await fixture();
  await db.accessGrant.deleteMany({ where: { customerId: f.admin.customerId, scopeType: "project", scopeId: f.projectId, subject: "synthetic-owner-1" } });
  const result = (await f.activate())!;
  expect(result.configurationActions).toEqual(["PM_RECIPIENT_REVOKED"]);
  expect(result.stageCount).toBe(4);
  expect((await stages(result.engagementId)).every((stage) => stage.recipientRole === "OWNER")).toBe(true);
});

it("commits refreshed partial satisfaction, future cancellation and linked replacements atomically", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  const prior = await stages(initial.engagementId);
  await f.append("project.status");
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  const engagement = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } });
  expect(engagement.obligationId).toBe(initial.obligationId);
  expect(engagement.sourceSatisfiedFactTypes).toEqual(["project.status"]);
  expect(engagement.sourceAssessmentId).not.toBe(engagement.assessmentId);
  const replaced = (await stages(initial.engagementId)).filter((stage) => stage.generation === 2);
  expect(replaced).toHaveLength(5);
  expect(replaced.every((stage) => stage.factTypes.join() === "project.forecast" && stage.replacesStageId !== null)).toBe(true);
  for (const original of prior) {
    expect(await db.projectUpdateStage.findUnique({ where: { id: original.id } })).toEqual(original);
    expect(await db.projectUpdateOutbox.findFirst({ where: { stageId: original.id } })).toMatchObject({
      state: "SUPPRESSED", reason: "REQUIRED_FACTS_SATISFIED", claimGeneration: 0,
    });
  }
  // Future rows were suppressed without moving their availability backward or
  // inventing a lease. Every transition has an automatic immutable receipt.
  expect(await db.projectUpdateDispatchAttempt.count({ where: {
    outboxId: { in: (await outbox(initial.engagementId)).filter((row) => row.state === "SUPPRESSED").map((row) => row.id) },
    event: "SUPPRESSED", claimGeneration: 0,
  } })).toBe(5);
});

it("closes the cycle and cancels future stages once every authorized fact is current", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  await f.append("project.status");
  await f.append("project.forecast");
  const assessment = await f.updates.assess(f.admin, f.projectId, randomUUID());
  expect(assessment.freshness.state).toBe("CURRENT");
  expect(assessment.obligation).toBeNull();
  expect(await db.projectUpdateEngagement.findUnique({ where: { id: initial.engagementId } })).toMatchObject({
    state: "CLOSED", sourceSatisfiedFactTypes: ["project.forecast", "project.status"],
  });
  expect((await outbox(initial.engagementId)).every((row) => row.state === "SUPPRESSED" && row.reason === "REQUIRED_FACTS_SATISFIED")).toBe(true);
});

it("processes SHADOW under the API role, records a fenced suppression, and performs no network call", async () => {
  const f = await fixture();
  const initial = (await new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones)
    .activateEngagement(f.admin, f.projectId, 1, randomUUID()))!;
  const api = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones);
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Outbound forbidden"));
  try {
    expect(await api.processShadowEngagements(1)).toBe(1);
    expect(await api.processShadowEngagements(1)).toBe(0);
    expect(network).not.toHaveBeenCalled();
    await assertCalendarOutcome(initial.engagementId);
    expect((await api.latest(f.admin, f.projectId))?.obligation?.id).toBe(initial.obligationId);
    expect((await api.schedulePreview(f.admin, f.projectId)).logicalDueAt)
      .toBe((await f.updates.schedulePreview(f.admin, f.projectId)).logicalDueAt);
  } finally { network.mockRestore(); }
});

it.each(["CAPTURE", "EMAIL"] as const)("INT-APP-006: SMTP shadow suppresses the due %s stage", async (mode) => {
  const f = await captureFixture();
  const policyRevision = mode === "EMAIL" ? (await f.capture.setPolicy(f.admin, f.projectId,
    { ...f.change, expectedRevision: 1, emailStages: ["REQUEST"] }, randomUUID())).revision : 1;
  const active = (await f.capture.activateEngagement(f.admin, f.projectId, policyRevision, randomUUID()))!;
  const controls = new DatabaseOutboundShadow(apiDatabase as never, f.admin.customerId);
  const operator: Actor = { customerId: f.admin.customerId, subject: "shadow-operator", roles: ["system_admin"] };
  const { revision, ...initial } = await controls.read();
  const correlationId = randomUUID();
  const command = { expectedRevision: revision, global: false, connectors: ["smtp"], actions: [] };
  expect(await controls.save(f.admin, command, randomUUID())).toEqual({ state: "DENIED" });
  expect(await controls.save(operator, command, correlationId)).toMatchObject({
    state: "SAVED", policy: { connectors: ["smtp"], revision: revision + 1 },
  });
  const send = vi.fn(async () => "ACCEPTED" as const);
  const shadowed = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
    () => ({ globalShadowMode: "false", configuration: f.configuration }), false,
    undefined, undefined, null, controls, { hasRecipient: () => true, send });
  try {
    expect(await processOnBusinessDay(shadowed)).toBe(1);
    const request = (await stages(active.engagementId)).find(stage => stage.kind === "REQUEST")!;
    expect(request.mode).toBe(mode);
    expect(send).not.toHaveBeenCalled();
    expect(await db.projectUpdateOutbox.findFirst({ where: { stageId: request.id } }))
      .toMatchObject({ state: "SUPPRESSED", reason: "SHADOW_MODE", handoffAt: null });
    expect((await shadowed.latest(f.admin, f.projectId))?.obligation?.id).toBe(active.obligationId);
    expect((await shadowed.captureHistory(f.owner, f.projectId)).entries).toEqual([]);
    expect(await db.auditEvent.findFirst({ where: { customerId: f.admin.customerId, correlationId } }))
      .toMatchObject({ event: "outbound.shadow.changed", actor: operator.subject, detail: {
        global: false, connectors: ["smtp"], actions: [], revision: revision + 1,
      } });
  } finally {
    expect(await controls.save(operator, { ...initial, expectedRevision: revision + 1 }, randomUUID()))
      .toMatchObject({ state: "SAVED" });
  }
});

it("INT-APP-006: project shadow follows the current PMO grant", async () => {
  const own = await captureFixture();
  const other = await captureFixture();
  const controls = new DatabaseOutboundShadow(apiDatabase as never, own.admin.customerId);
  const command = { expectedRevision: 0, global: false, connectors: [], actions: ["update-notification"] };
  const correlationId = randomUUID();
  expect(await controls.readProject(own.admin, own.projectId)).toMatchObject({ policy: { revision: 0 } });
  expect(await controls.readProject(own.admin, other.projectId)).toBeNull();
  expect(await controls.saveProject(own.admin, other.projectId, command, randomUUID())).toEqual({ state: "DENIED" });
  expect(await controls.saveProject(own.admin, own.projectId, command, correlationId))
    .toMatchObject({ state: "SAVED", policy: { revision: 1, actions: ["update-notification"] } });
  expect(await controls.saveProject(own.admin, own.projectId, command, randomUUID())).toEqual({ state: "STALE" });
  const captured = (f: Awaited<ReturnType<typeof captureFixture>>) =>
    new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones,
      () => ({ globalShadowMode: "false", configuration: f.configuration }), false,
      undefined, undefined, null, controls);
  const ownActivation = (await own.capture.activateEngagement(own.admin, own.projectId, 1, randomUUID()))!;
  await other.capture.activateEngagement(other.admin, other.projectId, 1, randomUUID());
  const ownDispatch = captured(own), otherDispatch = captured(other);
  expect(await processOnBusinessDay(ownDispatch)).toBe(1);
  expect(await processOnBusinessDay(otherDispatch)).toBe(1);
  expect((await outbox(ownActivation.engagementId)).some(({ state, reason }) =>
    state === "SUPPRESSED" && reason === "SHADOW_MODE")).toBe(true);
  expect((await ownDispatch.captureHistory(own.owner, own.projectId)).entries).toEqual([]);
  expect((await otherDispatch.captureHistory(other.owner, other.projectId)).entries).toHaveLength(1);
  expect(await db.auditEvent.findFirst({ where: { customerId: own.admin.customerId, correlationId } }))
    .toMatchObject({ actor: own.admin.subject, event: "outbound.project_shadow.changed",
      detail: { projectId: own.projectId, revision: 1, actions: ["update-notification"] } });
  await db.accessGrant.deleteMany({ where: {
    customerId: own.admin.customerId, subject: own.admin.subject, role: "pmo_admin",
  } });
  expect(await controls.readProject(own.admin, own.projectId)).toBeNull();
  expect(await controls.saveProject(own.admin, own.projectId, { ...command, expectedRevision: 1 }, randomUUID()))
    .toEqual({ state: "DENIED" });
});

it("retains unresolved actions and creates a reasoned deferral after recipient or source revocation", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  await db.accessGrant.deleteMany({ where: { customerId: f.admin.customerId, scopeType: "project", scopeId: f.projectId, subject: "synthetic-owner-4" } });
  expect(await f.updates.processShadowEngagements(1)).toBe(1);
  expect((await outbox(initial.engagementId)).some((row) => row.state === "READY" && row.reason === "RECIPIENT_REVOKED")).toBe(true);
  await db.accessGrant.create({ data: { customerId: f.admin.customerId, subject: "synthetic-owner-4",
    scopeType: "project", scopeId: f.projectId, role: "contributor" } });
  const source = await f.append("project.status");
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: (await f.facts.getSourceAccess(f.admin, {
      projectId: f.projectId, sourceId: source.entry.sourceId,
    }))!.revision, state: "REVOKED",
    readers: [] }, { correlationId: randomUUID() });
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  expect(await db.projectUpdateEngagement.findUnique({ where: { id: initial.engagementId } })).toMatchObject({
    sourceSatisfiedFactTypes: [],
  });
  const current = (await stages(initial.engagementId)).filter((stage) => stage.generation === 3);
  expect(current.every((stage) => stage.factTypes.length === 2)).toBe(true);
  await f.retryEligible();
  expect(await f.updates.processShadowEngagements(1)).toBe(1);
  expect((await outbox(initial.engagementId)).some((row) => row.reason === "SOURCE_UNKNOWN" && row.state === "READY")).toBe(true);
});

it("re-assesses policy edits and carries unresolved actions to the new immutable revision", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  await f.updates.setPolicy(f.admin, f.projectId, { ...f.change, expectedRevision: 1,
    reminderBusinessDayOffsets: [20, 21, 24], escalationAfterBusinessDays: 25 }, randomUUID());
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  expect(await db.projectUpdateEngagement.findUnique({ where: { id: initial.engagementId } })).toMatchObject({ state: "CLOSED" });
  expect((await outbox(initial.engagementId)).every((row) => row.reason === "POLICY_CHANGED")).toBe(true);
  const successor = await db.projectUpdateEngagement.findFirstOrThrow({ where: { projectId: f.projectId, state: "ACTIVE" } });
  expect(successor.policyRevision).toBe(2);
  expect(successor.obligationId).not.toBe(initial.obligationId);
  expect(await stages(successor.id)).toHaveLength(6);
});

it("rolls back a crash between stage and intent, then activates without duplicate rows", async () => {
  const f = await fixture();
  const broken = {
    $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
      db.$transaction(async (tx) => {
        const fault = new Proxy(tx, { get(target, key) {
          if (key === "$executeRawUnsafe") return async (sql: string, ...args: unknown[]) => {
            if (sql.startsWith('INSERT INTO public."ProjectUpdateOutbox"')) throw new Error("Synthetic precommit crash");
            return target.$executeRawUnsafe(sql, ...args);
          };
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        } });
        return operation(fault);
      }, options as never),
  };
  await expect(new DatabaseProjectUpdateRepository(broken as never, f.service, f.zones)
    .activateEngagement(f.admin, f.projectId, 1, randomUUID())).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await db.projectUpdateEngagement.count({ where: { projectId: f.projectId } })).toBe(0);
  expect(await db.projectUpdateStage.count({ where: { projectId: f.projectId } })).toBe(0);
  const attempts = await Promise.allSettled([f.activate(), f.activate()]);
  expect(attempts.some((result) => result.status === "fulfilled")).toBe(true);
  const result = (await f.activate())!;
  expect(await stages(result.engagementId)).toHaveLength(5);
  const processors = await Promise.allSettled([f.updates.processShadowEngagements(1), f.updates.processShadowEngagements(1)]);
  expect(processors.some((result) => result.status === "fulfilled")).toBe(true);
  expect(processors.filter((result) => result.status === "fulfilled" && result.value === 1)).toHaveLength(1);
  await assertCalendarOutcome(result.engagementId);
});

it("replaces changed recipient zones explicitly and preserves previous snapshots", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  const prior = await stages(initial.engagementId);
  const changed = new DatabaseProjectUpdateRepository(db, f.service, { ...f.zones,
    recipientTimeZones: [{ subject: "synthetic-owner-4", timeZone: "Asia/Kolkata" }] });
  await changed.assess(f.admin, f.projectId, randomUUID());
  const next = (await stages(initial.engagementId)).filter((stage) => stage.generation === 2);
  expect(next).toHaveLength(5);
  const ownerStages = next.filter((stage) => stage.recipientRole === "OWNER");
  expect(ownerStages).toHaveLength(4);
  expect(ownerStages.every((stage) => stage.timeZone === "Asia/Calcutta" || stage.timeZone === "Asia/Kolkata")).toBe(true);
  expect(ownerStages.every((stage) => stage.zoneSource === "RECIPIENT" && stage.replacesStageId !== null)).toBe(true);
  const pmPrior = prior.find((stage) => stage.recipientRole === "PROJECT_MANAGER")!;
  expect(next.find((stage) => stage.recipientRole === "PROJECT_MANAGER")).toMatchObject({
    replacesStageId: pmPrior.id, timeZone: pmPrior.timeZone, zoneSource: pmPrior.zoneSource,
    candidateAt: pmPrior.candidateAt, scheduledAt: pmPrior.scheduledAt,
  });
  for (const stage of prior) expect(await db.projectUpdateStage.findUnique({ where: { id: stage.id } })).toEqual(stage);
  expect((await outbox(initial.engagementId)).filter((row) => row.reason === "RECIPIENT_ZONE_CHANGED")).toHaveLength(4);
  expect((await outbox(initial.engagementId)).filter((row) => row.reason === "SOURCE_REASSESSMENT_REQUIRED")).toHaveLength(1);
});

it("rolls back a crash after claim without a durable handoff and safely retries", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  const before = await outbox(initial.engagementId);
  const broken = {
    $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
      db.$transaction(async (tx) => operation(new Proxy(tx, { get(target, key) {
        if (key === "$executeRawUnsafe") return async (sql: string, ...args: unknown[]) => {
          if (sql.includes("SET state='SUPPRESSED'") || sql.includes("SET state='READY',\"availableAt\"=$4"))
            throw new Error("Synthetic precommit claim crash");
          return target.$executeRawUnsafe(sql, ...args);
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } })), options as never),
  };
  await expect(new DatabaseProjectUpdateRepository(broken as never, f.service, f.zones)
    .processShadowEngagements(1)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(await outbox(initial.engagementId)).toEqual(before);
  expect(await db.projectUpdateDispatchAttempt.count({ where: {
    outboxId: { in: before.map((row) => row.id) }, event: "CLAIMED",
  } })).toBe(0);
  expect(await f.updates.processShadowEngagements(1)).toBe(0);
  const retry = await db.projectUpdatePolicy.findFirstOrThrow({ where: { projectId: f.projectId } });
  expect(retry.engagementProcessLastAttemptAt).toBeInstanceOf(Date);
  expect(retry.engagementProcessNextEligibleAt!.getTime() - retry.engagementProcessLastAttemptAt!.getTime()).toBeGreaterThanOrEqual(300000);
  await f.retryEligible();
  expect(await f.updates.processShadowEngagements(1)).toBe(1);
  await assertCalendarOutcome(initial.engagementId);
});

it("keeps an unresolved cycle when source revocation falls back to a recent project creation time", async () => {
  const f = await fixture({ recentProject: true });
  const source = await f.append("project.status", new Date(f.now.getTime() - 7200000));
  await f.append("project.forecast", new Date(f.now.getTime() - 10800000));
  const initial = (await f.activate())!;
  const snapshots = await stages(initial.engagementId);
  await f.facts.setSourceAccess(f.admin, { projectId: f.projectId, sourceId: source.entry.sourceId,
    expectedRevision: (await f.facts.getSourceAccess(f.admin, {
      projectId: f.projectId, sourceId: source.entry.sourceId,
    }))!.revision, state: "REVOKED", readers: [] },
    { correlationId: randomUUID() });
  const assessment = await f.updates.assess(f.admin, f.projectId, randomUUID());
  expect(assessment.freshness.state).toBe("CURRENT");
  expect(assessment.freshness.sourceDateField).toBe("project.createdAt");
  expect(assessment.obligation).toMatchObject({ id: initial.obligationId, state: "OPEN" });
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } }))
    .toMatchObject({ state: "ACTIVE", sourceSatisfiedFactTypes: [] });
  expect(await stages(initial.engagementId)).toEqual(snapshots);
  expect((await outbox(initial.engagementId)).every((row) => row.state === "READY")).toBe(true);
  const saved = await db.projectUpdateAssessment.findFirstOrThrow({ where: { projectId: f.projectId },
    orderBy: [{ assessedAt: "desc" }, { id: "desc" }] });
  expect(saved.result).toMatchObject({ engagementFacts: expect.arrayContaining([
    expect.objectContaining({ factType: "project.status", state: "UNRESOLVED", sourceState: "UNKNOWN" }),
  ]) });
});

it("preserves the original due date and API preview after a later source threshold moves", async () => {
  const f = await fixture();
  await f.append("project.status", new Date(f.now.getTime() - 10800000));
  await f.append("project.forecast", new Date(f.now.getTime() - 7200000));
  const initial = (await f.activate())!;
  const original = await f.updates.schedulePreview(f.admin, f.projectId);
  await f.append("project.status", new Date(f.now.getTime() - 1000));
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  const api = new DatabaseProjectUpdateRepository(apiDatabase as never, f.service, f.zones);
  expect((await api.latest(f.admin, f.projectId))?.obligation?.id).toBe(initial.obligationId);
  const preview = await api.schedulePreview(f.admin, f.projectId);
  expect(preview.logicalDueAt).toBe(original.logicalDueAt);
  expect(preview.sourceDate).not.toBe(original.sourceDate);
  expect(Date.parse(preview.sourceDate) + f.change.freshnessWindowSeconds * 1000)
    .toBeGreaterThan(Date.parse(preview.logicalDueAt));
  expect(await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } }))
    .toMatchObject({ sourceSatisfiedFactTypes: ["project.status"], state: "ACTIVE" });
});

it("rotates a failed project without starving another due project under the same service", async () => {
  const service = "engagement-fairness-" + randomUUID();
  const first = await fixture({ service }), second = await fixture({ service });
  const ordered = [first, second].sort((left, right) => left.projectId.localeCompare(right.projectId));
  const poison = ordered[0], healthy = ordered[1];
  const poisonEngagement = (await poison.activate())!, healthyEngagement = (await healthy.activate())!;
  const prior = await outbox(poisonEngagement.engagementId);
  let faultRaised = false;
  const broken = {
    $transaction: (operation: (tx: unknown) => Promise<unknown>, options: unknown) =>
      db.$transaction(async (tx) => operation(new Proxy(tx, { get(target, key) {
        if (key === "$queryRawUnsafe") return async (sql: string, ...args: unknown[]) => {
          if (!faultRaised && args.includes(poison.projectId)) {
            faultRaised = true;
            throw new Error("Synthetic project-specific source failure");
          }
          return target.$queryRawUnsafe(sql, ...args);
        };
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      } })), options as never),
  };
  await expect(new DatabaseProjectUpdateRepository(broken as never, service, first.zones)
    .processShadowEngagements(1)).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(faultRaised).toBe(true);
  expect(await outbox(poisonEngagement.engagementId)).toEqual(prior);
  expect(await first.updates.processShadowEngagements(1)).toBe(1);
  expect(await first.updates.processShadowEngagements(1)).toBe(0);
  await assertCalendarOutcome(healthyEngagement.engagementId);
  expect(await db.projectUpdateDispatchAttempt.count({ where: {
    outboxId: { in: prior.map((row) => row.id) }, event: "CLAIMED",
  } })).toBe(0);
});

it("keeps expired existing source versions UNKNOWN instead of treating them as absent facts", async () => {
  const f = await fixture();
  const initial = (await f.activate())!;
  await f.append("project.status", new Date(f.now.getTime() - 7200000), 3600000);
  await f.updates.assess(f.admin, f.projectId, randomUUID());
  const engagement = await db.projectUpdateEngagement.findUniqueOrThrow({ where: { id: initial.engagementId } });
  expect(engagement).toMatchObject({ state: "ACTIVE", obligationId: initial.obligationId, sourceSatisfiedFactTypes: [] });
  const saved = await db.projectUpdateAssessment.findUniqueOrThrow({ where: { id: engagement.sourceAssessmentId! } });
  expect(saved.result).toMatchObject({ engagementFacts: expect.arrayContaining([
    expect.objectContaining({ factType: "project.status", state: "UNRESOLVED", sourceState: "UNKNOWN" }),
    expect.objectContaining({ factType: "project.forecast", state: "UNRESOLVED", sourceState: "MISSING" }),
  ]) });
  expect(await f.updates.processShadowEngagements(1)).toBe(1);
  expect((await outbox(initial.engagementId)).some((row) => row.state === "READY" && row.reason === "SOURCE_UNKNOWN")).toBe(true);
  expect((await outbox(initial.engagementId)).every((row) => row.state !== "SUPPRESSED")).toBe(true);
  const blocked = await fixture();
  await blocked.append("project.status", new Date(blocked.now.getTime() - 7200000), 3600000);
  await expect(blocked.activate()).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.projectUpdateEngagement.count({ where: { projectId: blocked.projectId } })).toBe(0);
});
