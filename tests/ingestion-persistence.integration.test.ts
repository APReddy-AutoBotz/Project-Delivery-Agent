import { afterAll, describe, expect, it } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import {
  createDatabase,
  DatabaseIngestionRepository,
} from "../packages/data/src/index.js";
import { CredentialVault } from "../packages/platform/dist/index.js";
import type { Prisma } from "../packages/data/src/generated/prisma/client.js";
import type { Actor } from "../packages/domain/src/index.js";
import { assertCsvPrototypeTarget } from "../scripts/acceptance/csv-comparison-prototype.mjs";

const url = process.env.PDAA_DATABASE_URL!;
assertCsvPrototypeTarget(url);
const db = createDatabase(url);
const customerId = process.env.CUSTOMER_ID!;
const repository = new DatabaseIngestionRepository(
  db,
  new CredentialVault(Buffer.alloc(32, 17).toString("base64")),
);
afterAll(() => db.$disconnect());

function actor(role: Actor["roles"][number], label: string): Actor {
  return { customerId, subject: `${label}-${randomUUID()}`, roles: [role] };
}

// Keep this stateful scenario in its original order and lexical scope. Each
// generator phase runs inside a bounded test; no database work runs in setup.
describe.sequential("durable ingestion persistence", () => {
  async function* scenario() {
    const portfolioId = randomUUID();
    const projectId = randomUUID();
    const sourceId = randomUUID();
    const pmo = actor("pmo_admin", "ingestion-pmo");
    const manager = actor("project_manager", "ingestion-pm");
    const nonReader = actor("project_manager", "ingestion-other-pm");
    const systemAdmin = actor("system_admin", "ingestion-admin");

    await db.portfolio.create({
      data: { id: portfolioId, customerId, name: "Ingestion fixture" },
    });
    await db.project.create({
      data: {
        id: projectId,
        customerId,
        portfolioId,
        code: "ING-" + projectId,
        name: "Ingestion fixture",
        description: "Synthetic persistence fixture",
        reportedStatus: "UNKNOWN",
      },
    });
    for (const [who, role] of [
      [pmo, "pmo_admin"],
      [manager, "project_manager"],
      [nonReader, "project_manager"],
      [systemAdmin, "system_admin"],
    ] as const)
      await db.accessGrant.create({
        data: {
          customerId,
          subject: who.subject,
          scopeType: "project",
          scopeId: projectId,
          role,
        },
      });

    await repository.setRetention(
      systemAdmin,
      { retentionHours: 24 },
      "ingestion-test-retention",
    );
    const configuration = {
      binding: {
        customerId,
        sourceId,
        sourceType: "test.tracker",
        origin: "https://tracker.example",
      },
      projects: [{ projectId, readers: [manager.subject] }],
      mapping: { kind: "CONNECTOR" as const, factTypes: ["project.forecast"] },
    };
    const firstConfig = await repository.configure(
      pmo,
      configuration,
      "ingestion-test-config-1",
    );
    expect(firstConfig).toMatchObject({ configRevision: 1, mappingRevision: 1 });

    const initial = await db.$queryRaw<
      { cursorRevision: bigint; syncGeneration: bigint }[]
    >`SELECT "cursorRevision","syncGeneration" FROM public."IngestionSource" WHERE id=${sourceId}::uuid`;
    const reset = await repository.resetSync(
      manager,
      {
        sourceId,
        configRevision: 1,
        expectedCursorRevision: Number(initial[0]!.cursorRevision),
        expectedGeneration: Number(initial[0]!.syncGeneration),
        commandKey: "initial-reset",
      },
      "ingestion-test-reset-1",
    );
    expect(reset.generation).toBe(Number(initial[0]!.syncGeneration) + 1);

    const page = {
      binding: configuration.binding,
      inputCursor: null,
      nextCursor: "opaque-next-cursor",
      terminal: false,
      records: [
        {
          ref: {
            customerId,
            sourceId,
            projectId,
            recordType: "issue",
            recordId: "CASE-17",
          },
          revision: "remote-revision-1",
          sourceContentHash: createHash("sha256")
            .update("source fields before mapping")
            .digest("hex"),
          observedAt: "2026-09-23T00:00:00.000Z",
          effectiveAt: "2026-09-22T00:00:00.000Z",
          deepLink: null,
          observations: [
            {
              factType: "project.forecast",
              value: { type: "date", value: "2026-11-01" },
            },
          ],
        },
      ],
    };
    const pageCommand = {
      sourceId,
      configRevision: 1,
      mappingRevision: 1,
      expectedCursorRevision: reset.cursorRevision,
      expectedGeneration: reset.generation,
      commandKey: "page-1",
      page,
    };
    const persisted = await repository.persistConnectorPage(
      manager,
      pageCommand,
      "ingestion-test-page-1",
    );
    const replay = await repository.persistConnectorPage(
      manager,
      pageCommand,
      "ingestion-test-page-1-replay",
    );
    expect(replay).toMatchObject({ receiptId: persisted.receiptId, replayed: true });

    const cursor = await db.$queryRaw<
      { cursorEnvelope: string; cursorRevision: bigint; syncGeneration: bigint }[]
    >`SELECT "cursorEnvelope","cursorRevision","syncGeneration" FROM public."IngestionSource" WHERE id=${sourceId}::uuid`;
    expect(cursor[0]!.cursorEnvelope).not.toContain("opaque-next-cursor");
    expect(cursor[0]!.cursorEnvelope).toMatch(/^v1\./);
    expect(cursor[0]!.cursorRevision).toBe(BigInt(persisted.cursorRevision));
    const pageScopeGrant = await db.$queryRaw<
      { id: string }[]
    >`SELECT id FROM public."AccessGrant" WHERE "customerId"=${customerId}::uuid AND subject=${manager.subject} AND role='project_manager' AND "scopeType"='project' AND "scopeId"=${projectId}::uuid`;
    await expect(
      db.$transaction(async (tx) => {
        const insertDuplicatePage = async () => {
          const receiptId = randomUUID();
          const auditEventId = randomUUID();
          const createdAt = new Date();
          const cursorRevisionAfter = cursor[0]!.cursorRevision + 1n;
          await tx.auditEvent.create({
            data: {
              id: auditEventId,
              customerId,
              actor: manager.subject,
              event: "ingestion.connector_page.persisted",
              correlationId: "ingestion-duplicate-cursor-page-probe",
              detail: { receiptId, kind: "CONNECTOR_PAGE", outcomeCount: 0 },
              occurredAt: createdAt,
            },
          });
          await tx.$executeRaw`
            INSERT INTO public."IngestionOperationReceipt" (id,"customerId","sourceId",subject,kind,"commandKey","requestHash","configRevision","mappingRevision","generationBefore","generationAfter","cursorRevisionBefore","cursorRevisionAfter","outcomeCount","auditEventId","createdAt")
            VALUES (${receiptId}::uuid,${customerId}::uuid,${sourceId}::uuid,${manager.subject},'CONNECTOR_PAGE',${"duplicate-page-" + receiptId},${"d".repeat(64)},1,1,${cursor[0]!.syncGeneration},${cursor[0]!.syncGeneration},${cursor[0]!.cursorRevision},${cursorRevisionAfter},0,${auditEventId}::uuid,${createdAt})`;
          await tx.$executeRaw`
            INSERT INTO public."IngestionReceiptProjectScope" ("customerId","sourceId","receiptId","projectId","grantId","grantRole","grantScopeType","grantScopeId")
            VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,${projectId}::uuid,${pageScopeGrant[0]!.id}::uuid,'project_manager','project',${projectId}::uuid)`;
          await tx.$executeRaw`
            INSERT INTO public."IngestionCursorTransition" ("customerId","sourceId","receiptId","generationBefore","generationAfter","cursorRevisionBefore","cursorRevisionAfter","stateAfter","cursorEnvelopeHash")
            VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,${cursor[0]!.syncGeneration},${cursor[0]!.syncGeneration},${cursor[0]!.cursorRevision},${cursorRevisionAfter},'READY',${"e".repeat(64)})`;
        };
        await insertDuplicatePage();
        await insertDuplicatePage();
      }),
    ).rejects.toThrow(); // two page receipts cannot claim the same cursor revision

    const receipt = (await repository.readReceipt(manager, {
      sourceId,
      receiptId: persisted.receiptId,
    })) as { outcomes: { contentAvailable: boolean; proposals: unknown[] }[] };
    expect(receipt.outcomes).toHaveLength(1);
    expect(receipt.outcomes[0]).toMatchObject({
      contentAvailable: true,
      proposals: [
        {
          factType: "project.forecast",
          value: { type: "date", value: "2026-11-01" },
        },
      ],
    });
    const receiptCount = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public."IngestionOperationReceipt" WHERE "sourceId"=${sourceId}::uuid`;
    expect(receiptCount[0]!.n).toBe(2); // reset and page; replay added no receipt

    yield;

    const racePage = { ...page, inputCursor: "opaque-next-cursor", nextCursor: "opaque-race-cursor" };
    const raceBase = {
      ...pageCommand,
      expectedCursorRevision: persisted.cursorRevision,
      expectedGeneration: reset.generation,
      page: racePage,
    };
    const racingPages = await Promise.allSettled([
      repository.persistConnectorPage(
        manager,
        { ...raceBase, commandKey: "page-race-a" },
        "ingestion-test-page-race-a",
      ),
      repository.persistConnectorPage(
        manager,
        { ...raceBase, commandKey: "page-race-b" },
        "ingestion-test-page-race-b",
      ),
    ]);
    expect(racingPages.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const winningPage = racingPages.find((result) => result.status === "fulfilled");
    if (winningPage?.status !== "fulfilled") throw new Error("Expected one winning cursor page");
    expect(racingPages.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "CURSOR_CONFLICT" },
    });

    await expect(
      repository.persistConnectorEvent(
        manager,
        {
          sourceId,
          configRevision: 1,
          mappingRevision: 1,
          commandKey: "conflicting-source-revision",
          eventId: "event-conflicting-source-revision",
          record: {
            ...page.records[0]!,
            sourceContentHash: "b".repeat(64),
          },
        },
        "ingestion-test-conflicting-source-revision",
      ),
    ).rejects.toMatchObject({ code: "INTEGRITY_CONFLICT" });
    await expect(
      repository.persistConnectorEvent(
        manager,
        {
          sourceId,
          configRevision: 1,
          mappingRevision: 1,
          commandKey: "conflicting-projection",
          eventId: "event-conflicting-projection",
          record: {
            ...page.records[0]!,
            observations: [
              {
                factType: "project.forecast",
                value: { type: "date", value: "2026-12-01" },
              },
            ],
          },
        },
        "ingestion-test-conflicting-projection",
      ),
    ).rejects.toMatchObject({ code: "INTEGRITY_CONFLICT" });

    for (const dateField of ["observedAt", "effectiveAt"] as const)
      await expect(repository.persistConnectorEvent(manager, {
        sourceId, configRevision: 1, mappingRevision: 1,
        commandKey: "conflicting-clock-" + dateField, eventId: "conflicting-clock-" + dateField,
        record: { ...page.records[0]!, [dateField]: "2026-09-24T00:00:00.000Z" },
      }, "ingestion-test-conflicting-clock")).rejects.toMatchObject({ code: "INTEGRITY_CONFLICT" });

    await expect(
      repository.persistConnectorEvent(
        nonReader,
        {
          sourceId,
          configRevision: 1,
          mappingRevision: 1,
          commandKey: "non-reader-event",
          eventId: "event-1",
          record: page.records[0],
        },
        "ingestion-test-denied-write",
      ),
    ).rejects.toMatchObject({ code: "DENIED" });
    await expect(
      repository.persistConnectorEvent(
        nonReader,
        {
          sourceId,
          configRevision: 1,
          mappingRevision: 1,
          commandKey: "non-reader-invalid-event",
          eventId: "event-invalid-1",
          record: null,
        },
        "ingestion-test-denied-before-validation",
      ),
    ).rejects.toMatchObject({ code: "DENIED" });

    yield;

    const changed = await repository.configure(
      pmo,
      {
        ...configuration,
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["project.forecast", "project.status"],
        },
      },
      "ingestion-test-config-2",
    );
    expect(changed).toMatchObject({ configRevision: 2, mappingRevision: 2 });
    const fenced = await db.$queryRaw<
      { cursorState: string; cursorEnvelope: string | null }[]
    >`SELECT "cursorState","cursorEnvelope" FROM public."IngestionSource" WHERE id=${sourceId}::uuid`;
    expect(fenced[0]).toEqual({ cursorState: "RESET_REQUIRED", cursorEnvelope: null });

    const current = await db.$queryRaw<
      { cursorRevision: bigint; syncGeneration: bigint }[]
    >`SELECT "cursorRevision","syncGeneration" FROM public."IngestionSource" WHERE id=${sourceId}::uuid`;
    const resetAfterConfig = await repository.resetSync(
      manager,
      {
        sourceId,
        configRevision: 2,
        expectedCursorRevision: Number(current[0]!.cursorRevision),
        expectedGeneration: Number(current[0]!.syncGeneration),
        commandKey: "config-reset",
      },
      "ingestion-test-reset-2",
    );
    expect(resetAfterConfig.generation).toBe(Number(current[0]!.syncGeneration) + 1);
    const lastSuccessfulSync = await db.$queryRaw<
      { lastSuccessReceiptId: string | null }[]
    >`SELECT "lastSuccessReceiptId" FROM public."IngestionSource" WHERE id=${sourceId}::uuid`;
    expect(lastSuccessfulSync[0]!.lastSuccessReceiptId).toBe(winningPage.value.receiptId);

    const eventRecord = page.records[0]!;
    const event = await repository.persistConnectorEvent(
      manager,
      {
        sourceId,
        configRevision: 2,
        mappingRevision: 2,
        commandKey: "event-command-1",
        eventId: "webhook-event-1",
        record: eventRecord,
      },
      "ingestion-test-event-1",
    );
    const eventReplay = await repository.persistConnectorEvent(
      manager,
      {
        sourceId,
        configRevision: 2,
        mappingRevision: 2,
        commandKey: "event-command-2",
        eventId: "webhook-event-1",
        record: eventRecord,
      },
      "ingestion-test-event-replay",
    );
    expect(eventReplay).toMatchObject({ receiptId: event.receiptId, replayed: true });
    const revisions = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public."IngestionSourceRevision" WHERE "sourceId"=${sourceId}::uuid`;
    const projections = await db.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM public."IngestionProposalProjection" WHERE "sourceId"=${sourceId}::uuid`;
    expect(revisions[0]!.n).toBe(1);
    expect(projections[0]!.n).toBe(2); // mapping revision 2 has its own projection

    const configRev3 = await repository.configure(
      pmo,
      {
        ...configuration,
        projects: [{ projectId, readers: [manager.subject] }],
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["project.forecast", "project.status"],
        },
      },
      "ingestion-test-config-3",
    );
    expect(configRev3).toMatchObject({ configRevision: 3, mappingRevision: 2 });
    await expect(
      repository.persistConnectorEvent(
        manager,
        {
          sourceId,
          configRevision: 2,
          mappingRevision: 2,
          commandKey: "stale-event-replay",
          eventId: "webhook-event-1",
          record: eventRecord,
        },
        "ingestion-test-stale-event-replay",
      ),
    ).rejects.toMatchObject({ code: "STALE_CONFIGURATION" });

    yield;

    const csvMapping = {
      kind:"CSV" as const,sheet:"Exact Sheet",identityColumn:"Issue ID",projectColumn:"Project",
      fields:[{column:"Forecast",factType:"project.forecast",type:"date" as const,required:true}],
    };
    const legacyCsv = await repository.configure(pmo,{...configuration,mapping:csvMapping},"ingestion-test-legacy-csv");
    expect(legacyCsv).toMatchObject({configRevision:4,mappingRevision:3});
    await expect(repository.persistCsvPreview(manager,{...legacyCsv,commandKey:"legacy-csv-unavailable",
      fileName:"legacy.csv",csv:`Issue ID,Project,Forecast\nCASE-CSV,${projectId},2026-12-01`},"ingestion-test-legacy-unavailable"))
      .rejects.toMatchObject({code:"INVALID_PREVIEW"});
    const connectorConfiguration = configuration;
    const csvSourceId = randomUUID();
    {
    // The positive path uses a genuinely empty source, not an unordered
    // populated connector cohort relabeled as a new spreadsheet baseline.
    const sourceId = csvSourceId;
    const configuration = {...connectorConfiguration,binding:{...connectorConfiguration.binding,sourceId}};
    const csvConfig = await repository.configure(
      pmo,
      {
        ...configuration,
        mapping: {
          kind: "CSV",
          sheet: "Exact Sheet",
          identityColumn: "Issue ID",
          projectColumn: "Project",
          fields: [
            {
              column: "Forecast",
              factType: "project.forecast",
              type: "date",
              required: true,
            },
          ],
        },
      },
      "ingestion-test-config-csv",
    );
    expect(csvConfig).toMatchObject({ configRevision: 1, mappingRevision: 1 });
    const csv = `Issue ID,Project,Forecast,Private Note\nCASE-CSV,${projectId},2026-12-01,private-cell-value`;
    const preview = await repository.persistCsvPreview(
      manager,
      {
        sourceId,
        configRevision: csvConfig.configRevision,
        mappingRevision: csvConfig.mappingRevision,
        commandKey: "csv-preview-1",
        fileName: "private-upload-name.csv",
        csv,
      },
      "ingestion-test-csv-preview",
    );
    expect(preview.rowCount).toBe(1);
    const csvReceipt = (await repository.readReceipt(manager, {
      sourceId,
      receiptId: preview.receiptId,
    })) as { outcomes: { identity: string[]; proposals: unknown[] }[] };
    expect(csvReceipt.outcomes).toHaveLength(1);
    expect(csvReceipt.outcomes[0]!.identity[0]).toBe("spreadsheet:Exact Sheet");
    expect(csvReceipt.outcomes[0]!.identity[1]).not.toBe("CASE-CSV");
    expect(JSON.stringify(csvReceipt)).not.toContain("CASE-CSV");
    expect(JSON.stringify(csvReceipt)).not.toContain("private-cell-value");
    expect(JSON.stringify(csvReceipt)).not.toContain("private-upload-name.csv");
    const invalidPreview = await repository.persistCsvPreview(manager, {
      sourceId, configRevision: csvConfig.configRevision, mappingRevision: csvConfig.mappingRevision,
      commandKey: "csv-preview-invalid-date", fileName: "invalid.csv",
      csv: `Issue ID,Project,Forecast\nCASE-INVALID,${projectId},2026-02-30`,
    }, "ingestion-test-csv-invalid-date");
    const invalidReceipt = await repository.readReceipt(manager, { sourceId, receiptId: invalidPreview.receiptId });
    expect(invalidReceipt.outcomes).toHaveLength(1);
    expect(invalidReceipt.outcomes[0]).toMatchObject({ ordinal: 1, state: "INVALID", identity: null, contentAvailable: false, proposals: null });
    const persistedCsv = await db.$queryRaw<
      { recordType: string; recordKey: string; proposals: unknown; proposalHash: string; computedProposalHash: string }[]
    >`
      SELECT e."recordType",e."recordKey",c.proposals,p."proposalHash",
        encode(sha256(convert_to(c.proposals::text,'UTF8')),'hex') AS "computedProposalHash"
      FROM public."IngestionExternalRecord" e
      JOIN public."IngestionProposalContent" c ON c."customerId"=e."customerId" AND c."sourceId"=e."sourceId" AND c."recordId"=e.id
      JOIN public."IngestionProposalProjection" p ON p."customerId"=c."customerId" AND p."sourceId"=c."sourceId" AND p."recordId"=c."recordId" AND p.id=c."projectionId"
      WHERE e."customerId"=${customerId}::uuid AND e."sourceId"=${sourceId}::uuid AND e."recordType"='spreadsheet:Exact Sheet'`;
    expect(persistedCsv).toHaveLength(1);
    expect(persistedCsv[0]!.recordKey).toMatch(/^[a-f0-9]{64}$/);
    expect(persistedCsv[0]!.proposalHash).toBe(persistedCsv[0]!.computedProposalHash);
    expect(JSON.stringify(persistedCsv[0]!.proposals)).not.toContain("private-cell-value");
    expect(JSON.stringify(persistedCsv[0]!.proposals)).not.toContain("CASE-CSV");
    const persistedCsvOutcome = await db.$queryRaw<
      { recordId: string; sourceRevisionId: string; projectionId: string; projectId: string; recordKey: string }[]
    >`
      SELECT "recordId","sourceRevisionId","projectionId","projectId","recordKey"
      FROM public."IngestionRowOutcome"
      WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid AND "receiptId"=${preview.receiptId}::uuid AND state='ACCEPTED'`;
    expect(persistedCsvOutcome).toHaveLength(1);

    const canonicalCountsBefore = await db.$queryRaw<
      { facts: number; versions: number; evidence: number; appendReceipts: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM public."ProjectFact") AS facts,
        (SELECT count(*)::int FROM public."ProjectFactVersion") AS versions,
        (SELECT count(*)::int FROM public."FactEvidence") AS evidence,
        (SELECT count(*)::int FROM public."FactAppendReceipt") AS "appendReceipts"`;
    const reviewed = await repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: preview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-reviewed-1",
      },
      "ingestion-test-csv-reviewed-import",
    );
    expect(reviewed).toMatchObject({
      parentPreviewReceiptId: preview.receiptId,
      replayed: false,
      rowCount: 1,
    });
    const reviewedReceipt = await repository.readReceipt(manager, {
      sourceId,
      receiptId: reviewed.receiptId,
    }) as {
      receipt: { kind: string; parentPreviewReceiptId: string | null };
      outcomes: { ordinal: number; parentOrdinal: number | null; state: string; operation: string; contentAvailable: boolean }[];
    };
    expect(reviewedReceipt.receipt).toMatchObject({
      kind: "CSV_REVIEWED_IMPORT",
      parentPreviewReceiptId: preview.receiptId,
    });
    expect(reviewedReceipt.outcomes).toEqual([{
      ordinal: 1,
      parentOrdinal: 1,
      state: "ACCEPTED",
      operation: "CREATE",
      errorCodes: [],
      projectId,
      identity: ["spreadsheet:Exact Sheet", persistedCsvOutcome[0]!.recordKey],
      contentAvailable: true,
      proposals: [{ factType: "project.forecast", value: { type: "date", value: "2026-12-01" } }],
    }]);
    const reviewedLinks = await db.$queryRaw<
      { receiptId: string; previewReceiptId: string; ordinal: number; previewOrdinal: number }[]
    >`
      SELECT "receiptId","previewReceiptId",ordinal,"previewOrdinal"
      FROM public."IngestionReviewedImportRow"
      WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid AND "receiptId"=${reviewed.receiptId}::uuid`;
    expect(reviewedLinks).toEqual([{
      receiptId: reviewed.receiptId,
      previewReceiptId: preview.receiptId,
      ordinal: 1,
      previewOrdinal: 1,
    }]);
    expect(await db.$queryRaw`
      SELECT public.valid_ingestion_receipt(${reviewed.receiptId}::uuid) AS valid`)
      .toEqual([{ valid: true }]);
    const canonicalCountsAfter = await db.$queryRaw<
      { facts: number; versions: number; evidence: number; appendReceipts: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM public."ProjectFact") AS facts,
        (SELECT count(*)::int FROM public."ProjectFactVersion") AS versions,
        (SELECT count(*)::int FROM public."FactEvidence") AS evidence,
        (SELECT count(*)::int FROM public."FactAppendReceipt") AS "appendReceipts"`;
    expect(canonicalCountsAfter).toEqual(canonicalCountsBefore);

    const replayedReview = await repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: preview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-reviewed-1",
      },
      "ingestion-test-csv-reviewed-replay",
    );
    expect(replayedReview).toMatchObject({ receiptId: reviewed.receiptId, replayed: true, rowCount: 1 });
    await expect(repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: preview.receiptId,
        rowOrdinals: [2],
        commandKey: "csv-reviewed-1",
      },
      "ingestion-test-csv-reviewed-altered-replay",
    )).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: preview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-reviewed-second-command",
      },
      "ingestion-test-csv-reviewed-second-command",
    )).rejects.toMatchObject({ code: "CONFLICT" });

    const managerGrantForReplay = await db.$queryRaw<
      { id: string; role: string; scopeType: string; scopeId: string }[]
    >`SELECT id,role,"scopeType","scopeId" FROM public."AccessGrant"
      WHERE "customerId"=${customerId}::uuid AND subject=${manager.subject}
        AND "scopeType"='project' AND "scopeId"=${projectId}::uuid`;
    await db.accessGrant.deleteMany({
      where: { customerId, subject: manager.subject, scopeType: "project", scopeId: projectId },
    });
    await expect(repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: preview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-reviewed-1",
      },
      "ingestion-test-csv-reviewed-revoked-grant",
    )).rejects.toMatchObject({ code: "DENIED" });
    await expect(repository.readReceipt(manager, { sourceId, receiptId: reviewed.receiptId }))
      .rejects.toMatchObject({ code: "DENIED" });
    await db.accessGrant.create({
      data: {
        id: managerGrantForReplay[0]!.id,
        customerId,
        subject: manager.subject,
        role: "project_manager",
        scopeType: "project",
        scopeId: projectId,
      },
    });

    yield;

    const expiringPreview = await repository.persistCsvPreview(
      manager,
      {
        sourceId,
        configRevision: csvConfig.configRevision,
        mappingRevision: csvConfig.mappingRevision,
        commandKey: "csv-preview-expiring-review",
        fileName: "do-not-retain-this-name.csv",
        csv: `Issue ID,Project,Forecast\nCASE-CSV,${projectId},2027-01-01`,
      },
      "ingestion-test-csv-expiring-review-preview",
    );
    const expiringOutcome = await db.$queryRaw<{ sourceRevisionId: string; receivedAt: Date }[]>`
      SELECT o."sourceRevisionId",r."receivedAt"
      FROM public."IngestionRowOutcome" o
      JOIN public."IngestionSourceRevision" r ON r.id=o."sourceRevisionId" AND r."customerId"=o."customerId"
      WHERE o."customerId"=${customerId}::uuid AND o."sourceId"=${sourceId}::uuid
        AND o."receiptId"=${expiringPreview.receiptId}::uuid AND o.ordinal=1`;
    const setCsvReceivedAt = async (receivedAt: Date) =>
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE public."IngestionSourceRevision" DISABLE TRIGGER ingestion_revision_guard');
        try {
          await tx.$executeRaw`UPDATE public."IngestionSourceRevision" SET "receivedAt"=${receivedAt} WHERE id=${expiringOutcome[0]!.sourceRevisionId}::uuid`;
        } finally {
          await tx.$executeRawUnsafe('ALTER TABLE public."IngestionSourceRevision" ENABLE TRIGGER ingestion_revision_guard');
        }
      });
    await setCsvReceivedAt(new Date(Date.now() - 25 * 60 * 60 * 1000));
    await expect(repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: expiringPreview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-review-expired-content",
      },
      "ingestion-test-csv-review-expired-content",
    )).rejects.toMatchObject({ code: "INVALID_PREVIEW" });
    await setCsvReceivedAt(expiringOutcome[0]!.receivedAt);

    const currentCsvConfigurationForStale = {
      ...configuration,
      projects: [{ projectId, readers: [manager.subject] }],
      mapping: {
        kind: "CSV" as const,
        sheet: "Exact Sheet",
        identityColumn: "Issue ID",
        projectColumn: "Project",
        fields: [{ column: "Forecast", factType: "project.forecast", type: "date" as const, required: true }],
      },
    };
    const changedCsvRevision = await repository.configure(
      pmo,
      currentCsvConfigurationForStale,
      "ingestion-test-csv-stale-preview-config",
    );
    expect(changedCsvRevision).toMatchObject({ configRevision: 2, mappingRevision: 1 });
    await expect(repository.commitCsvReviewedImport(
      manager,
      {
        sourceId,
        previewReceiptId: expiringPreview.receiptId,
        rowOrdinals: [1],
        commandKey: "csv-review-stale-config",
      },
      "ingestion-test-csv-review-stale-config",
    )).rejects.toMatchObject({ code: "INVALID_PREVIEW" });

    yield;

    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`
        INSERT INTO public."IngestionExternalRecord" (id,"customerId","sourceId","projectId","recordType","recordKey")
          VALUES (${randomUUID()}::uuid,${customerId}::uuid,${sourceId}::uuid,${projectId}::uuid,'spreadsheet:Exact Sheet',${"a".repeat(64)})`;
      }),
    ).rejects.toThrow(); // a valid hashed CSV identity still needs a revision/projection/receipt graph at COMMIT
    await expect(
      db.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO public."IngestionExternalRecord" (id,"customerId","sourceId","projectId","recordType","recordKey")
          VALUES (${randomUUID()}::uuid,${customerId}::uuid,${sourceId}::uuid,${projectId}::uuid,'spreadsheet:Exact Sheet','CASE-CSV')`;
      }),
    ).rejects.toThrow(); // CSV record keys are hashed at the database boundary

    const outsideProjectId = randomUUID();
    await db.project.create({
      data: {
        id: outsideProjectId,
        customerId,
        portfolioId,
        code: "ING-OUTSIDE-" + outsideProjectId,
        name: "Outside ingestion scope",
        description: "Synthetic scope guard fixture",
        reportedStatus: "UNKNOWN",
      },
    });
    const managerGrant = await db.$queryRaw<
      { id: string; scopeType: string; scopeId: string }[]
    >`SELECT id,"scopeType","scopeId" FROM public."AccessGrant" WHERE "customerId"=${customerId}::uuid AND subject=${manager.subject} AND "scopeType"='project' AND "scopeId"=${projectId}::uuid`;
    async function directReceipt(
      tx: Prisma.TransactionClient,
      kind: "CSV_PREVIEW",
      outcomeCount: number,
      auditEvent: string,
      auditCount = outcomeCount,
      auditRequestHash = "a".repeat(64),
    ) {
      const receiptId = randomUUID();
      const auditEventId = randomUUID();
      const createdAt = new Date();
      const requestHash = "a".repeat(64);
      await tx.auditEvent.create({
        data: {
          id: auditEventId,
          customerId,
          actor: manager.subject,
          event: auditEvent,
          correlationId: "ingestion-direct-receipt-probe",
          detail: {
            receiptId,
            kind,
            sourceId,
            configRevision: changedCsvRevision.configRevision,
            mappingRevision: changedCsvRevision.mappingRevision,
            scopeProjectIds: [projectId],
            requestHash: auditRequestHash,
            outcomeCount: auditCount,
          },
          occurredAt: createdAt,
        },
      });
      await tx.$executeRaw`
        INSERT INTO public."IngestionOperationReceipt" (id,"customerId","sourceId",subject,kind,"commandKey","requestHash","configRevision","mappingRevision","outcomeCount","auditEventId","createdAt")
        VALUES (${receiptId}::uuid,${customerId}::uuid,${sourceId}::uuid,${manager.subject},${kind},${"direct-" + receiptId},${requestHash},${changedCsvRevision.configRevision},${changedCsvRevision.mappingRevision},${outcomeCount},${auditEventId}::uuid,${createdAt})`;
      await tx.$executeRaw`
        INSERT INTO public."IngestionReceiptProjectScope" ("customerId","sourceId","receiptId","projectId","grantId","grantRole","grantScopeType","grantScopeId")
        VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,${projectId}::uuid,${managerGrant[0]!.id}::uuid,${"project_manager"},${managerGrant[0]!.scopeType},${managerGrant[0]!.scopeId}::uuid)`;
      return receiptId;
    }
    const cursorState = await db.$queryRaw<
      { syncGeneration: bigint; cursorRevision: bigint; configRevision: number; mappingRevision: number; lastSuccessReceiptId: string | null }[]
    >`
      SELECT s."syncGeneration",s."cursorRevision",s."currentConfigRevision" AS "configRevision",s."mappingRevision",s."lastSuccessReceiptId"
      FROM public."IngestionSource" s WHERE s."customerId"=${customerId}::uuid AND s.id=${sourceId}::uuid`;
    const cursorBefore = cursorState[0]!;
    await expect(
      db.$transaction(async (tx) => {
        const receiptId = randomUUID();
        const auditEventId = randomUUID();
        const createdAt = new Date();
        const generationAfter = cursorBefore.syncGeneration + 1n;
        const cursorRevisionAfter = cursorBefore.cursorRevision + 1n;
        await tx.auditEvent.create({
          data: {
            id: auditEventId,
            customerId,
            actor: manager.subject,
            event: "ingestion.sync_reset",
            correlationId: "ingestion-missing-cursor-cas-probe",
            detail: { receiptId, kind: "SYNC_RESET", outcomeCount: 0 },
            occurredAt: createdAt,
          },
        });
        await tx.$executeRaw`
          INSERT INTO public."IngestionOperationReceipt" (id,"customerId","sourceId",subject,kind,"commandKey","requestHash","configRevision","mappingRevision","generationBefore","generationAfter","cursorRevisionBefore","cursorRevisionAfter","outcomeCount","auditEventId","createdAt")
          VALUES (${receiptId}::uuid,${customerId}::uuid,${sourceId}::uuid,${manager.subject},'SYNC_RESET',${"missing-cas-" + receiptId},${"c".repeat(64)},${cursorBefore.configRevision},${cursorBefore.mappingRevision},${cursorBefore.syncGeneration},${generationAfter},${cursorBefore.cursorRevision},${cursorRevisionAfter},0,${auditEventId}::uuid,${createdAt})`;
        await tx.$executeRaw`
          INSERT INTO public."IngestionReceiptProjectScope" ("customerId","sourceId","receiptId","projectId","grantId","grantRole","grantScopeType","grantScopeId")
          VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,${projectId}::uuid,${managerGrant[0]!.id}::uuid,'project_manager',${managerGrant[0]!.scopeType},${managerGrant[0]!.scopeId}::uuid)`;
        await tx.$executeRaw`
          INSERT INTO public."IngestionCursorTransition" ("customerId","sourceId","receiptId","generationBefore","generationAfter","cursorRevisionBefore","cursorRevisionAfter","stateAfter","cursorEnvelopeHash")
          VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,${cursorBefore.syncGeneration},${generationAfter},${cursorBefore.cursorRevision},${cursorRevisionAfter},'READY',NULL)`;
      }),
    ).rejects.toThrow(); // cursor receipts cannot commit unless the source CAS reaches their after-state
    const cursorStateAfterProbe = await db.$queryRaw<
      { syncGeneration: bigint; cursorRevision: bigint; lastSuccessReceiptId: string | null }[]
    >`
      SELECT "syncGeneration","cursorRevision","lastSuccessReceiptId" FROM public."IngestionSource"
      WHERE "customerId"=${customerId}::uuid AND id=${sourceId}::uuid`;
    expect(cursorStateAfterProbe).toEqual([
      {
        syncGeneration: cursorBefore.syncGeneration,
        cursorRevision: cursorBefore.cursorRevision,
        lastSuccessReceiptId: cursorBefore.lastSuccessReceiptId,
      },
    ]);
    await expect(
      db.$transaction(async (tx) => {
        await directReceipt(tx, "CSV_PREVIEW", 1, "ingestion.csv_preview.persisted");
      }),
    ).rejects.toThrow(); // incomplete outcome count is rejected at COMMIT
    await expect(
      db.$transaction(async (tx) => {
        await directReceipt(tx, "CSV_PREVIEW", 0, "ingestion.connector_event.persisted");
      }),
    ).rejects.toThrow(); // a mismatched audit receipt is rejected at COMMIT
    await expect(
      db.$transaction(async (tx) => {
        await directReceipt(
          tx,
          "CSV_PREVIEW",
          0,
          "ingestion.csv_preview.persisted",
          0,
          "b".repeat(64),
        );
      }),
    ).rejects.toThrow(); // the audited digest must equal the immutable receipt digest
    await expect(
      db.$transaction(async (tx) => {
        const receiptId = await directReceipt(
          tx,
          "CSV_PREVIEW",
          1,
          "ingestion.csv_preview.persisted",
        );
        await tx.$executeRaw`
          INSERT INTO public."IngestionRowOutcome" ("customerId","sourceId","receiptId",ordinal,state,operation,"errorCodes","projectId")
        VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,1,'INVALID','NONE',ARRAY['INVALID_INPUT']::text[],${outsideProjectId}::uuid)`;
      }),
    ).rejects.toThrow(); // receipt outcomes cannot name projects outside the authorized snapshot
    await expect(
      db.$transaction(async (tx) => {
        const receiptId = await directReceipt(
          tx,
          "CSV_PREVIEW",
          1,
          "ingestion.csv_preview.persisted",
        );
        const outcome = persistedCsvOutcome[0]!;
        await tx.$executeRaw`
          INSERT INTO public."IngestionRowOutcome" ("customerId","sourceId","receiptId",ordinal,state,operation,"errorCodes","projectId","recordKey","recordId","sourceRevisionId","projectionId")
          VALUES (${customerId}::uuid,${sourceId}::uuid,${receiptId}::uuid,1,'ACCEPTED','UNCHANGED',ARRAY[]::text[],${outcome.projectId}::uuid,${"forged-record-key"},${outcome.recordId}::uuid,${outcome.sourceRevisionId}::uuid,${outcome.projectionId}::uuid)`;
      }),
    ).rejects.toThrow(); // accepted receipt identities must match their referenced external record

    yield;

    const currentCsvConfiguration = {
      ...configuration,
      mapping: {
        kind: "CSV" as const,
        sheet: "Exact Sheet",
        identityColumn: "Issue ID",
        projectColumn: "Project",
        fields: [
          {
            column: "Forecast",
            factType: "project.forecast",
            type: "date" as const,
            required: true,
          },
        ],
      },
    };
    const readerRevoked = await repository.configure(
      pmo,
      {
        ...currentCsvConfiguration,
        projects: [{ projectId, readers: [nonReader.subject] }],
      },
      "ingestion-test-reader-revoked",
    );
    expect(readerRevoked).toMatchObject({ configRevision: 3, mappingRevision: 1 });
    await expect(
      repository.readReceipt(manager, { sourceId, receiptId: preview.receiptId }),
    ).rejects.toMatchObject({ code: "DENIED" });
    const readerRestored = await repository.configure(
      pmo,
      currentCsvConfiguration,
      "ingestion-test-reader-restored",
    );
    expect(readerRestored).toMatchObject({ configRevision: 4, mappingRevision: 1 });
    }

    const remap = await repository.configure(
      pmo,
      {
        ...configuration,
        projects: [{ projectId, readers: [manager.subject] }],
        mapping: {
          kind: "CONNECTOR",
          factTypes: ["project.forecast", "project.status"],
        },
      },
      "ingestion-test-expired-remap-config",
    );
    expect(remap).toMatchObject({ configRevision: 5, mappingRevision: 4 });
    const sourceRecord = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM public."IngestionExternalRecord"
      WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid
        AND "recordType"=${eventRecord.ref.recordType} AND "recordKey"=${eventRecord.ref.recordId}`;
    expect(sourceRecord).toHaveLength(1);
    const sourceRevision = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM public."IngestionSourceRevision"
      WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid
        AND "recordId"=${sourceRecord[0]!.id}::uuid AND revision=${eventRecord.revision}`;
    expect(sourceRevision).toHaveLength(1);
    const setSyntheticReceivedAt = async (receivedAt: Date) =>
      db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('ALTER TABLE public."IngestionSourceRevision" DISABLE TRIGGER ingestion_revision_guard');
        try {
          await tx.$executeRaw`UPDATE public."IngestionSourceRevision" SET "receivedAt"=${receivedAt} WHERE id=${sourceRevision[0]!.id}::uuid`;
        } finally {
          await tx.$executeRawUnsafe('ALTER TABLE public."IngestionSourceRevision" ENABLE TRIGGER ingestion_revision_guard');
        }
      });
    await setSyntheticReceivedAt(new Date(Date.now() - 25 * 60 * 60 * 1000));
    const beforeExpiredRemap = await db.$queryRaw<{ projections: number; content: number }[]>`
      SELECT count(DISTINCT p.id)::int AS projections,count(DISTINCT c."projectionId")::int AS content
      FROM public."IngestionSourceRevision" r
      LEFT JOIN public."IngestionProposalProjection" p ON p."sourceRevisionId"=r.id
      LEFT JOIN public."IngestionProposalContent" c ON c."projectionId"=p.id
      WHERE r.id=${sourceRevision[0]!.id}::uuid`;
    await expect(
      repository.persistConnectorEvent(
        manager,
        {
          sourceId,
          configRevision: remap.configRevision,
          mappingRevision: remap.mappingRevision,
          commandKey: "expired-revision-remap",
          eventId: "expired-revision-remap-event",
          record: eventRecord,
        },
        "ingestion-test-expired-revision-remap",
      ),
    ).rejects.toThrow();
    const expiredRemapState = await db.$queryRaw<{ projections: number; content: number }[]>`
      SELECT count(DISTINCT p.id)::int AS projections,count(DISTINCT c."projectionId")::int AS content
      FROM public."IngestionSourceRevision" r
      LEFT JOIN public."IngestionProposalProjection" p ON p."sourceRevisionId"=r.id
      LEFT JOIN public."IngestionProposalContent" c ON c."projectionId"=p.id
      WHERE r.id=${sourceRevision[0]!.id}::uuid`;
    expect(expiredRemapState).toEqual(beforeExpiredRemap);

    yield;

    await setSyntheticReceivedAt(new Date(Date.now() - 24 * 60 * 60 * 1000 + 5000));
    const availableBeforeExpiry = (await repository.readReceipt(manager, {
      sourceId,
      receiptId: persisted.receiptId,
    })) as { outcomes: { contentAvailable: boolean }[] };
    expect(availableBeforeExpiry.outcomes[0]?.contentAvailable).toBe(true);
    let lockDelayedRead: Promise<unknown> | undefined;
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM public."IngestionSource" WHERE "customerId"=${customerId}::uuid AND id=${sourceId}::uuid FOR UPDATE`;
      lockDelayedRead = repository.readReceipt(manager, { sourceId, receiptId: persisted.receiptId });
      await new Promise((resolve) => setTimeout(resolve, 6000));
    }, { timeout: 15_000 });
    const afterExpiryRead = (await lockDelayedRead) as { outcomes: { contentAvailable: boolean; proposals: unknown }[] };
    expect(afterExpiryRead.outcomes[0]).toMatchObject({ contentAvailable: false, proposals: null });

    await repository.setRetention(systemAdmin, { retentionHours: 23 }, "ingestion-test-retention-shorter");
    await repository.setRetention(systemAdmin, { retentionHours: 48 }, "ingestion-test-retention-longer");
    const afterPolicyChange = await repository.readReceipt(manager, { sourceId, receiptId: persisted.receiptId });
    expect(afterPolicyChange.outcomes[0]).toMatchObject({ contentAvailable: false, proposals: null });

    const newerRevision = "remote-revision-new-retention";
    const newEvent = await repository.persistConnectorEvent(manager, {
      sourceId,
      configRevision: remap.configRevision,
      mappingRevision: remap.mappingRevision,
      commandKey: "new-revision-longer-retention",
      eventId: "new-revision-longer-retention-event",
      record: { ...eventRecord, revision: newerRevision },
    }, "ingestion-test-new-revision-retention");
    const afterNewEvent = await repository.readReceipt(manager, { sourceId, receiptId: newEvent.receiptId });
    expect(afterNewEvent.outcomes[0]).toMatchObject({ contentAvailable: true });
    const windows = await db.$queryRaw<{ revision: string; hours: number }[]>`
      SELECT revision,"proposalRetentionHours" AS hours FROM public."IngestionSourceRevision"
      WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid
        AND (id=${sourceRevision[0]!.id}::uuid OR revision=${newerRevision})`;
    expect(new Map(windows.map(({ revision, hours }) => [revision, hours]))).toEqual(new Map([
      [eventRecord.revision, 23], [newerRevision, 48],
    ]));

    const jobId = Date.now().toString();
    const routine = "public.purge_expired_ingestion_proposal_content(uuid,text)";
    const [privileges] = await db.$queryRaw<{ worker: boolean; api: boolean; backup: boolean; direct: boolean }[]>`
      SELECT has_function_privilege('pdaa_worker',${routine},'EXECUTE') AS worker,
        has_function_privilege('pdaa_api',${routine},'EXECUTE') AS api,
        has_function_privilege('pdaa_backup',${routine},'EXECUTE') AS backup,
        has_column_privilege('pdaa_worker','public."IngestionProposalContent"','proposals','UPDATE') AS direct`;
    expect(privileges).toEqual({ worker: true, api: false, backup: false, direct: false });
    const purgeScheduled = (scope: string) => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL SESSION AUTHORIZATION "pdaa_worker"');
      const [batch] = await tx.$queryRaw<{ count: number }[]>`
        SELECT public.purge_expired_ingestion_proposal_content(${scope}::uuid,${jobId}::text) AS count`;
      return batch!.count;
    });
    const contentForRevision = () => db.$queryRaw<{ redacted: boolean; auditId: string | null }[]>`
      SELECT c.proposals IS NULL AS redacted,c."redactionAuditEventId" AS "auditId"
      FROM public."IngestionProposalContent" c
      JOIN public."IngestionProposalProjection" p ON p.id=c."projectionId" AND p."customerId"=c."customerId"
      WHERE p."sourceRevisionId"=${sourceRevision[0]!.id}::uuid ORDER BY c."projectionId"`;
    const beforePurge = await contentForRevision();
    expect(beforePurge.length).toBeGreaterThan(0);
    expect(beforePurge.every(({ redacted, auditId }) => !redacted && auditId === null)).toBe(true);
    expect(await purgeScheduled(randomUUID())).toBe(0);
    expect(await contentForRevision()).toEqual(beforePurge);
    const redactedCount = await purgeScheduled(customerId);
    expect(redactedCount).toBeGreaterThanOrEqual(beforePurge.length);
    expect(await purgeScheduled(customerId)).toBe(0);
    const audit = await db.auditEvent.findMany({ where: { customerId, correlationId: "ingestion-retention:" + jobId } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actor: "system:ingestion-content-retention", event: "ingestion.content.purged",
      detail: { actorKind: "worker", jobId, redactedCount },
    });
    expect(await contentForRevision()).toEqual(beforePurge.map(() => ({ redacted: true, auditId: audit[0]!.id })));
    const [retained] = await db.$queryRaw<{ exists: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM public."IngestionProposalContent"
        WHERE "customerId"=${customerId}::uuid AND "sourceId"=${csvSourceId}::uuid AND proposals IS NOT NULL) AS exists`;
    expect(retained!.exists).toBe(true);

    await db.accessGrant.deleteMany({
      where: { customerId, subject: manager.subject, scopeType: "project", scopeId: projectId },
    });
    await expect(
      repository.readReceipt(manager, { sourceId, receiptId: persisted.receiptId }),
    ).rejects.toMatchObject({ code: "DENIED" });
  }

  const phases = [
    "captures bounded pages and encrypted cursors with replay safety",
    "fences racing pages and rejects conflicting or unauthorized events",
    "fences cursor revisions and deduplicates event observations",
    "saves reviewed CSV proposals without canonical publication",
    "rejects expired and stale CSV review commitments",
    "enforces direct COMMIT completeness, identity and project scope",
    "redacts revoked readers and rejects expired revision remapping",
    "rechecks expiry after the real six-second lock, audits scheduled redaction and denies revoked grants",
  ];
  const steps = scenario();
  let completed = 0;
  let healthy = true;
  let failed = false;
  for (const [index, name] of phases.entries()) {
    it(name, async ({ signal, onTestFailed }) => {
      onTestFailed(() => { failed = true; });
      expect(failed, "The scenario cannot resume after a failed phase").toBe(false);
      expect(healthy, "An earlier phase failed or is incomplete").toBe(true);
      expect(completed, "Every earlier phase must complete in order").toBe(index);
      healthy = false;
      const result = await steps.next();
      expect(result.done).toBe(index === phases.length - 1);
      // Vitest aborts this signal on timeout. Late work cannot unlock later phases.
      expect(signal.aborted || failed).toBe(false);
      completed = index + 1;
      healthy = true;
    });
  }
});

it.each(["CONNECTOR", "CSV"] as const)(
  "requires authority over the previous and replacement %s source scopes",
  async (kind) => {
    const portfolioId = randomUUID(), projectA = randomUUID(), projectB = randomUUID();
    const sourceId = randomUUID();
    const adminA = actor("pmo_admin", "scope-a"), adminB = actor("pmo_admin", "scope-b");
    await db.portfolio.create({ data: { id: portfolioId, customerId, name: "Source scope fixture" } });
    await db.project.createMany({ data: [projectA, projectB].map((id) => ({
      id, customerId, portfolioId, code: "SCOPE-" + id, name: "Source scope fixture",
      description: "Synthetic reconfiguration authorization", reportedStatus: "UNKNOWN",
    })) });
    await db.accessGrant.createMany({ data: [
      { customerId, subject: adminA.subject, scopeType: "project", scopeId: projectA, role: "pmo_admin" },
      { customerId, subject: adminB.subject, scopeType: "project", scopeId: projectB, role: "pmo_admin" },
    ] });
    const configuration = {
      binding: { customerId, sourceId, sourceType: "test.tracker", origin: "https://tracker.example" },
      projects: [{ projectId: projectA, readers: [adminA.subject] }],
      mapping: kind === "CSV"
        ? { kind: "CSV" as const, sheet: "Milestones", identityColumn: "Key", projectColumn: "Project",
            fields: [{ column: "Forecast", factType: "project.forecast", type: "date" as const, required: false }] }
        : { kind: "CONNECTOR" as const, factTypes: ["project.forecast"] },
    };
    await repository.configure(adminA, configuration, "scope-create");
    const snapshot = async () => ({
      source: await db.ingestionSource.findUniqueOrThrow({ where: { id: sourceId } }),
      configurations: await db.ingestionConfigurationRevision.findMany({ where: { sourceId }, orderBy: { revision: "asc" } }),
      projects: await db.ingestionConfigurationProject.findMany({ where: { sourceId }, orderBy: [{ configRevision: "asc" }, { projectId: "asc" }] }),
      readers: await db.ingestionConfigurationReader.findMany({ where: { sourceId }, orderBy: [{ configRevision: "asc" }, { projectId: "asc" }, { subject: "asc" }] }),
      jobs: await db.connectorSyncJob.findMany({ where: { sourceId }, orderBy: { id: "asc" } }),
      grants: await db.connectorSyncGrant.findMany({ where: { sourceId }, orderBy: { id: "asc" } }),
    });
    const before = await snapshot();
    const replacement = { ...configuration, projects: [{ projectId: projectB, readers: [adminB.subject] }] };
    await expect(repository.configure(adminB, replacement, "scope-takeover")).rejects.toMatchObject({ code: "DENIED" });
    await expect(repository.configure(adminB, { ...replacement, binding: { ...replacement.binding, origin: "https://other.example" } }, "scope-oracle"))
      .rejects.toMatchObject({ code: "DENIED" });
    await expect(repository.configure(adminA, { ...configuration, projects: [...configuration.projects, ...replacement.projects] }, "scope-expansion"))
      .rejects.toMatchObject({ code: "DENIED" });
    expect(await snapshot()).toEqual(before);
    await db.accessGrant.create({ data: {
      customerId, subject: adminA.subject, scopeType: "project", scopeId: projectB, role: "pmo_admin",
    } });
    const downgraded: Actor = { ...adminA, roles: ["project_manager"] };
    const tokenCorrelation = randomUUID(), databaseRoleCorrelation = randomUUID();
    await expect(repository.configure(downgraded, replacement, tokenCorrelation))
      .rejects.toMatchObject({ code: "DENIED" });
    expect(await snapshot()).toEqual(before);
    const tokenDenials = await db.auditEvent.findMany({ where: { customerId, correlationId: tokenCorrelation } });
    expect(tokenDenials).toHaveLength(1);
    expect(tokenDenials[0]).toMatchObject({ actor: adminA.subject, event: "ingestion.operation.denied" });
    expect(tokenDenials[0]!.detail).toEqual({ operation: "configure", reason: "DENIED" });
    await db.accessGrant.updateMany({ where: { customerId, subject: adminA.subject, scopeType: "project", scopeId: projectB },
      data: { role: "project_manager" } });
    await expect(repository.configure(adminA, replacement, databaseRoleCorrelation))
      .rejects.toMatchObject({ code: "DENIED" });
    expect(await snapshot()).toEqual(before);
    const databaseRoleDenials = await db.auditEvent.findMany({ where: { customerId, correlationId: databaseRoleCorrelation } });
    expect(databaseRoleDenials).toHaveLength(1);
    expect(databaseRoleDenials[0]).toMatchObject({ actor: adminA.subject, event: "ingestion.operation.denied" });
    expect(databaseRoleDenials[0]!.detail).toEqual({ operation: "configure", reason: "DENIED" });
    await db.accessGrant.updateMany({ where: { customerId, subject: adminA.subject, scopeType: "project", scopeId: projectB },
      data: { role: "pmo_admin" } });
    await expect(repository.configure(adminA, replacement, "scope-authorized-replacement"))
      .resolves.toMatchObject({ sourceId, configRevision: 2 });
  }, 120_000,
);

it("authorizes a replacement across two disjoint 100-project scopes", async () => {
  const portfolioId = randomUUID(), replacementPortfolioId = randomUUID(), sourceId = randomUUID(), admin = actor("pmo_admin", "scope-large");
  const ids = Array.from({ length: 200 }, () => randomUUID());
  await db.portfolio.createMany({ data: [portfolioId, replacementPortfolioId].map((id) => ({ id, customerId, name: "Large source scope" })) });
  await db.project.createMany({ data: ids.map((id, index) => ({ id, customerId, portfolioId: index < 100 ? portfolioId : replacementPortfolioId, code: "LARGE-" + id,
    name: "Large source scope", description: "Synthetic reconfiguration scope", reportedStatus: "UNKNOWN" })) });
  await db.accessGrant.create({ data: { customerId, subject: admin.subject, scopeType: "portfolio", scopeId: portfolioId, role: "pmo_admin" } });
  const configuration = { binding: { customerId, sourceId, sourceType: "test.tracker", origin: "https://tracker.example" },
    projects: ids.slice(0, 100).map((projectId) => ({ projectId, readers: [] })),
    mapping: { kind: "CONNECTOR" as const, factTypes: ["project.forecast"] } };
  await repository.configure(admin, configuration, "large-scope-create");
  const replacement = { ...configuration, projects: ids.slice(100).map((projectId) => ({ projectId, readers: [] })) };
  await db.accessGrant.createMany({ data: ids.slice(100, 199).map((scopeId) => ({
    customerId, subject: admin.subject, scopeType: "project", scopeId, role: "pmo_admin",
  })) });
  await expect(repository.configure(admin, replacement, "large-scope-denied"))
    .rejects.toMatchObject({ code: "DENIED" });
  expect(await db.ingestionConfigurationRevision.count({ where: { sourceId } })).toBe(1);
  await db.accessGrant.create({ data: { customerId, subject: admin.subject, scopeType: "project", scopeId: ids[199]!, role: "pmo_admin" } });
  await expect(repository.configure(admin, replacement, "large-scope-replace"))
    .resolves.toMatchObject({ sourceId, configRevision: 2 });
  expect(await db.ingestionConfigurationProject.count({ where: { sourceId, configRevision: 2 } })).toBe(100);
}, 120_000);

it("retains authorization over inactive Jira sync-grant history during reconfiguration", async () => {
  const portfolioId = randomUUID(), projectA = randomUUID(), projectB = randomUUID(), sourceId = randomUUID();
  const admin = actor("pmo_admin", "historical-scope");
  await db.portfolio.create({ data: { id: portfolioId, customerId, name: "Historical Jira scope" } });
  await db.project.createMany({ data: [projectA, projectB].map((id) => ({ id, customerId, portfolioId, code: "HISTORY-" + id,
    name: "Historical Jira scope", description: "Synthetic retained grant history", reportedStatus: "UNKNOWN" })) });
  await db.accessGrant.createMany({ data: [projectA, projectB].map((scopeId) => ({
    customerId, subject: admin.subject, scopeType: "project", scopeId, role: "pmo_admin",
  })) });
  const config = { binding: { customerId, sourceId, sourceType: "jira", origin: "https://synthetic.atlassian.net" },
    projects: [projectA, projectB].map((projectId) => ({ projectId, readers: [admin.subject] })),
    mapping: { kind: "CONNECTOR" as const, factTypes: ["jira.status"] } };
  await repository.configure(admin, config, "history-create");
  const narrowed = { ...config, projects: [config.projects[0]!] };
  await repository.configure(admin, narrowed, "history-narrow");
  const inactive = await db.connectorSyncGrant.findFirstOrThrow({ where: { sourceId, projectId: projectB } });
  expect(inactive.active).toBe(false);
  const sourceBefore = await db.ingestionSource.findUniqueOrThrow({ where: { id: sourceId } });
  await db.accessGrant.deleteMany({ where: { customerId, subject: admin.subject, scopeType: "project", scopeId: projectB, role: "pmo_admin" } });
  await expect(repository.configure(admin, narrowed, "history-denied")).rejects.toMatchObject({ code: "DENIED" });
  expect(await db.ingestionSource.findUniqueOrThrow({ where: { id: sourceId } })).toEqual(sourceBefore);
  expect(await db.connectorSyncGrant.findUniqueOrThrow({ where: { id: inactive.id } })).toEqual(inactive);
  await db.accessGrant.create({ data: { customerId, subject: admin.subject, scopeType: "project", scopeId: projectB, role: "pmo_admin" } });
  await expect(repository.configure(admin, narrowed, "history-authorized")).resolves.toMatchObject({ configRevision: 3 });
  expect(await db.connectorSyncGrant.findUniqueOrThrow({ where: { id: inactive.id } })).toEqual(inactive);
}, 120_000);

it("checks a missing project in a Jira history larger than 200 grants", async () => {
  const portfolioId = randomUUID(), sourceId = randomUUID(), admin = actor("pmo_admin", "large-history");
  const sorted = Array.from({ length: 300 }, () => randomUUID()).sort();
  // Put the largest ID in retained history to catch a silently truncated prefix.
  const ids = [sorted[299]!, ...sorted.slice(0, 299)];
  const missing = ids[0]!;
  await db.portfolio.create({ data: { id: portfolioId, customerId, name: "Large historical Jira scope" } });
  await db.project.createMany({ data: ids.map((id) => ({ id, customerId, portfolioId, code: "HIST-LARGE-" + id,
    name: "Large historical Jira scope", description: "Synthetic retained grants", reportedStatus: "UNKNOWN" })) });
  await db.accessGrant.create({ data: { customerId, subject: admin.subject, scopeType: "portfolio", scopeId: portfolioId, role: "pmo_admin" } });
  const config = { binding: { customerId, sourceId, sourceType: "jira", origin: "https://synthetic.atlassian.net" },
    projects: ids.slice(0, 100).map((projectId) => ({ projectId, readers: [] })),
    mapping: { kind: "CONNECTOR" as const, factTypes: ["jira.status"] } };
  await repository.configure(admin, config, "large-history-first");
  await repository.configure(admin, { ...config, projects: ids.slice(100, 200).map((projectId) => ({ projectId, readers: [] })) }, "large-history-second");
  const current = { ...config, projects: ids.slice(200).map((projectId) => ({ projectId, readers: [] })) };
  await repository.configure(admin, current, "large-history-third");
  expect(await db.connectorSyncGrant.count({ where: { sourceId } })).toBe(300);
  expect(await db.connectorSyncGrant.count({ where: { sourceId, active: false } })).toBe(200);
  await db.accessGrant.deleteMany({ where: { customerId, subject: admin.subject, scopeType: "portfolio", scopeId: portfolioId, role: "pmo_admin" } });
  await db.accessGrant.createMany({ data: ids.filter((id) => id !== missing).map((scopeId) => ({
    customerId, subject: admin.subject, scopeType: "project", scopeId, role: "pmo_admin",
  })) });
  const before = await db.ingestionSource.findUniqueOrThrow({ where: { id: sourceId } });
  await expect(repository.configure(admin, current, "large-history-denied")).rejects.toMatchObject({ code: "DENIED" });
  expect(await db.ingestionSource.findUniqueOrThrow({ where: { id: sourceId } })).toEqual(before);
  await db.accessGrant.create({ data: { customerId, subject: admin.subject, scopeType: "project", scopeId: missing, role: "pmo_admin" } });
  await expect(repository.configure(admin, current, "large-history-authorized")).resolves.toMatchObject({ configRevision: 4 });
  expect(await db.connectorSyncGrant.count({ where: { sourceId } })).toBe(300);
  expect(await db.connectorSyncGrant.count({ where: { sourceId, active: false } })).toBe(200);
}, 240_000);
