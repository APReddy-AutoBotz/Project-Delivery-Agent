import { beforeAll, afterAll, it, expect } from "vitest";
import { randomUUID } from "node:crypto";
import { SignJWT, generateKeyPair } from "jose";
import {
  createDatabase,
  DatabaseCanonicalProjectRepository,
  DatabaseHealthAssessmentRepository,
  DatabasePmActionQueueRepository,
  DatabaseProjectFactRepository,
  DatabaseProjectRepository,
  DatabaseProjectUpdateRepository,
} from "../packages/data/dist/index.js";
import {
  loadConfig,
  IdentityService,
} from "../packages/platform/dist/index.js";
import { createApp } from "../apps/api/dist/app.js";
import {
  canonicalFixture,
  canonicalTables,
} from "../scripts/acceptance/canonical-projects.mjs";
import { leadershipDraftRevision, scheduledReportAuditEvents, type Actor } from "../packages/domain/src/index.js";
import type { Prisma } from "../packages/data/src/generated/prisma/client.js";
import { decodePmQueue } from "../apps/web/src/pm-queue-decoder.js";
const url = process.env.PDAA_DATABASE_URL!;
if (!url || !/^\/pdaa_test_\d+$/.test(new URL(url).pathname))
  throw new Error("Canonical integration requires isolated synthetic database");
const db = createDatabase(url),
  repository = new DatabaseCanonicalProjectRepository(db),
  config = loadConfig(process.env);
const customerId = config.CUSTOMER_ID,
  portfolioId = randomUUID();
const pmo: Actor = {
  customerId,
  subject: "canonical-pmo-" + randomUUID(),
  roles: ["pmo_admin"],
};
const manager: Actor = {
  customerId,
  subject: "canonical-manager-" + randomUUID(),
  roles: ["portfolio_manager"],
};
let app: Awaited<ReturnType<typeof createApp>>["app"],
  base: string,
  projectId: string,
  programmeId: string;
const grant = async (
  actor: Actor,
  scopeId = portfolioId,
  role = actor.roles[0]!,
  scopeType = "portfolio",
) =>
  db.accessGrant.create({
    data: {
      customerId: actor.customerId,
      subject: actor.subject,
      scopeType,
      scopeId,
      role,
    },
  });
const token = (actor: Actor) =>
  new SignJWT({ roles: actor.roles })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(actor.subject)
    .setIssuer("pdaa:local")
    .setAudience("pdaa:api")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(config.SESSION_SECRET));
async function api(
  actor: Actor | null,
  path: string,
  method = "GET",
  body?: unknown,
) {
  const bearer = actor ? await token(actor) : null;
  return fetch(base + "/api" + path, {
    method,
    headers: {
      ...(bearer ? { Authorization: "Bearer " + bearer } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
beforeAll(async () => {
  await db.portfolio.create({
    data: {
      id: portfolioId,
      customerId,
      name: "Canonical synthetic portfolio",
    },
  });
  await grant(pmo);
  await grant(manager);
  ({ app } = await createApp(
    config,
    new DatabaseProjectRepository(db),
    undefined,
    repository,
  ));
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

it("INT-PRV-002: expires saved project report bodies and keeps their audit records", async () => {
  const leader: Actor = { customerId, subject: "report-retention-" + randomUUID(), roles: ["leadership"] };
  const creator = { ...manager, subject: "report-manager-" + randomUUID() };
  const reportPortfolio = randomUUID();
  await db.portfolio.create({ data: { id: reportPortfolio, customerId, name: "Synthetic report retention portfolio" } });
  await grant(leader, reportPortfolio);
  await grant(creator, reportPortfolio);
  const project = await repository.createProject(creator, { ...canonicalFixture(reportPortfolio), code: "REPORT-RETENTION" }, randomUUID());
  const unrendered = await repository.createProject(creator, { ...canonicalFixture(reportPortfolio), code: "EXPIRED-FREEZE" }, randomUUID());
  const schedule = { customerId, portfolioId: reportPortfolio, serviceSubject: leader.subject, dayOfMonth: 1, hourUtc: 0 };
  const apiDatabase = { $transaction: (operation: (tx: Prisma.TransactionClient) => Promise<unknown>, options: unknown) =>
    db.$transaction(async (tx) => { await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api"); return operation(tx); }, options as never) };
  const updates = new DatabaseProjectUpdateRepository(
    apiDatabase as never, null, null, undefined, false, undefined, undefined, schedule, undefined, undefined, 24,
  );
  const reportingPeriod = new Date().toISOString().slice(0, 7);
  const job = { projectId: project.id, reportingPeriod };
  const frozen = await updates.prepareScheduledProjectReport(schedule, job, randomUUID(), "320");
  if (!frozen) throw new Error("Scheduled report was not frozen");
  expect(frozen.contentExpiresAt).toBe(new Date(Date.parse(frozen.draft.asOf) + 24 * 3_600_000).toISOString());
  const expiredJob = { projectId: unrendered.id, reportingPeriod };
  expect(await updates.planScheduledProjectReports(schedule)).toEqual(expect.arrayContaining([job, expiredJob]));
  // Model a prior freeze whose body was purged before a render completed.
  const expiredAt = new Date(Date.parse(frozen.draft.asOf) - 60_000);
  await db.auditEvent.create({ data: {
    customerId, actor: leader.subject, event: scheduledReportAuditEvents.frozen, correlationId: randomUUID(),
    occurredAt: new Date(+expiredAt - 24 * 3_600_000),
    detail: { ...expiredJob, actorKind: "worker", jobId: "319", contentDigest: "a".repeat(64), contentExpiresAt: expiredAt.toISOString() },
  } });
  expect(await updates.planScheduledProjectReports(schedule)).toEqual([job]);
  expect(await updates.prepareScheduledProjectReport(schedule, expiredJob, randomUUID(), "323")).toBeNull();
  const receipt = { ...job, snapshotId: frozen.snapshotId, sha256: "a".repeat(64), byteLength: 1024 };
  await updates.recordScheduledProjectReport(schedule, receipt, randomUUID(), "320");
  expect(await updates.planScheduledProjectReports(schedule)).toEqual([]);
  expect((await updates.projectManagementSnapshot(leader, project.id, "scheduled")).contentExpiresAt)
    .toBe(frozen.contentExpiresAt);

  const draft = await updates.projectManagementDraft(leader, project.id);
  const manual = await updates.saveProjectManagementSnapshot(leader, project.id, draft, randomUUID());
  expect(manual.contentExpiresAt).toBe(new Date(Date.parse(manual.draft.asOf) + 24 * 3_600_000).toISOString());
  const saved = await db.auditEvent.findUniqueOrThrow({ where: { id: receipt.snapshotId }, select: { detail: true } });
  expect(saved.detail).toMatchObject({ contentDigest: expect.stringMatching(/^[0-9a-f]{64}$/u), contentExpiresAt: frozen.contentExpiresAt });
  expect(saved.detail).not.toHaveProperty("draft");

  // Exercise the clock boundary against the owned fixture.
  await db.projectReportContent.update({ where: { snapshotId: receipt.snapshotId }, data: { expiresAt: new Date(0) } });
  await expect(updates.projectManagementSnapshot(leader, project.id, "scheduled")).rejects.toMatchObject({ code: "DENIED" });
  expect(await updates.prepareScheduledProjectReport(schedule, job, randomUUID(), "320")).toBeNull();
  const purgeReports = (jobId: string) => db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET SESSION AUTHORIZATION "pdaa_worker"');
    try {
      const [batch] = await tx.$queryRaw<{ count: number }[]>`
        SELECT public.purge_expired_project_report_content(${customerId}::uuid,${jobId}::text) AS count`;
      return batch?.count;
    } finally { await tx.$executeRawUnsafe("RESET SESSION AUTHORIZATION"); }
  });
  expect(await purgeReports("321")).toBe(1);
  expect(await purgeReports("322")).toBe(0);
  expect(await db.projectReportContent.findUnique({ where: { snapshotId: receipt.snapshotId } })).toBeNull();
  expect(await updates.projectManagementSnapshot(leader, project.id, manual.snapshotId)).toEqual(manual);
  expect(await db.auditEvent.findUniqueOrThrow({ where: { id: receipt.snapshotId }, select: { detail: true } })).toEqual(saved);
  expect(await new DatabaseProjectRepository(db).listScheduledRetentionRuns({
    customerId, subject: "retention-operator", roles: ["system_admin"],
  })).toContainEqual(expect.objectContaining({ event: "project_report.content.purged", workerJobId: "321", counts: { purgedCount: 1 } }));
});

it("FR-AUD-004: leadership draft audit completion is bound to the authorized run", async () => {
  const auditPortfolio = randomUUID();
  const creator = { ...manager, subject: "draft-manager-" + randomUUID() };
  await db.portfolio.create({ data: { id: auditPortfolio, customerId, name: "Synthetic draft audit portfolio" } });
  await grant(creator, auditPortfolio);
  const input = canonicalFixture(auditPortfolio);
  input.code = "LEADERSHIP-DRAFT-AUDIT";
  const viewer: Actor = { customerId, subject: "draft-pm-" + randomUUID(), roles: ["leadership", "project_manager"] };
  input.responsibilities = input.responsibilities.map((entry) => entry.role === "PROJECT_MANAGER"
    ? { ...entry, subject: viewer.subject } : entry);
  const project = await repository.createProject(creator, input, randomUUID());
  const evidence = await db.canonicalCreationReceipt.findFirstOrThrow({ where: { customerId, projectId: project.id } });
  const membership = await grant(viewer, project.id, "project_manager", "project");
  const apiDatabase = { $transaction: (operation: (tx: Prisma.TransactionClient) => Promise<unknown>, options: unknown) =>
    db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
      await tx.$executeRawUnsafe("SET LOCAL pdaa.ai_audit_retention_hours='1'");
      return operation(tx);
    }, options as never) };
  const updates = new DatabaseProjectUpdateRepository(apiDatabase as never);
  const correlationId = randomUUID();
  const draft = { view: "project" as const, metadata: { provider: "FIXTURE" as const, model: "draft-fixture",
    promptRevision: leadershipDraftRevision, schemaRevision: leadershipDraftRevision },
    inputs: ["schedule", "delay-clarification"].map((slot) => ({ slot, evidenceIds: [evidence.id] })) };
  const runId = await updates.startLeadershipDraft(viewer, project.id, draft, correlationId);
  const good = { outcome: "ORDERED" as const, order: ["delay-clarification", "schedule"] };
  const auditKind = { actorKind: "human", actionKind: "ai_assisted" };
  await expect(updates.finishLeadershipDraft(viewer, project.id, runId, good, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  await expect(updates.finishLeadershipDraft(viewer, project.id, runId, { ...good, order: ["schedule", "unsupported"] }, correlationId))
    .rejects.toMatchObject({ code: "INVALID_REQUEST" });
  const expirationCorrelation = randomUUID();
  const expiredRun = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL pdaa.ai_audit_retention_hours='1'");
    return tx.auditEvent.create({ data: { customerId, actor: viewer.subject, event: "leadership.draft.started",
      detail: { projectId: project.id, ...auditKind, ...draft }, correlationId: expirationCorrelation,
      occurredAt: new Date(Date.now() - 2 * 3_600_000) } });
  });
  await expect(updates.finishLeadershipDraft(viewer, project.id, expiredRun.id, good, expirationCorrelation))
    .rejects.toMatchObject({ code: "DENIED" });
  await db.accessGrant.delete({ where: { id: membership.id } });
  await expect(updates.startLeadershipDraft(viewer, project.id, draft, randomUUID())).rejects.toMatchObject({ code: "DENIED" });
  await updates.finishLeadershipDraft(viewer, project.id, runId, good, correlationId);
  const events = await db.auditEvent.findMany({ where: { customerId, actor: viewer.subject, correlationId }, orderBy: { event: "desc" } });
  const retainedUntil = (index: number) => events[index]!.occurredAt.getTime() + 3_600_000;
  expect(events.map(({ event, detail }) => ({ event, detail }))).toEqual([
    { event: "leadership.draft.started", detail: { projectId: project.id, ...auditKind, ...draft, aiRetentionDeadlineMs: retainedUntil(0) } },
    { event: "leadership.draft.finished", detail: { projectId: project.id, runId, ...auditKind, ...good, aiRetentionDeadlineMs: retainedUntil(1) } },
  ]);
  expect(events[0]?.id).toBe(runId);
});

it("INT-MOD-001: HTTP programme and full project creation retrieve persisted typed hierarchy", async () => {
  const programme = await api(
    pmo,
    "/portfolios/" + portfolioId + "/programmes",
    "POST",
    { code: "PROG", name: "Synthetic programme", idempotencyKey: randomUUID() },
  );
  expect(programme.status).toBe(201);
  programmeId = (await programme.json()).id;
  const payload = canonicalFixture(portfolioId, programmeId);
  const pm: Actor = { customerId, roles: ["project_manager"], subject: "canonical-reference-pm-" + randomUUID() };
  payload.responsibilities = payload.responsibilities.map((entry) =>
    entry.role === "PROJECT_MANAGER" ? { ...entry, subject: pm.subject } : entry);
  const item = payload.workItems[0]!;
  item.dates = { ...item.dates, forecastStart: null, forecastEnd: "2000-01-01" };
  payload.workItems.push(...Array.from({ length: 99 }, (_, index) => ({
    ...item, key: "WI-SCALE-" + index,
  })));
  const milestone = payload.milestones[0]!;
  milestone.dates = { ...milestone.dates, forecastStart: null, forecastEnd: "2000-01-01" };
  payload.milestones.push(...Array.from({ length: 49 }, (_, index) => ({
    ...milestone, key: "MS-SCALE-" + index,
  })));
  payload.requiredWorkItems.push({
    milestoneKey: payload.milestones.at(-1)!.key, workItemKey: payload.workItems.at(-1)!.key,
  });
  const created = await api(manager, "/projects", "POST", payload);
  expect(created.status).toBe(201);
  projectId = (await created.json()).id;
  const response = await api(manager, "/projects/" + projectId + "/canonical");
  expect(response.status).toBe(200);
  const detail = await response.json();
  expect(detail).toMatchObject({
    id: projectId,
    configured: true,
    programme: { id: programmeId },
    dates: payload.dates,
    reportedStatus: "GREEN",
    sourceMappingsWithheld: false,
    creation: { by: manager.subject, revision: 1 },
  });
  expect(detail.workItems[0].sprintKey).toBe("SPR-1");
  expect(detail.workItems).toHaveLength(100);
  expect(detail.milestones).toHaveLength(50);
  expect(detail.requiredWorkItems).toHaveLength(payload.requiredWorkItems.length);
  expect(detail.requiredWorkItems).toEqual(expect.arrayContaining(payload.requiredWorkItems));
  expect(detail.responsibilities).toHaveLength(5);
  expect(detail.raidItems.map((r: { kind: string }) => r.kind).sort()).toEqual(
    payload.raidItems.map((r) => r.kind).sort(),
  );
  expect(detail.sourceMappings).toHaveLength(5);
  const health = new DatabaseHealthAssessmentRepository(db);
  if (!await health.retention(pmo)) {
    await health.setRetention(pmo, {
      contentRetentionHours: 24, auditRetentionHours: 48, idempotencyRetentionHours: 72,
    }, randomUUID());
  }
  const assessment = await health.create(manager, projectId, randomUUID(), randomUUID());
  expect(assessment.contentAvailable).toBe(true);
  expect(assessment.input?.signals).toHaveLength(150);
  await grant(pm, projectId, "project_manager", "project");
  const suggestions = await health.scheduleSuggestions(pm, projectId);
  expect(suggestions.items).toHaveLength(151);
  const queue = await new DatabasePmActionQueueRepository(db).read(pm);
  expect(queue.projects.map(({ projectId }) => projectId)).toEqual([projectId]);
  expect(queue.items.filter(({ facet }) => facet === "SCHEDULE")).toHaveLength(151);
  expect(decodePmQueue(queue).items).toEqual(queue.items);
  const replay = await api(manager, "/projects", "POST", payload);
  expect(replay.status).toBe(201);
  expect(await replay.json()).toEqual({ id: projectId });
  expect(
    await db.auditEvent.count({
      where: { event: "project.created", actor: manager.subject },
    }),
  ).toBe(1);
  const conflict = await api(manager, "/projects", "POST", {
    ...payload,
    name: "changed",
  });
  expect(conflict.status).toBe(409);
  expect(JSON.stringify(await conflict.json())).not.toContain("changed");
});
it("new detail denies absent, mismatched, operational, contributor and project-only creation authority", async () => {
  for (const [roles, grantRole, scopeType] of [
    [[], "pmo_admin", "portfolio"],
    [["system_admin"], "system_admin", "portfolio"],
    [["contributor"], "contributor", "portfolio"],
    [["pmo_admin"], "leadership", "portfolio"],
    [["project_manager"], "project_manager", "project"],
  ] as const) {
    const actor: Actor = { ...pmo, subject: randomUUID(), roles: [...roles] };
    await grant(
      actor,
      scopeType === "project" ? projectId : portfolioId,
      grantRole,
      scopeType,
    );
    expect(
      (await api(actor, "/projects", "POST", canonicalFixture(portfolioId)))
        .status,
    ).toBe(404);
    if (scopeType !== "project")
      expect(
        (await api(actor, "/projects/" + projectId + "/canonical")).status,
      ).toBe(404);
  }
  expect(
    (await api(null, "/projects/" + projectId + "/canonical")).status,
  ).toBe(401);
});
it("ordinary permitted canonical readers receive no mapping identifiers or URLs", async () => {
  const reader: Actor = {
    ...pmo,
    subject: randomUUID(),
    roles: ["leadership"],
  };
  await grant(reader, projectId, "leadership", "project");
  const detail = await repository.detail(reader, projectId);
  expect(detail.sourceMappings).toEqual([]);
  expect(detail.sourceMappingsWithheld).toBe(true);
  expect(JSON.stringify(detail)).not.toContain("tracker.example.test");
  expect((await repository.setup(reader)).portfolios).toEqual([]);
});
it("revocation reauthorizes read, setup and idempotent replay", async () => {
  const actor: Actor = { ...pmo, subject: randomUUID() };
  await grant(actor);
  const value = canonicalFixture(portfolioId);
  const created = await repository.createProject(actor, value, randomUUID());
  await db.accessGrant.deleteMany({
    where: { customerId, subject: actor.subject },
  });
  await expect(repository.detail(actor, created.id)).rejects.toMatchObject({
    code: "DENIED",
  });
  await expect(
    repository.createProject(actor, value, randomUUID()),
  ).rejects.toMatchObject({ code: "DENIED" });
  expect((await repository.setup(actor)).portfolios).toEqual([]);
});
it("foreign programme/customer/portfolio cannot reparent a new project", async () => {
  const other = randomUUID();
  await db.portfolio.create({
    data: { id: other, customerId, name: "Other portfolio" },
  });
  await grant(pmo, other);
  await expect(
    repository.createProject(
      pmo,
      canonicalFixture(other, programmeId),
      randomUUID(),
    ),
  ).rejects.toMatchObject({ code: "DENIED" });
  await expect(
    repository.createProject(manager, canonicalFixture(other), randomUUID()),
  ).rejects.toMatchObject({ code: "DENIED" });
  await expect(
    repository.detail({ ...pmo, customerId: randomUUID() }, projectId),
  ).rejects.toMatchObject({ code: "DENIED" });
});
it("concurrent retries create one aggregate; duplicate code and shared external identities roll back atomically", async () => {
  const value = canonicalFixture(portfolioId);
  const result = await Promise.all([
    repository.createProject(pmo, value, randomUUID()),
    repository.createProject(pmo, value, randomUUID()),
  ]);
  expect(result[0]).toEqual(result[1]);
  const before = await db.project.count();
  for (const data of [
    { ...canonicalFixture(portfolioId), code: value.code },
    { ...canonicalFixture(portfolioId), sourceMappings: value.sourceMappings },
  ])
    await expect(
      repository.createProject(pmo, data, randomUUID()),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await db.project.count()).toBe(before);
});
it("programme replay is stable and operation collisions cannot replay a project", async () => {
  const input = {
    code: "REPLAY",
    name: "Replay programme",
    idempotencyKey: randomUUID(),
  };
  const first = await repository.createProgramme(
    pmo,
    portfolioId,
    input,
    randomUUID(),
  );
  expect(
    await repository.createProgramme(pmo, portfolioId, input, randomUUID()),
  ).toEqual(first);
  await expect(
    repository.createProject(
      pmo,
      {
        ...canonicalFixture(portfolioId),
        idempotencyKey: input.idempotencyKey,
      },
      randomUUID(),
    ),
  ).rejects.toMatchObject({ code: "CONFLICT" });
});
it("legacy detail retains original summary and unknown canonical fields", async () => {
  const id = randomUUID();
  await db.project.create({
    data: {
      id,
      customerId,
      portfolioId,
      code: "LEG-" + id,
      name: "Legacy",
      description: "retained",
      reportedStatus: "legacy unchanged",
    },
  });
  const detail = await repository.detail(pmo, id);
  expect(detail.configured).toBe(false);
  expect(detail.creation).toBe(null);
  expect(Object.values(detail.dates).every((v) => v === null)).toBe(true);
  expect(detail.reportedStatus).toBe("legacy unchanged");
});
it("complete aggregates reject SQL update/delete/truncate and post-seal inserts", async () => {
  for (const table of canonicalTables) {
    await expect(
      db.$executeRawUnsafe(`UPDATE "${table}" SET id=id`),
    ).rejects.toThrow();
    await expect(
      db.$executeRawUnsafe(`DELETE FROM "${table}"`),
    ).rejects.toThrow();
    await expect(
      db.$executeRawUnsafe(`TRUNCATE "${table}" CASCADE`),
    ).rejects.toThrow();
  }
  await expect(
    db.project.update({ where: { id: projectId }, data: { name: "tampered" } }),
  ).rejects.toThrow();
  await expect(
    db.sprint.create({
      data: {
        id: randomUUID(),
        customerId,
        projectId,
        key: "LATE",
        name: "Late insert",
      },
    }),
  ).rejects.toThrow();
});
async function draftProject(
  tx: Prisma.TransactionClient,
  id: string,
  sprintsCount = 0,
) {
  await tx.project.create({
    data: {
      id,
      customerId,
      portfolioId,
      code: "DRAFT-" + id,
      name: "Draft invariant probe",
      description: "",
      reportedStatus: "UNKNOWN",
    },
  });
  await tx.canonicalProject.create({
    data: {
      id,
      customerId,
      portfolioId,
      createdBy: pmo.subject,
      responsibilitiesCount: 0,
      sprintsCount,
      milestonesCount: 0,
      workItemsCount: 0,
      requiredWorkItemsCount: 0,
      raidItemsCount: 0,
      sourceMappingsCount: 0,
    },
  });
  await tx.canonicalCreationReceipt.create({
    data: {
      id: randomUUID(),
      customerId,
      portfolioId,
      subject: pmo.subject,
      idempotencyKey: randomUUID(),
      operation: "PROJECT",
      requestHash: "0".repeat(64),
      projectId: id,
    },
  });
}
it("unsealed aggregates reject relations to another project's children at INSERT", async () => {
  const sprint = await db.sprint.findFirstOrThrow({ where: { projectId } });
  const work = await db.workItem.findFirstOrThrow({ where: { projectId } });
  const milestone = await db.milestone.findFirstOrThrow({
    where: { projectId },
  });
  const insertions = [
    (tx: Prisma.TransactionClient, id: string) =>
      tx.workItem.create({
        data: {
          id: randomUUID(),
          customerId,
          projectId: id,
          key: "WI",
          title: "Cross-project sprint",
          state: "OPEN",
          sprintId: sprint.id,
        },
      }),
    (tx: Prisma.TransactionClient, id: string) =>
      tx.requiredWorkItem.create({
        data: {
          id: randomUUID(),
          customerId,
          projectId: id,
          milestoneId: milestone.id,
          workItemId: work.id,
        },
      }),
    (tx: Prisma.TransactionClient, id: string) =>
      tx.canonicalSourceMapping.create({
        data: {
          id: randomUUID(),
          customerId,
          projectId: id,
          sourceSystem: "Synthetic",
          instanceKey: "test",
          externalType: "item",
          externalId: randomUUID(),
          targetType: "WORK_ITEM",
          workItemId: work.id,
        },
      }),
  ];
  for (const insert of insertions) {
    const id = randomUUID();
    await expect(
      db.$transaction(async (tx) => {
        await draftProject(tx, id);
        await insert(tx, id);
        throw new Error("Cross-project INSERT unexpectedly succeeded");
      }),
    ).rejects.toMatchObject({ code: "P2003" });
    expect(await db.project.findUnique({ where: { id } })).toBe(null);
  }
});
it("sealing refuses declared children that have not been inserted", async () => {
  const id = randomUUID();
  await expect(
    db.$transaction(async (tx) => {
      await draftProject(tx, id, 1);
      await tx.canonicalProject.update({
        where: { id },
        data: { sealed: true },
      });
      throw new Error("Incomplete collection unexpectedly sealed");
    }),
  ).rejects.not.toThrow("Incomplete collection unexpectedly sealed");
  expect(await db.project.findUnique({ where: { id } })).toBe(null);
});
it("COMMIT rejects an unsealed receipted project and programme without a receipt", async () => {
  await expect(
    db.$transaction(async (tx) => {
      await tx.programme.create({
        data: {
          id: randomUUID(),
          customerId,
          portfolioId,
          code: "UNCOMMITTED",
          name: "Missing receipt",
          createdBy: pmo.subject,
        },
      });
    }),
  ).rejects.toThrow();
  const id = randomUUID();
  await expect(
    db.$transaction(async (tx) => {
      await draftProject(tx, id);
    }),
  ).rejects.toThrow();
  expect(await db.project.findUnique({ where: { id } })).toBe(null);
});
it("audit and error responses omit sensitive project payloads", async () => {
  const rows = await db.auditEvent.findMany({
    where: { event: { in: ["programme.created", "project.created"] } },
  });
  for (const row of rows) {
    expect(JSON.stringify(row.detail)).not.toContain("Synthetic");
    expect(JSON.stringify(row.detail)).not.toContain("tracker.example.test");
  }
  const invalid = await api(pmo, "/projects", "POST", {
    ...canonicalFixture(portfolioId),
    createdBy: "SECRET-REJECT",
  });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).not.toContain("SECRET-REJECT");
});
it("configured sixth OIDC role authorizes only matching current scope; remapping the same token denies access", async () => {
  const pair = await generateKeyPair("RS256");
  const common = {
    ...process.env,
    AUTH_MODE: "oidc",
    OIDC_ISSUER: "https://identity.example.test",
    OIDC_JWKS_URI: "https://identity.example.test/keys",
    OIDC_AUDIENCE: "pdaa",
    OIDC_CLIENT_ID: "web",
  };
  const signed = await new SignJWT({
    groups: ["portfolio-group"],
    roles: ["pmo_admin"],
  })
    .setProtectedHeader({ alg: "RS256" })
    .setSubject(manager.subject)
    .setIssuer(common.OIDC_ISSUER)
    .setAudience("pdaa")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(pair.privateKey);
  const mapped = new IdentityService(
    loadConfig({
      ...common,
      OIDC_GROUP_ROLE_MAP: JSON.stringify({
        "portfolio-group": ["portfolio_manager"],
      }),
    }),
    async () => pair.publicKey,
  );
  const unmapped = new IdentityService(
    loadConfig({ ...common, OIDC_GROUP_ROLE_MAP: "{}" }),
    async () => pair.publicKey,
  );
  const actor = await mapped.authenticate(signed);
  expect(actor.roles).toEqual(["portfolio_manager"]);
  expect((await repository.detail(actor, projectId)).id).toBe(projectId);
  await expect(
    repository.detail(await unmapped.authenticate(signed), projectId),
  ).rejects.toMatchObject({ code: "DENIED" });
});


it("reopens a closed RAID item atomically with one explicit opened_at fact version", async () => {
  const payload = canonicalFixture(portfolioId, null);
  payload.code = "REOPEN-" + randomUUID().slice(0, 8);
  payload.idempotencyKey = randomUUID().replaceAll("-", "");
  payload.raidItems[0].state = "COMPLETE";
  const created = await api(manager, "/projects", "POST", payload);
  expect(created.status).toBe(201);
  const reopenedProjectId = (await created.json()).id as string;
  const raid = await db.raidItem.findFirstOrThrow({
    where: {
      customerId,
      projectId: reopenedProjectId,
      key: payload.raidItems[0].key,
    },
  });
  const path =
    "/projects/" + reopenedProjectId + "/raid-items/" + raid.id + "/reopen";
  const request = {
    expectedState: "COMPLETE",
    newState: "OPEN",
    expectedFactRevision: 0,
    openedAt: "2026-09-28",
    validUntil: null,
    idempotencyKey: randomUUID().replaceAll("-", ""),
    originalStatement: "Synthetic evidence for a reopened delivery blocker.",
  };
  const malformed = await api(manager, path, "POST", {
    ...request,
    openedAt: undefined,
  });
  expect(malformed.status).toBe(400);
  expect(
    (await db.raidItem.findUniqueOrThrow({ where: { id: raid.id } })).state,
  ).toBe("COMPLETE");

  await expect(
    db.$executeRaw`UPDATE "RaidItem" SET state='OPEN' WHERE id=${raid.id}::uuid`,
  ).rejects.toThrow();

  const leader: Actor = {
    customerId,
    subject: "reopen-leader-" + randomUUID(),
    roles: ["leadership"],
  };
  await grant(leader, reopenedProjectId, "leadership", "project");
  const denied = await api(leader, path, "POST", request);
  expect(denied.status).toBe(404);
  expect(
    (await db.raidItem.findUniqueOrThrow({ where: { id: raid.id } })).state,
  ).toBe("COMPLETE");

  const response = await api(manager, path, "POST", request);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({
    projectId: reopenedProjectId,
    raidItemId: raid.id,
    state: "OPEN",
    factRevision: 1,
    replayed: false,
  });
  const factType = `raid_item.${raid.id}.opened_at`;
  const fact = await db.projectFact.findUniqueOrThrow({
    where: {
      customerId_projectId_factType: {
        customerId,
        projectId: reopenedProjectId,
        factType,
      },
    },
  });
  const versions = await db.projectFactVersion.findMany({
    where: { customerId, projectId: reopenedProjectId, factId: fact.id },
  });
  expect(fact.revision).toBe(1);
  expect(versions).toHaveLength(1);
  expect(versions[0]!.value).toEqual({ type: "date", value: request.openedAt });
  expect(
    await db.factAppendReceipt.count({
      where: {
        customerId,
        projectId: reopenedProjectId,
        subject: manager.subject,
        idempotencyKey: request.idempotencyKey,
      },
    }),
  ).toBe(1);

  const replay = await api(manager, path, "POST", request);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual({ ...result, replayed: true });
  const conflict = await api(manager, path, "POST", {
    ...request,
    openedAt: "2026-09-29",
  });
  expect(conflict.status).toBe(409);
  expect(
    await db.projectFactVersion.count({
      where: { customerId, projectId: reopenedProjectId, factId: fact.id },
    }),
  ).toBe(1);
});

it("rejects a reopen by a different provider before creating a competing opened_at stream", async () => {
  const payload = canonicalFixture(portfolioId, null);
  payload.code = "REOPEN-CROSS-" + randomUUID().slice(0, 8);
  payload.idempotencyKey = randomUUID().replaceAll("-", "");
  payload.raidItems[0].state = "COMPLETE";
  const created = await api(manager, "/projects", "POST", payload);
  expect(created.status).toBe(201);
  const reopenedProjectId = (await created.json()).id as string;
  const raid = await db.raidItem.findFirstOrThrow({
    where: {
      customerId,
      projectId: reopenedProjectId,
      key: payload.raidItems[0].key,
    },
  });
  const factType = `raid_item.${raid.id}.opened_at`;
  const originalAuthor: Actor = {
    customerId,
    subject: "reopen-original-" + randomUUID(),
    roles: ["project_manager"],
  };
  await grant(originalAuthor, reopenedProjectId, "project_manager", "project");
  const facts = new DatabaseProjectFactRepository(db);
  await facts.appendHumanStatement(
    originalAuthor,
    {
      projectId: reopenedProjectId,
      factType,
      expectedRevision: 0,
      idempotencyKey: randomUUID().replaceAll("-", ""),
      value: { type: "date", value: "2026-08-01" },
      effectiveAt: "2026-08-01T00:00:00.000Z",
      validUntil: null,
      originalStatement: "Synthetic prior opened date before the handoff.",
    },
    { correlationId: "raid-reopen-cross-provider" },
  );

  const reopener: Actor = {
    customerId,
    subject: "reopen-next-" + randomUUID(),
    roles: ["project_manager"],
  };
  await grant(reopener, reopenedProjectId, "project_manager", "project");
  const idempotencyKey = randomUUID().replaceAll("-", "");
  const response = await api(
    reopener,
    `/projects/${reopenedProjectId}/raid-items/${raid.id}/reopen`,
    "POST",
    {
      expectedState: "COMPLETE",
      newState: "OPEN",
      expectedFactRevision: 1,
      openedAt: "2026-09-28",
      validUntil: null,
      idempotencyKey,
      originalStatement: "Synthetic reopened date from another authorized manager.",
    },
  );
  expect(response.status).toBe(409);
  expect(
    (await db.raidItem.findUniqueOrThrow({ where: { id: raid.id } })).state,
  ).toBe("COMPLETE");
  const fact = await db.projectFact.findUniqueOrThrow({
    where: {
      customerId_projectId_factType: {
        customerId,
        projectId: reopenedProjectId,
        factType,
      },
    },
  });
  expect(fact.revision).toBe(1);
  expect(
    await db.projectFactVersion.count({
      where: { customerId, projectId: reopenedProjectId, factId: fact.id },
    }),
  ).toBe(1);
  expect(
    await db.raidReopenReceipt.count({
      where: {
        customerId,
        projectId: reopenedProjectId,
        subject: reopener.subject,
        idempotencyKey,
      },
    }),
  ).toBe(0);
  expect(
    await db.factAppendReceipt.count({
      where: {
        customerId,
        projectId: reopenedProjectId,
        subject: reopener.subject,
        idempotencyKey,
      },
    }),
  ).toBe(0);
});
