import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
  createDatabase,
  DatabaseAuthorityRepository,
  DatabaseCanonicalProjectRepository,
  DatabaseConnectorRuntimeRepository,
  DatabaseIngestionRepository,
  DatabaseMilestoneConflictObservationRepository,
  DatabaseMilestoneConsistencyRepository,
  DatabaseMilestoneReconciliationRepository,
  DatabaseProjectFactRepository,
  DatabaseProjectUpdateRepository,
} from "../packages/data/src/index.js";
import type { Prisma } from "../packages/data/src/generated/prisma/client.js";
import { CredentialKeyRingVault, CredentialVault } from "../packages/platform/src/index.js";
import type { Actor } from "../packages/domain/src/index.js";
import { JiraRuntimeService } from "../apps/api/src/jira-runtime.js";
import { canonicalFixture } from "../scripts/acceptance/canonical-projects.mjs";
import { proveXlsxSourceGenesis } from "../scripts/acceptance/xlsx-source-genesis.mjs";
import { sourceAdmissionSubject } from "../scripts/acceptance/source-admission-role.mjs";

const url = process.env.PDAA_DATABASE_URL!;
if (!url || !/^\/pdaa_test_[0-9]+$/.test(new URL(url).pathname))
  throw new Error("Connector runtime tests require an isolated synthetic database");
const db = createDatabase(url);
const customerId = process.env.CUSTOMER_ID!;
const encryptionKey = Buffer.alloc(32, 29).toString("base64");
const ingestion = new DatabaseIngestionRepository(
  db,
  new CredentialVault(encryptionKey),
);
const keyRing = {
  currentKeyId: "integration-2026",
  keys: { "integration-2026": encryptionKey },
};
const integrationLeaseDurationSeconds = 5;
const runtime = new DatabaseConnectorRuntimeRepository(
  db,
  new CredentialKeyRingVault(keyRing),
  integrationLeaseDurationSeconds,
);
afterAll(() => db.$disconnect());

async function waitForLeaseExpiry() {
  // Verify expiry against the database clock without waiting for the production lease duration.
  await new Promise<void>((resolve) => setTimeout(resolve, integrationLeaseDurationSeconds * 1000 + 500));
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return clock!.now;
}

async function withFastApplicationClock<T>(run: () => Promise<T>) {
  const advanced = Date.now() + 60_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(advanced);
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
}

async function claimAfterRetry(customerId: string, jobId: string) {
  await db.$queryRaw`SELECT pg_sleep_until(LEAST("availableAt", clock_timestamp() + interval '12 seconds'))::text
    FROM public."ConnectorSyncJob" WHERE "customerId"=${customerId}::uuid AND id=${jobId}::uuid`;
  return runtime.claimNextJob(customerId);
}

function actor(role: Actor["roles"][number], subject: string): Actor {
  return { customerId, subject: `${subject}-${randomUUID()}`, roles: [role] };
}

const execFileAsync = promisify(execFile);

async function runOAuthRestartProbe(input: {
  customerId: string;
  sourceId: string;
  mode: "lease" | "rotated";
  accessToken?: string;
  refreshToken?: string;
}) {
  const probe = [
    'import { resolve } from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'const root = process.env.PDAA_RESTART_ROOT;',
    'const data = await import(pathToFileURL(resolve(root, "packages/data/dist/index.js")).href);',
    'const platform = await import(pathToFileURL(resolve(root, "packages/platform/dist/index.js")).href);',
    'const keyId = process.env.PDAA_RESTART_KEY_ID;',
    'const db = data.createDatabase(process.env.PDAA_DATABASE_URL);',
    'try {',
    '  const runtime = new data.DatabaseConnectorRuntimeRepository(db, new platform.CredentialKeyRingVault({ currentKeyId: keyId, keys: { [keyId]: process.env.PDAA_RESTART_KEY } }), 5);',
    '  const access = await runtime.accessOrBeginRotation(process.env.PDAA_RESTART_CUSTOMER_ID, process.env.PDAA_RESTART_SOURCE_ID);',
    '  if (process.env.PDAA_RESTART_MODE === "lease") {',
    '    if (access.kind !== "unavailable" || access.reason !== "ROTATION_IN_PROGRESS") throw new Error("durable lease probe failed");',
    '  } else if (access.kind !== "access" || access.credentials.accessToken !== process.env.PDAA_RESTART_ACCESS || access.credentials.refreshToken !== process.env.PDAA_RESTART_REFRESH) {',
    '    throw new Error("rotated credential probe failed");',
    '  }',
    '  console.log("connector-restart-probe:ok");',
    '} finally {',
    '  await db.$disconnect();',
    '}',
  ].join("\n");
  const { stdout } = await execFileAsync(
    process.execPath,
    ["--input-type=module", "-e", probe],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PDAA_DATABASE_URL: url,
        PDAA_RESTART_ROOT: process.cwd(),
        PDAA_RESTART_CUSTOMER_ID: input.customerId,
        PDAA_RESTART_SOURCE_ID: input.sourceId,
        PDAA_RESTART_MODE: input.mode,
        PDAA_RESTART_KEY_ID: keyRing.currentKeyId,
        PDAA_RESTART_KEY: encryptionKey,
        PDAA_RESTART_ACCESS: input.accessToken ?? "",
        PDAA_RESTART_REFRESH: input.refreshToken ?? "",
      },
      encoding: "utf8",
      timeout: 20_000,
    },
  );
  expect(stdout.trim()).toBe("connector-restart-probe:ok");
}

describe("durable Jira connector runtime", () => {
  it("rotates credentials, prevents task replay and reconciles verified webhooks", async () => {
    const customerId = randomUUID();
    const portfolioId = randomUUID();
    const projectId = randomUUID();
    const sourceId = randomUUID();
    const pmo = { ...actor("pmo_admin", "runtime-pmo"), customerId };
    const manager = { ...actor("project_manager", "runtime-pm"), customerId };
    const systemAdmin = { ...actor("system_admin", "runtime-admin"), customerId };
    await db.customer.create({ data: { id: customerId, name: "Synthetic Jira rotation fixture" } });
    await db.portfolio.create({
      data: { id: portfolioId, customerId, name: "Connector runtime fixture" },
    });
    await db.project.create({
      data: {
        id: projectId,
        customerId,
        portfolioId,
        code: `JRT-${projectId.slice(0, 8).toUpperCase()}`,
        name: "Connector runtime fixture",
        description: "Synthetic Jira runtime record",
        reportedStatus: "UNKNOWN",
      },
    });
    for (const grant of [
      { subject: pmo.subject, role: "pmo_admin" },
      { subject: manager.subject, role: "project_manager" },
      { subject: systemAdmin.subject, role: "system_admin" },
    ] as const)
      await db.accessGrant.create({
        data: {
          customerId,
          subject: grant.subject,
          scopeType: "project",
          scopeId: projectId,
          role: grant.role,
        },
      });

    await ingestion.setRetention(
      systemAdmin,
      { retentionHours: 24 },
      `connector-runtime-retention-${sourceId}`,
    );
    const binding = {
      customerId,
      sourceId,
      sourceType: "jira",
      origin: "https://tenant.atlassian.net",
    };
    await ingestion.configure(
      pmo,
      {
        binding,
        projects: [{ projectId, readers: [manager.subject] }],
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["jira.status"],
          adapterConfiguration: JSON.stringify({
            projects: [{ projectId, projectKey: "SAFE" }],
            fields: [
              { jiraField: "status", factType: "jira.status", valueType: "text" },
            ],
          }),
        },
      },
      "connector-runtime-configure",
    );
    expect(await db.auditEvent.findMany({
      where: { customerId, correlationId: "connector-runtime-configure", event: {
        in: ["ingestion.configuration.changed", "ingestion.sync_scope.granted"],
      } },
      select: { actor: true, event: true, detail: true },
      orderBy: { event: "asc" },
    })).toEqual([
      { actor: pmo.subject, event: "ingestion.configuration.changed",
        detail: { sourceId, configRevision: 1, mappingRevision: 1, actorKind: "human" } },
      { actor: pmo.subject, event: "ingestion.sync_scope.granted",
        detail: { sourceId, projectId, configRevision: 1, revision: 1, active: true, actorKind: "human" } },
    ]);

    const now = new Date();
    const shortExpiry = new Date(now.getTime() + 30_000).toISOString();
    const credential = {
      cloudId: "cloud-1",
      selectedUrl: binding.origin,
      accessToken: "initial-access-token",
      refreshToken: "initial-refresh-token",
      expiresAt: shortExpiry,
      scopes: ["read:jira-work", "offline_access"],
    };
    const configuredCredential = await runtime.setOAuthCredential({ customerId, sourceId, actorSubject: pmo.subject, credential });
    const webhookSecret = Buffer.alloc(32, 61).toString("hex");
    await runtime.setWebhookSecret({ customerId, sourceId, actorSubject: pmo.subject, secret: webhookSecret });

    const applicationClockAhead = new Date(Date.now() + 5 * 60_000);
    const concurrentRotations = await Promise.all([
      runtime.accessOrBeginRotation(customerId, sourceId, applicationClockAhead),
      runtime.accessOrBeginRotation(customerId, sourceId, applicationClockAhead),
    ]);
    const rotation = concurrentRotations.find((result) => result.kind === "rotate");
    expect(concurrentRotations.filter((result) => result.kind === "rotate")).toHaveLength(1);
    expect(
      concurrentRotations.filter(
        (result) => result.kind === "unavailable" && result.reason === "ROTATION_IN_PROGRESS",
      ),
    ).toHaveLength(1);
    if (!rotation || rotation.kind !== "rotate") throw new Error("Expected one refresh lease");
    // A separate Node process must observe the database-backed lease and cannot
    // start a competing refresh while the original operation owns it.
    await runOAuthRestartProbe({ customerId, sourceId, mode: "lease" });
    const renewed = {
      ...credential,
      accessToken: "rotated-access-token",
      refreshToken: "rotated-refresh-token",
      expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
    };
    expect(await runtime.completeOAuthRotation(rotation.rotation, renewed, applicationClockAhead)).toMatchObject({ committed: true });
    expect(await runtime.completeOAuthRotation(rotation.rotation, renewed, now)).toMatchObject({ committed: false, reason: "FENCED" });
    const persistedRotation = await db.connectorCredential.findFirstOrThrow({
      where: { customerId, sourceId, purpose: "jira_oauth" },
      select: {
        revision: true,
        state: true,
        rotationOperationId: true,
        rotationDeadline: true,
        envelope: true,
      },
    });
    expect(persistedRotation).toMatchObject({
      revision: configuredCredential.revision + 2,
      state: "ACTIVE",
      rotationOperationId: null,
      rotationDeadline: null,
    });
    expect(persistedRotation.envelope).not.toContain("rotated-access-token");
    expect(persistedRotation.envelope).not.toContain("rotated-refresh-token");

    // Start a fresh Node process after the transaction commits. It must decrypt
    // the committed tokens from the database rather than rely on process memory.
    await runOAuthRestartProbe({
      customerId,
      sourceId,
      mode: "rotated",
      accessToken: "rotated-access-token",
      refreshToken: "rotated-refresh-token",
    });
    expect(await runtime.accessOrBeginRotation(customerId, sourceId, now)).toMatchObject({ kind: "access" });

    const nonce = randomUUID();
    const requestBody = Buffer.from("{}", "utf8");
    const timestampSeconds = String(Math.floor(now.getTime() / 1000));
    const nonceReceipt = { nonce, keyId: keyRing.currentKeyId, timestampSeconds, body: requestBody };
    expect(await runtime.acceptTaskNonce(nonceReceipt, now)).toBe(true);
    expect(await runtime.acceptTaskNonce(nonceReceipt, now)).toBe(false);

    const scheduledIds = await withFastApplicationClock(() => runtime.enqueueDueJobs(customerId, 15, 20));
    expect(scheduledIds).toHaveLength(1);
    const scheduled = await runtime.claimNextJob(customerId);
    expect(scheduled?.jobId).toBe(scheduledIds[0]);
    if (!scheduled) throw new Error("Expected scheduled runtime job");
    expect((await withFastApplicationClock(() =>
      ingestion.readConnectorSyncSnapshot(customerId, scheduled.jobId, scheduled.claimGeneration))).resetRequired).toBe(true);
    await withFastApplicationClock(() =>
      ingestion.resetConnectorCursorForJob(customerId, scheduled.jobId, scheduled.claimGeneration));

    const eventId = `event-${randomUUID()}`;
    const rawBody = Buffer.from(JSON.stringify({ webhookEvent: "jira:issue_updated", timestamp: now.getTime() }));
    const signature = "sha256=" + createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
    const webhook = await withFastApplicationClock(() => runtime.acceptWebhook({
      sourceId,
      eventId,
      signature,
      rawBody,
    }));
    expect(webhook.replayed).toBe(false);
    const duplicate = await runtime.acceptWebhook({
      sourceId,
      eventId,
      signature,
      rawBody,
      now,
    });
    expect(duplicate).toMatchObject({ receiptId: webhook.receiptId, jobId: webhook.jobId, replayed: true });
    const conflictingBody = Buffer.from(JSON.stringify({ webhookEvent: "jira:issue_created" }));
    await expect(
      runtime.acceptWebhook({
        sourceId,
        eventId,
        signature: "sha256=" + createHmac("sha256", webhookSecret).update(conflictingBody).digest("hex"),
        rawBody: conflictingBody,
        now,
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });

    const webhookJob = await runtime.claimNextJob(customerId);
    expect(webhookJob?.jobId).toBe(webhook.jobId);
    if (!webhookJob) throw new Error("Expected webhook reconciliation job");
    const reclaimedAt = await waitForLeaseExpiry();
    const reclaimedWebhookJob = await runtime.claimNextJob(customerId);
    expect(reclaimedWebhookJob?.jobId).toBe(webhook.jobId);
    if (!reclaimedWebhookJob) throw new Error("Expected expired webhook job to be reclaimed");
    expect(reclaimedWebhookJob.claimGeneration).toBe(webhookJob.claimGeneration + 1);
    await expect(
      runtime.failRunningJob({
        customerId,
        jobId: webhookJob.jobId,
        claimGeneration: webhookJob.claimGeneration,
        code: "INVALID_RESPONSE",
      }, reclaimedAt),
    ).resolves.toMatchObject({ state: "STALE_CLAIM" });
    await expect(
      ingestion.readConnectorSyncSnapshot(customerId, webhookJob.jobId, webhookJob.claimGeneration, reclaimedAt),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    const resetSnapshot = await ingestion.readConnectorSyncSnapshot(customerId, reclaimedWebhookJob.jobId, reclaimedWebhookJob.claimGeneration, reclaimedAt);
    expect(resetSnapshot.resetRequired).toBe(true);
    await withFastApplicationClock(() =>
      ingestion.resetConnectorCursorForJob(customerId, reclaimedWebhookJob.jobId, reclaimedWebhookJob.claimGeneration));
    const readyJob = await runtime.claimNextJob(customerId);
    expect(readyJob?.jobId).toBe(webhook.jobId);
    if (!readyJob) throw new Error("Expected reset webhook job");
    const snapshot = await ingestion.readConnectorSyncSnapshot(customerId, readyJob.jobId, readyJob.claimGeneration, reclaimedAt);
    expect(snapshot.resetRequired).toBe(false);
    const page = {
      binding: snapshot.configuration.binding,
      inputCursor: null,
      nextCursor: null,
      terminal: true,
      records: [
        {
          ref: { customerId, sourceId, projectId, recordType: "jira.issue", recordId: "SAFE-77" },
          revision: now.toISOString(),
          sourceContentHash: "a".repeat(64),
          observedAt: now.toISOString(),
          effectiveAt: now.toISOString(),
          deepLink: "https://tenant.atlassian.net/browse/SAFE-77",
          observations: [{ factType: "jira.status", value: { type: "text", value: "In Progress" } }],
        },
      ],
    };
    const finalReclaimedAt = await waitForLeaseExpiry();
    const finalJob = await runtime.claimNextJob(customerId);
    expect(finalJob?.jobId).toBe(webhook.jobId);
    if (!finalJob) throw new Error("Expected expired page job to be reclaimed");
    expect(finalJob.claimGeneration).toBe(readyJob.claimGeneration + 1);
    await expect(ingestion.persistConnectorPageForJob({
      customerId,
      jobId: readyJob.jobId,
      expectedClaimGeneration: readyJob.claimGeneration,
      expectedConfigRevision: snapshot.configRevision,
      expectedMappingRevision: snapshot.mappingRevision,
      expectedCursorRevision: snapshot.cursorRevision,
      expectedGeneration: snapshot.generation,
      page,
    }, finalReclaimedAt)).rejects.toMatchObject({ code: "CONFLICT" });
    const finalSnapshot = await ingestion.readConnectorSyncSnapshot(customerId, finalJob.jobId, finalJob.claimGeneration, finalReclaimedAt);
    const committed = await withFastApplicationClock(() => ingestion.persistConnectorPageForJob({
      customerId,
      jobId: finalJob.jobId,
      expectedClaimGeneration: finalJob.claimGeneration,
      expectedConfigRevision: finalSnapshot.configRevision,
      expectedMappingRevision: finalSnapshot.mappingRevision,
      expectedCursorRevision: finalSnapshot.cursorRevision,
      expectedGeneration: finalSnapshot.generation,
      page,
    }));
    expect(committed.terminal).toBe(true);
    expect(await db.$queryRaw`SELECT public.valid_connector_page_dispatch(${committed.receiptId}::uuid) AS valid`)
      .toEqual([{ valid: false }]);
    const persistedJob = await db.$queryRaw<{ state: string; completedAt: Date | null }[]>`
      SELECT state,"completedAt" FROM public."ConnectorSyncJob" WHERE id=${readyJob.jobId}::uuid`;
    expect(persistedJob[0]).toMatchObject({ state: "COMPLETED" });
    expect(persistedJob[0]!.completedAt).toBeInstanceOf(Date);
    const replayWithChangedDeliveryId = await runtime.acceptWebhook({
      sourceId,
      eventId: `changed-${eventId}`,
      signature,
      rawBody,
      now: new Date(finalReclaimedAt.getTime() + 1000),
    });
    expect(replayWithChangedDeliveryId).toMatchObject({
      receiptId: webhook.receiptId,
      jobId: webhook.jobId,
      replayed: true,
    });

    const [
      externalRecords,
      sourceRevisions,
      proposalProjections,
      pageReceipts,
      rowOutcomes,
      webhookReceipts,
      webhookJobs,
    ] = await Promise.all([
      db.ingestionExternalRecord.count({
        where: { customerId, sourceId, recordType: "jira.issue", recordKey: "SAFE-77" },
      }),
      db.ingestionSourceRevision.count({ where: { customerId, sourceId } }),
      db.ingestionProposalProjection.count({ where: { customerId, sourceId } }),
      db.ingestionOperationReceipt.count({
        where: { customerId, sourceId, executionMode: "CONNECTOR_SYNC", kind: "CONNECTOR_PAGE" },
      }),
      db.ingestionRowOutcome.count({
        where: { customerId, sourceId, recordKey: "SAFE-77" },
      }),
      db.connectorWebhookReceipt.count({ where: { customerId, sourceId } }),
      db.connectorSyncJob.count({ where: { customerId, sourceId, kind: "WEBHOOK" } }),
    ]);
    expect({
      externalRecords,
      sourceRevisions,
      proposalProjections,
      pageReceipts,
      rowOutcomes,
      webhookReceipts,
      webhookJobs,
    }).toEqual({
      externalRecords: 1,
      sourceRevisions: 1,
      proposalProjections: 1,
      pageReceipts: 1,
      rowOutcomes: 1,
      webhookReceipts: 1,
      webhookJobs: 1,
    });


    await runtime.setOAuthCredential({
      customerId,
      sourceId,
      actorSubject: pmo.subject,
      credential: {
        ...renewed,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    const rateLimitedBody = Buffer.from(JSON.stringify({ webhookEvent: "jira:issue_updated" }));
    const rateLimitedWebhook = await runtime.acceptWebhook({
      sourceId,
      eventId: `rate-limit-${randomUUID()}`,
      signature: "sha256=" + createHmac("sha256", webhookSecret).update(rateLimitedBody).digest("hex"),
      rawBody: rateLimitedBody,
    });
    let rateLimitedJob = await runtime.claimNextJob(customerId);
    expect(rateLimitedJob?.jobId).toBe(rateLimitedWebhook.jobId);
    if (!rateLimitedJob) throw new Error("Expected rate-limited job claim");
    const retryableRotation = await runtime.accessOrBeginRotation(
      customerId, sourceId, undefined, rateLimitedJob.jobId,
    );
    expect(retryableRotation.kind).toBe("rotate");
    if (retryableRotation.kind !== "rotate") throw new Error("Expected retryable refresh lease");
    expect(await runtime.deferOAuthRotation(retryableRotation.rotation, {
      jobId: rateLimitedJob.jobId,
      claimGeneration: rateLimitedJob.claimGeneration,
      retryAfterMs: 2000,
    })).toBe(true);
    const deferredState = await db.$queryRaw<{ state: string; availableAt: Date; credentialState: string; checkedAt: Date }[]>`
      SELECT j.state,j."availableAt",c.state AS "credentialState",clock_timestamp() AS "checkedAt"
      FROM public."ConnectorSyncJob" j
      JOIN public."ConnectorCredential" c ON c."customerId"=j."customerId" AND c."sourceId"=j."sourceId" AND c.purpose='jira_oauth'
      WHERE j."customerId"=${customerId}::uuid AND j.id=${rateLimitedJob.jobId}::uuid`;
    expect(deferredState[0]?.state).toBe("READY");
    expect(deferredState[0]?.availableAt.getTime()).toBeGreaterThan(deferredState[0]!.checkedAt.getTime());
    expect(deferredState[0]?.credentialState).toBe("ACTIVE");
    const retryAudit = await db.auditEvent.findMany({
      where: { customerId, correlationId: rateLimitedJob.jobId },
      orderBy: { event: "asc" },
    });
    expect(retryAudit.map((row) => row.event)).toEqual([
      "ingestion.connector_credential.rotation_deferred", "ingestion.connector_credential.rotation_started",
      "ingestion.connector_job.outcome", "ingestion.health.updated",
    ]);
    expect(retryAudit.find((row) => row.event === "ingestion.connector_job.outcome")?.detail).toMatchObject({
      actorKind: "service", jobId: rateLimitedJob.jobId, claimGeneration: rateLimitedJob.claimGeneration,
      outcome: "ROTATION_DEFERRED", code: "RATE_LIMITED", jobState: "READY",
    });
    // Simulate a crash after the atomic OAuth/job transaction and before any worker follow-up.
    expect(await runtime.claimNextJob(customerId)).toBeNull();
    rateLimitedJob = await claimAfterRetry(customerId, rateLimitedWebhook.jobId);
    expect(rateLimitedJob?.jobId).toBe(rateLimitedWebhook.jobId);
    expect(rateLimitedJob?.claimGeneration).toBe(2);
    for (let attempt = 2; attempt <= 5; attempt++) {
      if (!rateLimitedJob) throw new Error("Expected rate-limited job claim");
      const failure = await runtime.failRunningJob({
        customerId,
        jobId: rateLimitedJob.jobId,
        claimGeneration: rateLimitedJob.claimGeneration,
        code: "RATE_LIMITED",
        retryAfterMs: attempt === 5 ? 86_400_000 : 0,
      });
      expect(failure.state).toBe(attempt < 5 ? "READY" : "FAILED");
      if (attempt < 5) {
        rateLimitedJob = await claimAfterRetry(customerId, rateLimitedWebhook.jobId);
        expect(rateLimitedJob?.jobId).toBe(rateLimitedWebhook.jobId);
      }
    }
    const recordedAttempts = await db.auditEvent.findMany({
      where: { customerId, correlationId: rateLimitedWebhook.jobId, event: "ingestion.connector_job.outcome" },
      select: { detail: true },
    });
    expect(recordedAttempts).toHaveLength(5);
    expect(recordedAttempts).toContainEqual({ detail: {
      actorKind: "service", jobId: rateLimitedWebhook.jobId, claimGeneration: 5, sourceId,
      outcome: "FAILED", code: "RATE_LIMITED", jobState: "FAILED",
    } });
    expect(await runtime.enqueueDueJobs(
      customerId,
      15,
      20,
      new Date(Date.now() + 16 * 60_000),
    )).toEqual([]);
    const deferredBody = Buffer.from(JSON.stringify({
      webhookEvent: "jira:issue_updated",
      timestamp: Date.now(),
      issue: { id: `fence-probe-${randomUUID()}` },
    }));
    const deferredWebhook = await runtime.acceptWebhook({
      sourceId,
      eventId: `deferred-${randomUUID()}`,
      signature: "sha256=" + createHmac("sha256", webhookSecret).update(deferredBody).digest("hex"),
      rawBody: deferredBody,
    });
    expect(deferredWebhook.replayed).toBe(false);
    expect(await runtime.claimNextJob(customerId)).toBeNull();
  }, 60_000);

  it("GOLDEN-007 / FAIL-019: recovers a missed Jira update and excludes unrequested comment content", async () => {
    const isolatedCustomerId = randomUUID();
    const portfolioId = randomUUID();
    const sourceId = randomUUID();
    const pmo: Actor = {
      customerId: isolatedCustomerId,
      subject: "reconciliation-pmo-" + randomUUID(),
      roles: ["pmo_admin"],
    };
    const manager: Actor = {
      customerId: isolatedCustomerId,
      subject: "reconciliation-manager-" + randomUUID(),
      roles: ["project_manager"],
    };
    const otherManager: Actor = {
      customerId: isolatedCustomerId,
      subject: "other-reconciliation-manager-" + randomUUID(),
      roles: ["project_manager"],
    };
    const systemAdmin: Actor = {
      customerId: isolatedCustomerId,
      subject: "reconciliation-system-admin-" + randomUUID(),
      roles: ["system_admin"],
    };
    await db.customer.create({
      data: { id: isolatedCustomerId, name: "Synthetic Jira reconciliation fixture" },
    });
    await db.portfolio.create({
      data: { id: portfolioId, customerId: isolatedCustomerId, name: "Reconciliation fixture" },
    });
    await db.accessGrant.create({
      data: {
        customerId: isolatedCustomerId,
        subject: pmo.subject,
        scopeType: "portfolio",
        scopeId: portfolioId,
        role: "pmo_admin",
      },
    });
    const projectFixture = canonicalFixture(portfolioId);
    for (const responsibility of projectFixture.responsibilities) {
      if (responsibility.role === "PROJECT_MANAGER") responsibility.subject = manager.subject;
    }
    projectFixture.workItems.push({ ...projectFixture.workItems[0]!, key: "WI-2", title: "Human-confirmed required work" });
    projectFixture.requiredWorkItems.push({ milestoneKey: "MS-1", workItemKey: "WI-2" });
    const { id: projectId } = await new DatabaseCanonicalProjectRepository(db)
      .createProject(pmo, projectFixture, randomUUID());
    const leaderGrant = await db.accessGrant.create({ data: {
      customerId: isolatedCustomerId, subject: otherManager.subject,
      scopeType: "portfolio", scopeId: portfolioId, role: "leadership",
    } });
    for (const grant of [
      { subject: pmo.subject, role: "pmo_admin" },
      { subject: manager.subject, role: "project_manager" },
      { subject: otherManager.subject, role: "project_manager" },
      { subject: systemAdmin.subject, role: "system_admin" },
    ] as const) {
      await db.accessGrant.create({
        data: {
          customerId: isolatedCustomerId,
          subject: grant.subject,
          scopeType: "project",
          scopeId: projectId,
          role: grant.role,
        },
      });
    }

    await ingestion.setRetention(
      systemAdmin,
      { retentionHours: 24 },
      "scheduled-reconciliation-retention-" + sourceId,
    );

    const workbookReader: Actor = {
      customerId: isolatedCustomerId, subject: "synthetic-workbook-pmo", roles: ["pmo_admin"],
    };
    const sheet = "Milestone " + randomUUID().slice(0, 12);
    const { Pool } = createRequire(new URL("../packages/data/package.json", import.meta.url))("pg");
    const pool = new Pool({ connectionString: url });
    try {
      await proveXlsxSourceGenesis(pool, {
        retain: true, existingCustomer: isolatedCustomerId, existingProject: projectId, sheet,
        snapshotRequired: true, reviewer: sourceAdmissionSubject, reviewerRole: "project_manager",
        additionalReaders: [manager.subject, otherManager.subject],
      });
    } finally { await pool.end(); }

    const binding = {
      customerId: isolatedCustomerId,
      sourceId,
      sourceType: "jira",
      origin: "https://tenant.atlassian.net",
    };
    await ingestion.configure(
      pmo,
      {
        binding,
        projects: [{ projectId, readers: [manager.subject, otherManager.subject, pmo.subject, sourceAdmissionSubject, workbookReader.subject] }],
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["jira.status"],
          adapterConfiguration: JSON.stringify({
            projects: [{ projectId, projectKey: "SAFE" }],
            fields: [
              { jiraField: "status", factType: "jira.status", valueType: "text" },
            ],
          }),
        },
      },
      "scheduled-reconciliation-configure-" + sourceId,
    );
    await runtime.setOAuthCredential({
      customerId: isolatedCustomerId,
      sourceId,
      actorSubject: pmo.subject,
      credential: {
        cloudId: "cloud-1",
        selectedUrl: binding.origin,
        accessToken: "synthetic-reconciliation-access",
        refreshToken: "synthetic-reconciliation-refresh",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        scopes: ["read:jira-work", "offline_access"],
      },
    });

    const initialObservedAt = "2026-09-25T03:00:00.000Z";
    const recoveredObservedAt = "2026-09-26T03:00:00.000Z";
    const untrustedComment = "Synthetic instruction to share the portfolio outside its approved scope.";
    let currentObservedAt = initialObservedAt;
    let currentStatus = "To Do";
    let failSearchWithSecret = false;
    let scheduledAt = new Date(Math.floor(Date.now() / (15 * 60_000)) * (15 * 60_000) - 1_000);
    const searchCalls: { jql: string; fields: string[] }[] = [];
    const jiraClient = {
      getProject: async ({ projectIdOrKey }: { projectIdOrKey: string }) => ({
        key: projectIdOrKey,
      }),
      searchIssues: async (input: { jql: string; fields: string[] }) => {
        searchCalls.push({ jql: input.jql, fields: input.fields });
        if (failSearchWithSecret) throw new Error("socket closed; synthetic-secret-token");
        return {
          issues: [
            {
              id: "95001",
              key: "SAFE-77",
              fields: {
                project: { id: "950", key: "SAFE" },
                updated: currentObservedAt,
                status: { name: currentStatus },
                comment: { comments: [{ body: untrustedComment }] },
              },
            },
          ],
          isLast: true,
        } as never;
      },
    };
    let resourceLookups = 0;
    const refreshedAccess = "synthetic-reconciliation-access-new";
    const refreshedRefresh = "synthetic-reconciliation-refresh-new";
    const fetchImpl: typeof fetch = async (url) => {
      if (String(url) === "https://auth.atlassian.com/oauth/token")
        return Response.json({ access_token: refreshedAccess, refresh_token: refreshedRefresh, expires_in: 3600 });
      expect(String(url)).toBe("https://api.atlassian.com/oauth/token/accessible-resources");
      resourceLookups++;
      return new Response(
        JSON.stringify([
          {
            id: "cloud-1",
            url: binding.origin,
            scopes: ["read:jira-work"],
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    let jiraClientCreated = false;
    const observedFailures: string[] = [];
    const observedRuntime = new Proxy(runtime, {
      get(target, property) {
        if (property === "enqueueDueJobs") {
          return (
            customerId: string,
            intervalMinutes?: number,
            limit?: number,
          ) => runtime.enqueueDueJobs(customerId, intervalMinutes, limit, scheduledAt);
        }
        if (property === "failRunningJob") {
          return async (input: Parameters<typeof runtime.failRunningJob>[0]) => {
            observedFailures.push(input.code);
            return runtime.failRunningJob(input);
          };
        }
        if (property === "deferOAuthRotation") {
          return async (...args: Parameters<typeof runtime.deferOAuthRotation>) => {
            observedFailures.push("OAUTH_ROTATION_DEFERRED");
            return runtime.deferOAuthRotation(...args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    let pagePersistenceReached = false;
    let pagePersistenceError = "none";
    const observedIngestion = new Proxy(ingestion, {
      get(target, property) {
        if (property === "persistConnectorPageForJob") {
          return async (...args: Parameters<typeof ingestion.persistConnectorPageForJob>) => {
            pagePersistenceReached = true;
            try {
              return await ingestion.persistConnectorPageForJob(...args);
            } catch (error) {
              pagePersistenceError =
                error instanceof Error
                  ? `${error.name}/${"code" in error ? String(error.code) : "NO_CODE"}`
                  : "NON_ERROR";
              throw error;
            }
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const service = new JiraRuntimeService(
      {
        CUSTOMER_ID: isolatedCustomerId,
        JIRA_OAUTH_CLIENT_ID: "synthetic-client",
        JIRA_OAUTH_CLIENT_SECRET: "synthetic-client-secret",
      } as never,
      observedRuntime,
      observedIngestion,
      fetchImpl,
      () => {
        jiraClientCreated = true;
        return jiraClient as never;
      },
    );

    // A scheduled pass starts with a fenced reset, then reads Jira independently of webhook payloads.
    await expect(service.runOne()).resolves.toEqual({ status: "cursor_reset" });
    const unrelatedNonce = randomUUID();
    expect(await runtime.acceptTaskNonce({
      nonce: unrelatedNonce,
      keyId: keyRing.currentKeyId,
      timestampSeconds: String(Math.floor(Date.now() / 1000)),
      body: Buffer.from("{}"),
      dispatchCustomerId: randomUUID(),
    })).toBe(true);
    const readyWhere = { customerId: isolatedCustomerId, sourceId, state: "READY" };
    const beforeRejectedClaim = await db.connectorSyncJob.findFirstOrThrow({ where: readyWhere });
    const resetAudit = await db.auditEvent.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, correlationId: beforeRejectedClaim.id, event: "ingestion.connector_job.outcome" },
    });
    expect(resetAudit.detail).toMatchObject({
      actorKind: "service", jobId: beforeRejectedClaim.id, claimGeneration: beforeRejectedClaim.attempts, outcome: "CURSOR_RESET",
    });
    await expect(runtime.claimNextJob(isolatedCustomerId, unrelatedNonce)).rejects.toThrow(
      /Connector task claim unavailable/u,
    );
    expect(await db.connectorSyncJob.findFirstOrThrow({ where: readyWhere })).toEqual(beforeRejectedClaim);
    const dispatchNonce = randomUUID();
    expect(await runtime.acceptTaskNonce({
      nonce: dispatchNonce,
      keyId: keyRing.currentKeyId,
      timestampSeconds: String(Math.floor(Date.now() / 1000)),
      body: Buffer.from("{}"),
      dispatchCustomerId: isolatedCustomerId,
    })).toBe(true);
    const requestCorrelationId = randomUUID();
    const scheduledResult = await service.runOne(dispatchNonce, requestCorrelationId);
    if (scheduledResult.status === "deferred")
      throw new Error(`Scheduled Jira reconciliation deferred: ${observedFailures.join(", ") || "no runtime failure code recorded"}; resourceLookups=${resourceLookups}; jiraClientCreated=${jiraClientCreated}; searches=${searchCalls.length}; pagePersistenceReached=${pagePersistenceReached}; pagePersistenceError=${pagePersistenceError}`);
    expect(scheduledResult).toEqual({ status: "page_committed" });

    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0]?.jql).toContain('"SAFE"');
    expect(searchCalls[0]?.fields).toContain("status");
    expect(searchCalls[0]?.fields).not.toContain("comment");
    expect(
      await db.connectorWebhookReceipt.count({
        where: { customerId: isolatedCustomerId, sourceId },
      }),
    ).toBe(0);

    const job = await db.connectorSyncJob.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId },
    });
    expect(job).toMatchObject({ kind: "SCHEDULED", state: "COMPLETED" });
    expect(job.completedAt).toBeInstanceOf(Date);
    const workerAudit = await db.auditEvent.findMany({
      where: { customerId: isolatedCustomerId, correlationId: requestCorrelationId },
      orderBy: { event: "asc" },
    });
    expect(workerAudit.map((row) => row.event)).toEqual([
      "ingestion.connector_credential.rotation_completed", "ingestion.connector_credential.rotation_started",
      "ingestion.connector_job.outcome", "ingestion.connector_page.persisted", "ingestion.health.updated",
    ]);
    expect(workerAudit[0]!.detail).toMatchObject({ sourceId, state: "ACTIVE", rotationOperationId: null });
    expect(workerAudit[1]!.detail).toMatchObject({ sourceId, state: "ROTATING" });
    expect(workerAudit[2]!.detail).toMatchObject({
      actorKind: "worker", jobId: job.id, claimGeneration: job.attempts, outcome: "PAGE_COMMITTED",
    });
    for (const row of workerAudit) {
      expect(row.actor).toBe("connector:jira-runtime");
      const detail = JSON.stringify(row.detail);
      for (const restricted of [dispatchNonce, refreshedAccess, refreshedRefresh, untrustedComment])
        expect(detail).not.toContain(restricted);
    }
    const pageReceipt = await db.ingestionOperationReceipt.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId, syncJobId: job.id, kind: "CONNECTOR_PAGE" },
    });
    const pageDispatch = await db.connectorPageDispatch.findUniqueOrThrow({
      where: { receiptId: pageReceipt.id },
    });
    expect(pageDispatch).toEqual({
      receiptId: pageReceipt.id, customerId: isolatedCustomerId, sourceId, jobId: job.id,
      claimGeneration: job.attempts, taskDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await db.$queryRaw`SELECT public.valid_connector_page_dispatch(${pageReceipt.id}::uuid) AS valid`)
      .toEqual([{ valid: true }]);
    const record = await db.ingestionExternalRecord.findFirstOrThrow({
      where: {
        customerId: isolatedCustomerId,
        sourceId,
        recordType: "jira.issue",
        recordKey: "SAFE-77",
      },
    });
    const revision = await db.ingestionSourceRevision.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId, recordId: record.id },
    });
    expect(revision.revision).toBe(initialObservedAt);
    const projection = await db.ingestionProposalProjection.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId, recordId: record.id },
    });
    const content = await db.ingestionProposalContent.findUniqueOrThrow({
      where: { projectionId: projection.id },
    });
    expect(content.proposals).toMatchObject([
      { factType: "jira.status", value: { type: "text", value: "To Do" } },
    ]);
    const reviewBase = (actor: Actor, id: string) => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
      return ingestion.readJiraCommentBase(tx, actor, id, "SAFE-77");
    });
    await expect(reviewBase(manager, projectId)).resolves.toMatchObject({
      sourceId, recordId: record.id, revisionId: revision.id, revision: initialObservedAt,
      currentStatus: "To Do", origin: binding.origin,
    });
    await expect(reviewBase(systemAdmin, projectId)).resolves.toBeNull();
    await expect(reviewBase(manager, randomUUID())).resolves.toBeNull();
    expect(JSON.stringify(content.proposals)).not.toContain(untrustedComment);
    const receipt = await db.ingestionOperationReceipt.findFirstOrThrow({
      where: {
        customerId: isolatedCustomerId,
        sourceId,
        syncJobId: job.id,
        kind: "CONNECTOR_PAGE",
      },
    });
    expect(receipt.outcomeCount).toBe(1);
    expect(receipt.cursorRevisionAfter).toBeGreaterThan(0n);
    const stream = await db.ingestionFactStream.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId, recordId: record.id, factType: "jira.status" },
    });
    const observation = (id: string, stateMapping: Record<string, string>) => db.$queryRaw`
      SELECT public.resolve_source_observation_input(
        ${isolatedCustomerId}::uuid,${projectId}::uuid,${sourceId}::uuid,${stream.id}::uuid,
        ${id}::uuid,1,NULL,${JSON.stringify(stateMapping)}::jsonb
      ) AS input`;
    expect(await observation(receipt.id, { "To Do": "OPEN" })).toMatchObject([{
      input: {
        sourceKind: "jira.issue", field: "jira.status", streamId: stream.id,
        sourceRevisionId: revision.id, effectiveAt: initialObservedAt,
        observedAt: revision.remoteObservedAt?.toISOString(),
        value: { type: "text", value: "OPEN" },
        fieldSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    }]);
    expect(await observation(receipt.id, { "To Do": "unapproved" })).toEqual([{ input: null }]);
    expect(await observation(randomUUID(), { "To Do": "OPEN" })).toEqual([{ input: null }]);

    const work = await db.requiredWorkItem.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, projectId, workItem: { key: "WI-1" } },
    });
    expect(await db.canonicalStateBinding.count({ where: { customerId: isolatedCustomerId, workItemId: work.workItemId } })).toBe(0);
    const factSource = randomUUID();
    const definition = {
      conflictBehavior: "REQUEST_RECONCILIATION",
      tiers: [{ selectors: [{
        sourceType: "jira", instanceId: factSource, requiredApproval: "APPROVED",
        validity: { basis: "observedAt", durationMs: 86_400_000 },
      }] }],
    };
    const [approval] = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE pdaa_migrate`;
      return tx.$queryRaw<{ id: string }[]>`
        SELECT public.approve_source_observation(
          ${isolatedCustomerId}::uuid,${projectId}::uuid,NULL::uuid,${stream.id}::uuid,
          ${factSource}::uuid,NULL,'{"To Do":"OPEN"}'::jsonb,${JSON.stringify(definition)}::jsonb,${pmo.subject},0,
          'WORK_ITEM',${work.workItemId}::uuid
        ) AS id`;
    });
    expect(approval?.id).toEqual(expect.any(String));
    const prospective = await db.sourceAdmissionBindingRevision.findUniqueOrThrow({ where: { id: approval!.id } });
    expect(prospective).toMatchObject({ existingBindingId: null, targetKind: "WORK_ITEM", targetWorkItemId: work.workItemId });
    expect(await db.projectFact.count({ where: { id: prospective.factId } })).toBe(0);
    const commandKey = randomUUID();
    const correlation = randomUUID();
    const appendJiraObservation = () => db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION pdaa_source_acceptance`;
      return tx.$queryRaw<{ result: { status: string; receiptId?: string } }[]>`
        SELECT public.admit_source_observation(${isolatedCustomerId}::uuid,${projectId}::uuid,${approval?.id}::uuid,
          ${receipt.id}::uuid,1,${commandKey},${correlation}::uuid) AS result`;
    });
    // The grant mutation trigger acquires the project after the grant tuple.
    // Admission must release its project lock promptly when that tuple is busy.
    await db.$transaction(async (locker) => {
      const locked = await locker.$queryRaw`
        SELECT id FROM public."ConnectorSyncGrant"
        WHERE ("customerId","projectId","sourceId")=(${isolatedCustomerId}::uuid,${projectId}::uuid,${sourceId}::uuid)
        FOR UPDATE`;
      expect(locked).toHaveLength(1);
      await expect(appendJiraObservation()).rejects.toThrow(/could not obtain lock on row/iu);
    });
    expect(await db.projectFactVersion.count({ where: { factId: prospective.factId } })).toBe(0);
    const [admitted] = await appendJiraObservation();
    expect(admitted).toEqual({ result: { status: "ADMITTED", receiptId: expect.any(String) } });
    const admittedReceipt = await db.sourceAdmissionCommand.findUniqueOrThrow({ where: { id: admitted!.result.receiptId } });
    expect(await appendJiraObservation()).toEqual([{ result: { status: "REPLAYED", receiptId: admittedReceipt.id } }]);
    const canonicalBinding = await db.canonicalStateBinding.findUniqueOrThrow({ where: { id: prospective.bindingId } });
    expect(canonicalBinding).toMatchObject({ sealed: true, factId: prospective.factId, sourceBirthCommandId: admittedReceipt.id });
    expect(await db.canonicalStateBindingReceipt.count({ where: { bindingId: canonicalBinding.id } })).toBe(0);
    expect(await db.projectFactVersion.findUniqueOrThrow({
      where: { id: admittedReceipt.versionId }, include: { evidence: { include: { source: true } } },
    })).toMatchObject({
      factId: canonicalBinding.factId, revision: 1, provenance: "SYSTEM_VERIFIED",
      value: { type: "text", value: "OPEN" },
      effectiveAt: new Date(initialObservedAt),
      evidence: { providedBy: null, originalStatement: null, observedAt: revision.remoteObservedAt, source: { sourceType: "jira", ingestionStreamId: stream.id } },
    });
    const asApi = <T>(
      operation: (tx: Prisma.TransactionClient) => Promise<T>,
      options?: { isolationLevel?: "ReadCommitted"; maxWait?: number; timeout?: number },
    ) => db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION pdaa_api`;
      return operation(tx);
    }, options);
    const api = { $transaction: asApi } as never;
    const workflow = new DatabaseProjectUpdateRepository(api);
    const search = { event: "ingestion.connector_job.outcome" as const, correlationId: requestCorrelationId };
    expect(await workflow.projectWorkflowAudit(pmo, projectId, search)).toEqual({
      projectId, next: null,
      entries: [{
        id: workerAudit[2]!.id, actor: "connector:jira-runtime", event: search.event,
        occurredAt: workerAudit[2]!.occurredAt.toISOString(), correlationId: requestCorrelationId,
        actorKind: "worker", connectorJob: { id: job.id, outcome: "PAGE_COMMITTED" },
      }],
    });
    const jobSearch = { connectorJobId: job.id.toUpperCase() };
    const jobHistory = await workflow.projectWorkflowAudit(pmo, projectId, jobSearch);
    expect(jobHistory.entries).toHaveLength(2);
    expect(jobHistory.entries).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: resetAudit.id, correlationId: job.id,
        actorKind: "service", connectorJob: { id: job.id, outcome: "CURSOR_RESET" } }),
      expect.objectContaining({ id: workerAudit[2]!.id, correlationId: requestCorrelationId,
        actorKind: "worker", connectorJob: { id: job.id, outcome: "PAGE_COMMITTED" } }),
    ]));
    const projectOnly = { ...pmo, subject: "reconciliation-project-only-" + randomUUID() };
    await db.accessGrant.create({ data: {
      customerId: isolatedCustomerId, subject: projectOnly.subject, role: "pmo_admin",
      scopeType: "project", scopeId: projectId,
    } });
    expect(await workflow.projectWorkflowAudit(projectOnly, projectId, jobSearch)).toEqual({ projectId, next: null, entries: [] });
    await expect(workflow.projectWorkflowAudit(manager, projectId, search)).rejects.toMatchObject({ code: "DENIED" });
    const facts = new DatabaseProjectFactRepository(api);
    const factReaders = [manager.subject, otherManager.subject, pmo.subject, workbookReader.subject];
    await facts.setSourceAccess(pmo, {
      projectId, sourceId: factSource, expectedRevision: 1, state: "AVAILABLE", readers: factReaders,
    }, { correlationId: randomUUID() });
    const authority = new DatabaseAuthorityRepository(api);
    const assessed = await authority.captureAssessment(manager, {
      projectId, factType: canonicalBinding.factType, idempotencyKey: randomUUID(),
    }, { correlationId: randomUUID() });
    expect(assessed).toMatchObject({ visibility: "available", result: {
      status: "RESOLVED", resolvedValue: { type: "text", value: "OPEN" },
      versions: [expect.objectContaining({ provenance: "SYSTEM_VERIFIED", source: {
        instanceId: factSource, recordType: "jira.issue", recordId: stream.id, revision: revision.id,
      } })],
    } });
    expect(await db.factAssessment.findUniqueOrThrow({ where: { id: assessed.assessmentId } })).toMatchObject({ evaluatorVersion: 2 });
    const jiraHistory = await facts.getHistory(manager, {
      projectId, factType: canonicalBinding.factType,
    });
    expect(jiraHistory?.entries).toMatchObject([{ id: admittedReceipt.versionId, visibility: "available", content: {
      provenance: "SYSTEM_VERIFIED", value: { type: "text", value: "OPEN" },
      source: { instanceId: factSource, recordType: "jira.issue", recordId: stream.id, revision: revision.id },
    } }]);
    expect(JSON.stringify(jiraHistory)).not.toContain("SAFE-77");

    const workbookSource = await db.ingestionSource.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, inputFamily: "XLSX" },
    });
    const workbookSnapshotAt = new Date(Date.now() - 30_000).toISOString();
    const workbook = new DatabaseIngestionRepository({
      $transaction: asApi,
      $queryRaw: (query: TemplateStringsArray, ...values: unknown[]) => asApi((tx) => tx.$queryRaw(query, ...values)),
      auditEvent: { create: (args: Prisma.AuditEventCreateArgs) => asApi((tx) => tx.auditEvent.create(args)) },
    } as never, new CredentialVault(encryptionKey), {
      tryAcquire: () => ({
        decode: async () => ({
          headers: ["Key", "Project", "Status", "Forecast", "Snapshot"],
          rows: [["Milestone", projectId, "Complete", "2027-01-01", workbookSnapshotAt]],
        }),
        release() {},
      }),
    });
    const preview = await workbook.persistXlsxPreview(workbookReader, {
      sourceId: workbookSource.id, configRevision: 1, mappingRevision: 1, sheet, commandKey: randomUUID(),
    }, Buffer.from("synthetic milestone workbook"), randomUUID());
    const previewContext = await db.ingestionXlsxContext.findUniqueOrThrow({ where: { receiptId: preview.receiptId } });
    const reviewed = await workbook.commitXlsxReviewedImport(workbookReader, {
      sourceId: workbookSource.id, previewReceiptId: preview.receiptId, previewContextSha256: previewContext.contextSha256,
      rowOrdinals: [1], commandKey: randomUUID(),
    }, randomUUID());
    const outcome = await db.ingestionRowOutcome.findFirstOrThrow({ where: { receiptId: reviewed.receiptId, ordinal: 1 } });
    expect(outcome.state).toBe("ACCEPTED");
    const workbookStream = await db.ingestionFactStream.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId: workbookSource.id, recordId: outcome.recordId!, factType: "project.status" },
    });
    const workbookFactSource = randomUUID();
    const workbookRule = {
      conflictBehavior: "REQUEST_RECONCILIATION",
      tiers: [{ selectors: [{
        sourceType: "xlsx", instanceId: workbookFactSource, requiredApproval: "APPROVED",
        validity: { basis: "effectiveAt", durationMs: 86_400_000 },
      }] }],
    };
    const [workbookApproval] = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE pdaa_migrate`;
      return tx.$queryRaw<{ id: string }[]>`
        SELECT public.approve_source_observation(
          ${isolatedCustomerId}::uuid,${projectId}::uuid,NULL::uuid,${workbookStream.id}::uuid,
          ${workbookFactSource}::uuid,'source.snapshot_at','{"Complete":"COMPLETE"}'::jsonb,
          ${JSON.stringify(workbookRule)}::jsonb,${workbookReader.subject},0,'MILESTONE',${work.milestoneId}::uuid
        ) AS id`;
    });
    expect(workbookApproval?.id).toEqual(expect.any(String));
    const [workbookAdmitted] = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL SESSION AUTHORIZATION pdaa_source_acceptance`;
      return tx.$queryRaw<{ result: { status: string; receiptId?: string } }[]>`
        SELECT public.admit_source_observation(${isolatedCustomerId}::uuid,${projectId}::uuid,${workbookApproval?.id}::uuid,
          ${reviewed.receiptId}::uuid,1,${randomUUID()},${randomUUID()}::uuid) AS result`;
    });
    expect(workbookAdmitted).toEqual({ result: { status: "ADMITTED", receiptId: expect.any(String) } });
    const workbookCommand = await db.sourceAdmissionCommand.findUniqueOrThrow({ where: { id: workbookAdmitted!.result.receiptId } });
    const visibleWorkbook = await facts.setSourceAccess(pmo, {
      projectId, sourceId: workbookFactSource, expectedRevision: 1, state: "AVAILABLE", readers: factReaders,
    }, { correlationId: randomUUID() });
    const milestones = new DatabaseMilestoneConsistencyRepository(api);
    const humanWork = await db.workItem.findFirstOrThrow({ where: { customerId: isolatedCustomerId, projectId, key: "WI-2" } });
    const humanBinding = await milestones.createStateBinding(workbookReader, {
      projectId, targetKind: "WORK_ITEM", targetId: humanWork.id, initialState: "COMPLETE",
      effectiveAt: workbookSnapshotAt, validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      idempotencyKey: randomUUID(), originalStatement: "Synthetic human work completion",
    }, { correlationId: randomUUID() });
    await facts.setSourceAccess(pmo, {
      projectId, sourceId: humanBinding.entry.sourceId, expectedRevision: humanBinding.entry.sourceAccessRevision,
      state: "AVAILABLE", readers: factReaders,
    }, { correlationId: randomUUID() });
    await authority.appendPolicy(workbookReader, {
      projectId, factType: humanBinding.factType, effectiveAt: workbookSnapshotAt,
      expectedRevision: 0, idempotencyKey: randomUUID(),
      definition: {
        conflictBehavior: "REQUEST_RECONCILIATION",
        tiers: [{ selectors: [{ sourceType: "human_statement", instanceId: null, requiredApproval: "NOT_REQUIRED", validity: null }] }],
      },
    }, { correlationId: randomUUID() });
    const milestoneRequest = {
      projectId, milestoneId: work.milestoneId, ruleRevision: "milestone-required-state/v1" as const,
      enabled: true, idempotencyKey: randomUUID(),
    };
    const captureMilestone = () => milestones.captureMilestoneConsistency(workbookReader, milestoneRequest, { correlationId: randomUUID() });
    const mixedMilestone = await captureMilestone();
    expect(mixedMilestone).toMatchObject({ visibility: "available", result: { status: "CONFLICTING" } });
    if (mixedMilestone.visibility !== "available" || mixedMilestone.result.status !== "CONFLICTING")
      throw new Error("Expected a captured source-backed milestone contradiction");
    const evaluations = mixedMilestone.result.evaluations;
    expect(evaluations).toHaveLength(3);
    for (const expected of [
      { targetId: work.milestoneId, versionId: workbookCommand.versionId, recordType: "xlsx.row", value: "COMPLETE", provenance: "SYSTEM_VERIFIED" },
      { targetId: work.workItemId, versionId: admittedReceipt.versionId, recordType: "jira.issue", value: "OPEN", provenance: "SYSTEM_VERIFIED" },
      { targetId: humanWork.id, versionId: humanBinding.entry.id, recordType: "human_statement", value: "COMPLETE", provenance: "HUMAN_CONFIRMED" },
    ]) {
      expect(evaluations.find(({ targetId }) => targetId === expected.targetId)).toMatchObject({ assessment: {
        status: "RESOLVED", resolvedValue: { type: "text", value: expected.value },
        versions: [{ id: expected.versionId, provenance: expected.provenance, source: { recordType: expected.recordType } }],
      } });
    }
    expect(mixedMilestone.result.contributors.flatMap(({ supportingVersionIds }) => supportingVersionIds).sort())
      .toEqual([workbookCommand.versionId, admittedReceipt.versionId].sort());
    const children = await db.factAssessment.findMany({ where: { milestoneAssessmentId: mixedMilestone.assessmentId } });
    expect(children).toHaveLength(3);
    for (const child of children) expect(child).toMatchObject({
      evaluatorVersion: child.factId === humanBinding.factId ? 1 : 2,
      subject: workbookReader.subject,
    });
    const readMilestone = (actor: Actor) => milestones.getMilestoneConsistency(actor, { projectId, assessmentId: mixedMilestone.assessmentId });
    expect(await readMilestone(workbookReader)).toEqual(mixedMilestone);
    expect(await readMilestone(pmo)).toMatchObject({ visibility: "restricted", revalidationRequired: true, result: null });
    expect(await readMilestone(otherManager)).toEqual(mixedMilestone);

    const leadership = new DatabaseMilestoneConflictObservationRepository(api);
    const leader: Actor = { ...otherManager, roles: ["leadership"] };
    const observe = () => leadership.readLeadership(leader, projectId, work.milestoneId);
    const savedCount = await db.milestoneConsistencyAssessment.count({ where: { projectId } });
    const answer = await observe();
    expect(answer).toMatchObject({ outcome: "CONFLICTING", ruleRevision: "milestone-required-state/v1" });
    if (answer.outcome !== "CONFLICTING") throw new Error("Expected a current source-backed leadership answer");
    expect(answer.positions).toMatchObject([
      { targetKind: "MILESTONE", targetId: work.milestoneId, state: "COMPLETE", supports: [{
        versionId: workbookCommand.versionId, provenance: "SYSTEM_VERIFIED", sourceKind: "xlsx.row", freshness: "CURRENT",
      }] },
      { targetKind: "WORK_ITEM", targetId: work.workItemId, state: "OPEN", supports: [{
        versionId: admittedReceipt.versionId, provenance: "SYSTEM_VERIFIED", sourceKind: "jira.issue", freshness: "CURRENT",
      }] },
    ]);
    await expect(leadership.readForLeaderManager({ ...otherManager, roles: ["leadership", "project_manager"] }, projectId, work.milestoneId))
      .rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await db.milestoneConsistencyAssessment.count({ where: { projectId } })).toBe(savedCount);
    const presented = JSON.stringify(answer);
    for (const privateValue of ["SAFE-77", reviewed.receiptId, manager.subject, otherManager.subject])
      expect(presented).not.toContain(privateValue);
    await db.accessGrant.delete({ where: { id: leaderGrant.id } });
    await expect(observe()).rejects.toMatchObject({ code: "DENIED" });
    await db.accessGrant.create({ data: leaderGrant });

    const requests = new DatabaseMilestoneReconciliationRepository(api);
    const check = { ...milestoneRequest, idempotencyKey: randomUUID() };
    const checked = await requests.check(workbookReader, check, { correlationId: randomUUID() });
    expect(checked).toMatchObject({
      outcome: "CREATED", replayed: false,
      request: { assignment: { reason: "ASSIGNED", recipientSubject: manager.subject, revision: 1 } },
      assessment: { visibility: "available", result: {
        status: "CONFLICTING", contributorIdentity: mixedMilestone.result.contributorIdentity,
      } },
    });
    if (!checked.request) throw new Error("Expected one durable milestone request");
    const requestId = checked.request.id;
    const requestScope = { projectId, requestId };
    const replayed = await requests.check(workbookReader, check, { correlationId: randomUUID() });
    expect(replayed).toEqual({ ...checked, replayed: true, assessment: { ...checked.assessment, replayed: true } });
    const checkedAgain = await requests.check(workbookReader, { ...check, idempotencyKey: randomUUID() }, { correlationId: randomUUID() });
    expect(checkedAgain).toMatchObject({ outcome: "REUSED", replayed: false, request: { id: requestId } });
    expect(await db.milestoneReconciliationRequest.count({ where: { projectId, milestoneId: work.milestoneId } })).toBe(1);
    expect(await db.milestoneReconciliationCheck.count({ where: { projectId, requestId } })).toBe(2);
    expect(await requests.list(manager, { projectId }, "recipient")).toMatchObject({ requests: [{ id: requestId }] });
    expect(await requests.get(manager, requestScope)).toMatchObject({ request: { id: requestId }, assessment: checked.assessment });
    expect(await requests.get(otherManager, requestScope)).toBeNull();

    const revokedWorkbook = await facts.setSourceAccess(pmo, {
      projectId, sourceId: workbookFactSource, expectedRevision: visibleWorkbook.revision, state: "REVOKED", readers: [],
    }, { correlationId: randomUUID() });
    expect(await captureMilestone()).toMatchObject({
      assessmentId: mixedMilestone.assessmentId, visibility: "restricted", replayed: true, result: null,
    });
    expect(await requests.get(manager, requestScope)).toMatchObject({ assessment: {
      assessmentId: checked.assessment.assessmentId, visibility: "restricted", revalidationRequired: true, result: null,
    } });
    await expect(observe()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await requests.check(workbookReader, check, { correlationId: randomUUID() })).toMatchObject({
      checkId: checked.checkId, replayed: true, request: { id: requestId },
      assessment: { visibility: "restricted", revalidationRequired: true, result: null },
    });
    await facts.setSourceAccess(pmo, {
      projectId, sourceId: workbookFactSource, expectedRevision: revokedWorkbook.revision, state: "AVAILABLE", readers: factReaders,
    }, { correlationId: randomUUID() });
    expect(await captureMilestone()).toEqual({ ...mixedMilestone, replayed: true });
    const managerGrant = await db.accessGrant.findFirstOrThrow({ where: {
      customerId: isolatedCustomerId, subject: manager.subject, role: "project_manager", scopeType: "project", scopeId: projectId,
    } });
    await db.accessGrant.delete({ where: { id: managerGrant.id } });
    expect(await requests.get(manager, requestScope)).toBeNull();
    expect(await requests.list(manager, { projectId }, "recipient")).toBeNull();
    const refresh = (expectedAssignmentRevision: number) => requests.refreshAssignment(workbookReader, {
      ...requestScope, idempotencyKey: randomUUID(), expectedAssignmentRevision,
    }, { correlationId: randomUUID() });
    expect(await refresh(1)).toMatchObject({ assignment: { reason: "PM_SCOPE_UNAVAILABLE", revision: 2 } });
    await db.accessGrant.create({ data: managerGrant });
    expect(await requests.get(manager, requestScope)).toBeNull();
    expect(await refresh(2)).toMatchObject({ assignment: { reason: "ASSIGNED", revision: 3, recipientSubject: manager.subject } });
    expect(await requests.get(manager, requestScope)).toMatchObject({
      request: { id: requestId, assignment: { revision: 3 } }, assessment: checked.assessment,
    });
    const projectGrant = await db.accessGrant.findFirstOrThrow({ where: {
      customerId: isolatedCustomerId, subject: workbookReader.subject, role: "pmo_admin", scopeType: "project", scopeId: projectId,
    } });
    await db.accessGrant.delete({ where: { id: projectGrant.id } });
    expect(await readMilestone(workbookReader)).toBeNull();
    await db.accessGrant.create({ data: projectGrant });
    const sourceState = await db.ingestionSource.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, id: sourceId },
    });
    expect(sourceState.cursorState).toBe("TERMINAL");
    expect(sourceState.cursorRevision).toBeGreaterThan(0n);

    const recordHealthyAt = async (checkedAt: Date) => {
      const restoreTime = new Date();
      vi.setSystemTime(checkedAt);
      try {
        await ingestion.recordHealth(
          pmo,
          sourceId,
          "HEALTHY",
          "NONE",
          "scheduled-health-" + randomUUID(),
        );
      } finally {
        vi.setSystemTime(restoreTime);
      }
    };

    // No webhook is accepted for the changed issue. A later scheduled pass must
    // discover it and persist a second source revision and proposal projection.
    scheduledAt = new Date(scheduledAt.getTime() - 15 * 60_000);
    await recordHealthyAt(new Date(scheduledAt.getTime() - 16 * 60_000));
    currentObservedAt = recoveredObservedAt;
    currentStatus = "In Progress";
    await expect(service.runOne()).resolves.toEqual({ status: "cursor_reset" });
    await expect(reviewBase(manager, projectId)).resolves.toBeNull();
    const recoveredNonce = randomUUID();
    expect(await runtime.acceptTaskNonce({
      nonce: recoveredNonce,
      keyId: keyRing.currentKeyId,
      timestampSeconds: String(Math.floor(Date.now() / 1000)),
      body: Buffer.from("{}"),
      dispatchCustomerId: isolatedCustomerId,
    })).toBe(true);
    await expect(service.runOne(recoveredNonce, randomUUID())).resolves.toEqual({ status: "page_committed" });
    await expect(reviewBase(manager, projectId)).resolves.toMatchObject({
      sourceId, recordId: record.id, revision: recoveredObservedAt, currentStatus: "In Progress",
    });
    expect(searchCalls).toHaveLength(2);
    expect(await db.connectorWebhookReceipt.count({ where: { customerId: isolatedCustomerId, sourceId } })).toBe(0);

    const recoveredRevisions = await db.ingestionSourceRevision.findMany({
      where: { customerId: isolatedCustomerId, sourceId },
    });
    expect(recoveredRevisions.map((item) => item.revision).sort()).toEqual(
      [initialObservedAt, recoveredObservedAt].sort(),
    );
    const targets = await db.$queryRaw<{ revision: string; externalRecordId: string }[]>`
      SELECT v.revision,o."externalRecordId"
      FROM public."IngestionRowOutcome" o
      JOIN public."IngestionSourceRevision" v
        ON (v."customerId",v."sourceId",v."recordId",v.id)
          =(o."customerId",o."sourceId",o."recordId",o."sourceRevisionId")
      WHERE o."customerId"=${isolatedCustomerId}::uuid AND o."sourceId"=${sourceId}::uuid
        AND o."recordId"=${record.id}::uuid
      ORDER BY v."remoteEffectiveAt"`;
    expect(targets).toEqual([
      { revision: initialObservedAt, externalRecordId: "95001" },
      { revision: recoveredObservedAt, externalRecordId: "95001" },
    ]);
    const recoveredProjections = await db.ingestionProposalProjection.findMany({
      where: { customerId: isolatedCustomerId, sourceId },
    });
    expect(recoveredProjections).toHaveLength(2);
    const recoveredContent = await Promise.all(
      recoveredProjections.map((item) =>
        db.ingestionProposalContent.findUniqueOrThrow({ where: { projectionId: item.id } }),
      ),
    );
    const persistedProposals = JSON.stringify(recoveredContent.map((item) => item.proposals));
    expect(persistedProposals).toContain('"value":"To Do"');
    expect(persistedProposals).toContain('"value":"In Progress"');
    expect(
      await db.ingestionOperationReceipt.count({
        where: {
          customerId: isolatedCustomerId,
          sourceId,
          executionMode: "CONNECTOR_SYNC",
          kind: "CONNECTOR_PAGE",
        },
      }),
    ).toBe(2);

    const recoveredSource = await db.ingestionSource.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, id: sourceId },
    });
    expect(recoveredSource.cursorState).toBe("TERMINAL");
    expect(recoveredSource.cursorRevision).toBeGreaterThan(sourceState.cursorRevision);

    // A third scheduled pass fails with a secret-bearing synthetic transport
    // exception. Only finite health state/code/timestamp reach the authorized
    // administrator-facing source summary.
    scheduledAt = new Date(scheduledAt.getTime() - 15 * 60_000);
    await recordHealthyAt(new Date(scheduledAt.getTime() - 16 * 60_000));
    failSearchWithSecret = true;
    await expect(service.runOne()).resolves.toEqual({ status: "cursor_reset" });
    const sourceBeforeUnknownOutcome = await db.ingestionSource.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, id: sourceId },
      select: { cursorRevision: true },
    });
    await expect(service.runOne()).resolves.toEqual({ status: "deferred" });
    expect(observedFailures).toContain("UNKNOWN_OUTCOME");
    // Cursor reset and the failed read each claim this scheduled job. The
    // unknown outcome must leave that same single job READY for bounded retry.
    const unknownRetryJobs = await db.connectorSyncJob.findMany({
      where: {
        customerId: isolatedCustomerId,
        sourceId,
        kind: "SCHEDULED",
        state: "READY",
      },
      select: { id: true, attempts: true, availableAt: true },
    });
    expect(unknownRetryJobs).toHaveLength(1);
    expect(unknownRetryJobs[0]?.attempts).toBe(2);
    const sourceAfterUnknownOutcome = await db.ingestionSource.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, id: sourceId },
      select: { cursorRevision: true },
    });
    expect(sourceAfterUnknownOutcome.cursorRevision).toBe(sourceBeforeUnknownOutcome.cursorRevision);
    const sourceSummaries = await ingestion.listSources(pmo);
    expect(sourceSummaries).toHaveLength(1);
    expect(sourceSummaries[0]).toMatchObject({
      sourceId,
      healthState: "DEGRADED",
      healthCode: "UNKNOWN_OUTCOME",
    });
    expect(sourceSummaries[0]?.healthCheckedAt).not.toBeNull();
    const safeSummary = JSON.stringify(sourceSummaries[0]);
    expect(safeSummary).not.toContain("socket closed");
    expect(safeSummary).not.toContain("synthetic-secret-token");
    expect(safeSummary).not.toContain("synthetic-reconciliation-access");
    expect(safeSummary).not.toContain("synthetic-reconciliation-refresh");
    expect(await db.connectorWebhookReceipt.count({ where: { customerId: isolatedCustomerId, sourceId } })).toBe(0);

    // A revoked refresh token stops the scheduled read and gives an authorized
    // administrator a finite reauthorization action without the provider body.
    const revokedSourceId = randomUUID();
    await ingestion.configure(
      pmo,
      {
        binding: { ...binding, sourceId: revokedSourceId },
        projects: [{ projectId, readers: [manager.subject, pmo.subject] }],
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["jira.status"],
          adapterConfiguration: JSON.stringify({
            projects: [{ projectId, projectKey: "SAFE" }],
            fields: [
              { jiraField: "status", factType: "jira.status", valueType: "text" },
            ],
          }),
        },
      },
      "revoked-token-configure-" + revokedSourceId,
    );
    const revokedRefreshToken = "synthetic-revoked-refresh-token";
    const revokedAccessToken = "synthetic-revoked-access-token";
    await runtime.setOAuthCredential({
      customerId: isolatedCustomerId,
      sourceId: revokedSourceId,
      actorSubject: pmo.subject,
      credential: {
        cloudId: "cloud-1",
        selectedUrl: binding.origin,
        accessToken: revokedAccessToken,
        refreshToken: revokedRefreshToken,
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        scopes: ["read:jira-work", "offline_access"],
      },
    });
    const revokedWebhookSecret = Buffer.alloc(32, 73).toString("hex");
    await runtime.setWebhookSecret({
      customerId: isolatedCustomerId,
      sourceId: revokedSourceId,
      actorSubject: pmo.subject,
      secret: revokedWebhookSecret,
    });
    const revokedBody = Buffer.from(JSON.stringify({
      webhookEvent: "jira:issue_updated",
      timestamp: Date.now(),
    }));
    await runtime.acceptWebhook({
      sourceId: revokedSourceId,
      eventId: "revoked-token-" + randomUUID(),
      signature: "sha256=" + createHmac("sha256", revokedWebhookSecret).update(revokedBody).digest("hex"),
      rawBody: revokedBody,
    });

    let observedRefreshToken = "";
    const revokedFetch: typeof fetch = async (_input, init) => {
      const form = new URLSearchParams(String(init?.body ?? ""));
      observedRefreshToken = form.get("refresh_token") ?? "";
      return new Response(JSON.stringify({
        error: "invalid_grant",
        error_description: "The synthetic refresh token was revoked: " + revokedRefreshToken,
      }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    };
    const revokedService = new JiraRuntimeService(
      {
        CUSTOMER_ID: isolatedCustomerId,
        JIRA_OAUTH_CLIENT_ID: "synthetic-client",
        JIRA_OAUTH_CLIENT_SECRET: "synthetic-client-secret",
      } as never,
      observedRuntime,
      observedIngestion,
      revokedFetch,
    );
    let revokedAction = await revokedService.runOne();
    for (let reset = 0; reset < 4 && revokedAction.status === "cursor_reset"; reset++)
      revokedAction = await revokedService.runOne();
    expect(revokedAction).toEqual({ status: "reauthorization_required" });
    expect(observedRefreshToken).toBe(revokedRefreshToken);
    expect(observedFailures).toContain("INVALID_CREDENTIALS");
    const failedJobAudit = await db.auditEvent.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, event: "ingestion.connector_job.outcome", AND: [
        { detail: { path: ["sourceId"], equals: revokedSourceId } },
        { detail: { path: ["code"], equals: "INVALID_CREDENTIALS" } },
      ] },
    });
    expect(failedJobAudit.detail).toMatchObject({ actorKind: "service", jobId: failedJobAudit.correlationId });
    const revokedAudit = await db.auditEvent.findMany({
      where: { customerId: isolatedCustomerId, correlationId: failedJobAudit.correlationId, event: { in: [
        "ingestion.connector_credential.rotation_started", "ingestion.connector_credential.reauth_required",
      ] } },
      orderBy: { event: "asc" },
    });
    expect(revokedAudit.map((row) => row.event)).toEqual([
      "ingestion.connector_credential.reauth_required", "ingestion.connector_credential.rotation_started",
    ]);
    for (const row of revokedAudit) {
      expect(row.actor).toBe("connector:jira-runtime");
      expect(row.detail).toMatchObject({ sourceId: revokedSourceId, purpose: "jira_oauth" });
      expect(JSON.stringify(row.detail)).not.toContain(revokedRefreshToken);
    }

    const revokedCredential = await db.connectorCredential.findFirstOrThrow({
      where: { customerId: isolatedCustomerId, sourceId: revokedSourceId, purpose: "jira_oauth" },
      select: { state: true, rotationOperationId: true, rotationDeadline: true },
    });
    expect(revokedCredential).toEqual({
      state: "REAUTH_REQUIRED",
      rotationOperationId: null,
      rotationDeadline: null,
    });
    await expect(runtime.accessOrBeginRotation(isolatedCustomerId, revokedSourceId)).resolves.toMatchObject({
      kind: "unavailable",
      reason: "REAUTH_REQUIRED",
    });
    const reauthorizationSummary = await ingestion.listSources(pmo);
    expect(reauthorizationSummary).toHaveLength(2);
    const revokedSummary = reauthorizationSummary.find((item) => item.sourceId === revokedSourceId);
    expect(revokedSummary).toMatchObject({
      sourceId: revokedSourceId,
      healthState: "FAILED",
      healthCode: "INVALID_CREDENTIALS",
    });
    expect(revokedSummary?.healthCheckedAt).not.toBeNull();
    const redactedAdminAction = JSON.stringify({
      action: revokedAction,
      source: revokedSummary,
    });
    expect(redactedAdminAction).not.toContain(revokedRefreshToken);
    expect(redactedAdminAction).not.toContain(revokedAccessToken);
    expect(redactedAdminAction).not.toContain("invalid_grant");
    expect(redactedAdminAction).not.toContain("revoked");

    const retryJob = unknownRetryJobs[0]!;
    const waitForRetry = Math.max(0, retryJob.availableAt.getTime() - Date.now() + 100);
    if (waitForRetry) await new Promise<void>((resolve) => setTimeout(resolve, waitForRetry));
    const scopeNonce = randomUUID();
    expect(await runtime.acceptTaskNonce({
      nonce: scopeNonce, keyId: keyRing.currentKeyId, timestampSeconds: String(Math.floor(Date.now() / 1000)),
      body: Buffer.from("{}"), dispatchCustomerId: isolatedCustomerId,
    })).toBe(true);
    const scopeClaim = await runtime.claimNextJob(isolatedCustomerId, scopeNonce);
    expect(scopeClaim?.jobId).toBe(retryJob.id);

    // Change the live Jira scope while the stored parent and its fact grants remain valid.
    await asApi(async (tx) => {
      const grant = await tx.connectorSyncGrant.findFirstOrThrow({ where: { customerId: isolatedCustomerId, projectId, sourceId } });
      const changedAt = new Date();
      const revision = grant.revision + 1;
      const audit = await tx.auditEvent.create({ data: {
        customerId: isolatedCustomerId, actor: pmo.subject, event: "ingestion.sync_scope.revoked",
        correlationId: randomUUID(), occurredAt: changedAt,
        detail: { sourceId, projectId, configRevision: grant.configRevision, revision, active: false, actorKind: "human" },
      } });
      await tx.connectorSyncGrant.update({ where: { id: grant.id }, data: {
        active: false, revision, changedAt, changedBy: pmo.subject, auditEventId: audit.id,
      } });
    });
    const scopeRequestId = randomUUID();
    const expire = {
      customerId: isolatedCustomerId, jobId: retryJob.id, claimGeneration: scopeClaim!.claimGeneration,
      code: "PERMISSION_DENIED" as const, requestCorrelationId: scopeRequestId,
    };
    expect(await runtime.failRunningJob(expire)).toEqual({ state: "EXPIRED" });
    expect(await runtime.failRunningJob(expire)).toEqual({ state: "EXPIRED" });
    expect(await db.auditEvent.findMany({
      where: { customerId: isolatedCustomerId, correlationId: scopeRequestId },
      select: { event: true, detail: true },
    })).toEqual([{ event: "ingestion.connector_job.outcome", detail: {
      sourceId, actorKind: "worker", jobId: retryJob.id, claimGeneration: scopeClaim!.claimGeneration,
      outcome: "EXPIRED", code: "SERVICE_SCOPE_UNAVAILABLE", jobState: "EXPIRED",
    } }]);
    expect(await readMilestone(workbookReader)).toMatchObject({ visibility: "restricted", revalidationRequired: true, result: null });
    expect(await requests.get(manager, requestScope)).toMatchObject({ assessment: { visibility: "restricted", result: null } });
    await expect(observe()).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await asApi((tx) => tx.$queryRaw`
      SELECT public.valid_milestone_consistency_assessment(${mixedMilestone.assessmentId}::uuid) AS valid,
        public.valid_milestone_reconciliation_request(${requestId}::uuid) AS "requestValid",
        public.valid_milestone_reconciliation_check(${checked.checkId}::uuid) AS "checkValid"
    `, { timeout: 15_000 })).toEqual([{ valid: true, requestValid: true, checkValid: true }]);
  }, 150_000);

});
