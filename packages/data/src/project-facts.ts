import { createHash, randomUUID } from "node:crypto";
import {
  factHistoryRequestSchema,
  factMutationContextSchema,
  humanStatementSchema,
  projectFactValueSchema,
  sourceAccessChangeSchema,
  factCatalogueRequestSchema,
  sourceAccessReadSchema,
  ProjectFactError,
  type Actor,
  type FactHistoryEntry,
  type HumanFactHistoryEntry,
  type FactHistoryRequest,
  type FactMutationContext,
  type HumanStatement,
  type ProjectFactRepository,
  type SourceAccessChange,
  type FactCatalogueRequest,
  type SourceAccessRead,
} from "@pdaa/domain";
import type {
  Prisma,
  PrismaClient as Database,
} from "./generated/prisma/client.js";
import {
  actorInput,
  factInput as input,
  authorizeFactProject,
} from "./fact-authorization.js";
import { readSourceOrigins, sourceOriginReference, type SourceOrigin } from "./source-authority-reads.js";

type Tx = Prisma.TransactionClient;
type HistoryVersion = Prisma.ProjectFactVersionGetPayload<{ include: { evidence: true } }>;
type HistoryAccess = Prisma.FactSourceAccessGetPayload<{ include: { readers: true } }>;

function entryMetadata(row: HistoryVersion, access: HistoryAccess | null | undefined) {
  return {
    id: row.id,
    revision: row.revision,
    sourceId: row.sourceId,
    evidenceId: row.evidenceId,
    sourceAccessRevision: access?.revision ?? 0,
  };
}

export async function factStatementReadTime(tx: Tx, hasDeadline: boolean) {
  if (!hasDeadline) return null;
  const [clock] = await tx.$queryRaw<{ at: Date }[]>`SELECT clock_timestamp() AS "at"`;
  if (!clock) throw new Error("Database clock unavailable");
  return +clock.at;
}

export function humanHistoryEntry(row: HistoryVersion, access: HistoryAccess | null | undefined,
  readAt: number | null): HumanFactHistoryEntry {
  const metadata = entryMetadata(row, access);
  const expiresAt = row.evidence.statementExpiresAt;
  if (row.provenance !== "HUMAN_CONFIRMED" || row.evidence.providedBy === null ||
      row.evidence.originalStatement === null || (expiresAt && (readAt === null || +expiresAt <= readAt)) ||
      access?.state !== "AVAILABLE" || access.readers.length !== 1)
    return { ...metadata, visibility: "restricted", revalidationRequired: true };
  return {
    ...metadata,
    visibility: "available",
    revalidationRequired: false,
    content: {
      value: projectFactValueSchema.parse(row.value),
      originalStatement: row.evidence.originalStatement,
      ...(expiresAt && { statementExpiresAt: expiresAt.toISOString() }),
      providedBy: row.evidence.providedBy,
      provenance: "HUMAN_CONFIRMED",
      effectiveAt: row.effectiveAt.toISOString(),
      observedAt: row.evidence.observedAt.toISOString(),
      confirmedAt: row.evidence.observedAt.toISOString(),
      validUntil: row.validUntil?.toISOString() ?? null,
      source: {
        instanceId: row.sourceId,
        recordType: "human_statement",
        recordId: row.sourceId,
        revision: row.evidenceId,
      },
      evidenceIds: [row.evidenceId],
    },
  };
}

function historyEntry(row: HistoryVersion, access: HistoryAccess | undefined, origin: SourceOrigin | undefined,
  readAt: number | null): FactHistoryEntry {
  if (row.provenance !== "SYSTEM_VERIFIED" || !origin?.authorized || !row.validUntil ||
      access?.state !== "AVAILABLE" || access.readers.length !== 1)
    return humanHistoryEntry(row, access, readAt);
  return {
    ...entryMetadata(row, access),
    visibility: "available",
    revalidationRequired: false,
    content: {
      value: projectFactValueSchema.parse(row.value),
      provenance: "SYSTEM_VERIFIED",
      effectiveAt: row.effectiveAt.toISOString(),
      observedAt: row.evidence.observedAt.toISOString(),
      admittedAt: origin.admittedAt.toISOString(),
      validUntil: row.validUntil.toISOString(),
      source: sourceOriginReference(row.sourceId, origin),
      evidenceIds: [row.evidenceId],
    },
  };
}
// The repository owns SQL/transactions. Requests supply neither authentication,
// provenance, a clock nor a DB client. FR-EVD-001/002/003/004/005/009.
export class DatabaseProjectFactRepository implements ProjectFactRepository {
  constructor(private readonly db: Database) {}

  private async authorized(
    tx: Tx,
    actor: Actor,
    projectId: string,
    action: "read" | "append" | "access",
  ) {
    await authorizeFactProject(tx, actor, projectId, action);
  }
  private async audit(
    tx: Pick<Tx, "auditEvent">,
    actor: Actor,
    projectId: string,
    correlationId: string,
    event: string,
    detail: Prisma.InputJsonObject,
  ) {
    await tx.auditEvent.create({
      data: {
        customerId: actor.customerId,
        actor: actor.subject,
        event,
        correlationId,
        detail: { projectId, ...detail },
      },
    });
  }
  private async mutate<T>(
    actor: Actor,
    projectId: string,
    context: FactMutationContext,
    operation: "append" | "access",
    execute: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          await this.authorized(tx, actor, projectId, operation);
          return execute(tx);
        },
        { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 10000 },
      );
    } catch (error) {
      // Denial audit is separate from the fully rolled-back material write.
      if (error instanceof ProjectFactError) {
        try {
          await this.audit(
            this.db,
            actor,
            projectId,
            context.correlationId,
            "fact." + operation + ".denied",
            { reason: error.code },
          );
        } catch {
          throw new Error("Project fact audit failed");
        }
        throw error;
      }
      // SQL causes may contain statement text and private infrastructure details.
      // eslint-disable-next-line preserve-caught-error
      throw new Error("Project fact persistence failed");
    }
  }
  private async entry(
    tx: Tx,
    actor: Actor,
    projectId: string,
    versionId: string,
  ): Promise<HumanFactHistoryEntry> {
    const row = await tx.projectFactVersion.findFirst({
      where: { id: versionId, customerId: actor.customerId, projectId },
      include: { evidence: true },
    });
    if (!row) throw new Error("Project fact result unavailable");
    const access = await tx.factSourceAccess.findFirst({
      where: {
        sourceId: row.sourceId,
        customerId: actor.customerId,
        projectId,
        factId: row.factId,
      },
      include: { readers: { where: { subject: actor.subject } } },
    });
    return humanHistoryEntry(row, access, await factStatementReadTime(tx, row.evidence.statementExpiresAt !== null));
  }
  async appendHumanStatement(
    actorValue: Actor,
    requestValue: HumanStatement,
    contextValue: FactMutationContext,
  ) {
    const actor = actorInput(actorValue);
    const request = input(() => humanStatementSchema.parse(requestValue));
    const context = input(() => factMutationContextSchema.parse(contextValue));
    return this.mutate(actor, request.projectId, context, "append", this.humanStatementWrite(actor, request, context));
  }

  // Used by response review so the fact and its review receipt commit together.
  async appendHumanStatementInTransaction(tx: Tx, actorValue: Actor, requestValue: HumanStatement, contextValue: FactMutationContext) {
    const actor = actorInput(actorValue);
    const request = input(() => humanStatementSchema.parse(requestValue));
    const context = input(() => factMutationContextSchema.parse(contextValue));
    await this.authorized(tx, actor, request.projectId, "append");
    return this.humanStatementWrite(actor, request, context)(tx);
  }

  private humanStatementWrite(actor: Actor, request: ReturnType<typeof humanStatementSchema.parse>, context: FactMutationContext) {
    const { projectId, factType, expectedRevision, idempotencyKey } = request;
    // Explicit canonical property order and defaults; source assertions remain literal.
    const requestHash = createHash("sha256")
      .update(
        JSON.stringify({
          projectId,
          factType,
          expectedRevision,
          value: { type: request.value.type, value: request.value.value },
          effectiveAt: request.effectiveAt,
          validUntil: request.validUntil,
          originalStatement: request.originalStatement,
        }),
      )
      .digest("hex");
    return async (tx: Tx) => {
      const key = {
        customerId: actor.customerId,
        projectId,
        subject: actor.subject,
        idempotencyKey,
      };
      const receipt = await tx.factAppendReceipt.findUnique({
        where: { customerId_projectId_subject_idempotencyKey: key },
      });
      if (receipt) {
        if (receipt.requestHash !== requestHash)
          throw new ProjectFactError("IDEMPOTENCY_CONFLICT");
        return {
          factId: receipt.factId,
          replayed: true,
          entry: await this.entry(tx, actor, projectId, receipt.versionId),
        };
      }
      const scope = { customerId: actor.customerId, projectId };
      let fact = await tx.projectFact.findUnique({
        where: { customerId_projectId_factType: { ...scope, factType } },
      });
      if ((fact?.revision ?? 0) !== expectedRevision)
        throw new ProjectFactError("REVISION_CONFLICT");
      if (!fact)
        fact = await tx.projectFact.create({
          data: { ...scope, id: randomUUID(), factType },
        });
      const factScope = { ...scope, factId: fact.id };
      let source = await tx.factSource.findUnique({
        where: {
          customerId_projectId_factId_providedBy: {
            ...factScope,
            providedBy: actor.subject,
          },
        },
      });
      if (!source) {
        source = await tx.factSource.create({
          data: { ...factScope, id: randomUUID(), providedBy: actor.subject },
        });
        await tx.factSourceAccess.create({
          data: { ...factScope, sourceId: source.id, state: "AVAILABLE" },
        });
        await tx.factSourceReader.create({
          data: { ...factScope, sourceId: source.id, subject: actor.subject },
        });
      } else {
        const access = await tx.factSourceAccess.findFirst({
          where: { ...factScope, sourceId: source.id },
          include: { readers: { where: { subject: actor.subject } } },
        });
        if (
          !access ||
          access.state !== "AVAILABLE" ||
          access.readers.length !== 1
        )
          throw new ProjectFactError("SOURCE_RESTRICTED");
      }
      const evidenceId = randomUUID();
      const versionId = randomUUID();
      const [clock] = await tx.$queryRaw<{ observedAt: Date }[]>`
        SELECT date_trunc('milliseconds', clock_timestamp()) AS "observedAt"`;
      if (!clock) throw new Error("Database clock unavailable");
      await tx.factEvidence.create({
        data: {
          ...factScope,
          id: evidenceId,
          sourceId: source.id,
          providedBy: actor.subject,
          observedAt: clock.observedAt,
          originalStatement: request.originalStatement,
        },
      });
      const revision = expectedRevision + 1;
      await tx.projectFactVersion.create({
        data: {
          ...factScope,
          id: versionId,
          sourceId: source.id,
          evidenceId,
          revision,
          value: request.value,
          provenance: "HUMAN_CONFIRMED",
          effectiveAt: new Date(request.effectiveAt),
          validUntil:
            request.validUntil === null ? null : new Date(request.validUntil),
        },
      });
      // The append trigger advances the fact revision in the same transaction.
      await tx.factAppendReceipt.create({
        data: {
          ...key,
          id: randomUUID(),
          requestHash,
          factId: fact.id,
          versionId,
        },
      });
      await this.audit(
        tx,
        actor,
        projectId,
        context.correlationId,
        "fact.appended",
        { factId: fact.id, versionId, evidenceId, revision },
      );
      return {
        factId: fact.id,
        replayed: false,
        entry: await this.entry(tx, actor, projectId, versionId),
      };
    };
  }
  async getHistory(actorValue: Actor, requestValue: FactHistoryRequest) {
    const actor = actorInput(actorValue);
    const request = input(() => factHistoryRequestSchema.parse(requestValue));
    try {
      return await this.db.$transaction(
        async (tx) => {
          await this.authorized(tx, actor, request.projectId, "read");
          const fact = await tx.projectFact.findUnique({
            where: {
              customerId_projectId_factType: {
                customerId: actor.customerId,
                projectId: request.projectId,
                factType: request.factType,
              },
            },
          });
          if (!fact) {
            if (
              request.afterRevision !== 0 ||
              (request.throughRevision !== null &&
                request.throughRevision !== 0)
            )
              throw new ProjectFactError("INVALID_REQUEST");
            return {
              factId: null,
              factType: request.factType,
              throughRevision: 0,
              entries: [],
              next: null,
              historical: true as const,
            };
          }
          const throughRevision = request.throughRevision ?? fact.revision;
          if (throughRevision > fact.revision)
            throw new ProjectFactError("INVALID_REQUEST");
          const rows = await tx.projectFactVersion.findMany({
            where: {
              customerId: actor.customerId,
              projectId: request.projectId,
              factId: fact.id,
              revision: { gt: request.afterRevision, lte: throughRevision },
            },
            orderBy: { revision: "asc" },
            take: request.limit,
            include: { evidence: true },
          });
          const sourceVersions = rows.filter((row) => row.provenance === "SYSTEM_VERIFIED").map((row) => row.id);
          const origins = await readSourceOrigins(tx, actor, request.projectId, sourceVersions);
          const access = rows.length ? await tx.factSourceAccess.findMany({
            where: {
              customerId: actor.customerId,
              projectId: request.projectId,
              factId: fact.id,
              sourceId: { in: [...new Set(rows.map((row) => row.sourceId))] },
            },
            include: { readers: { where: { subject: actor.subject } } },
          }) : [];
          const bySource = new Map(access.map((record) => [record.sourceId, record]));
          const readAt = await factStatementReadTime(tx, rows.some(({ evidence }) => evidence.statementExpiresAt !== null));
          const entries = rows.map((row) => historyEntry(row, bySource.get(row.sourceId), origins.get(row.id), readAt));
          const afterRevision = rows.at(-1)?.revision ?? request.afterRevision;
          return {
            factId: fact.id,
            factType: fact.factType,
            throughRevision,
            entries,
            next:
              afterRevision < throughRevision
                ? { afterRevision, throughRevision }
                : null,
            historical: true as const,
          };
        },
        { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 10000 },
      );
    } catch (error) {
      if (error instanceof ProjectFactError && error.code === "DENIED")
        return null;
      if (error instanceof ProjectFactError) throw error;
      // The repository boundary must not expose a raw database cause.
      // eslint-disable-next-line preserve-caught-error
      throw new Error("Project fact history unavailable");
    }
  }
  async setSourceAccess(
    actorValue: Actor,
    requestValue: SourceAccessChange,
    contextValue: FactMutationContext,
  ) {
    const actor = actorInput(actorValue);
    const request = input(() => sourceAccessChangeSchema.parse(requestValue));
    const context = input(() => factMutationContextSchema.parse(contextValue));
    return this.mutate(
      actor,
      request.projectId,
      context,
      "access",
      async (tx) => {
        const access = await tx.factSourceAccess.findFirst({
          where: {
            customerId: actor.customerId,
            projectId: request.projectId,
            sourceId: request.sourceId,
          },
        });
        if (!access) throw new ProjectFactError("DENIED");
        if (access.revision !== request.expectedRevision)
          throw new ProjectFactError("REVISION_CONFLICT");
        const previousReaders = await tx.factSourceReader.findMany({
          where: {
            customerId: actor.customerId,
            projectId: request.projectId,
            sourceId: access.sourceId,
          },
          orderBy: { subject: "asc" },
          select: { subject: true },
        });
        const scope = {
          customerId: actor.customerId,
          projectId: request.projectId,
          factId: access.factId,
          sourceId: access.sourceId,
        };
        await tx.factSourceAccess.update({
          where: { sourceId: access.sourceId },
          data: { state: request.state, revision: access.revision + 1 },
        });
        await tx.factSourceReader.deleteMany({ where: scope });
        if (request.readers.length)
          await tx.factSourceReader.createMany({
            data: [...request.readers]
              .sort()
              .map((subject) => ({ ...scope, subject })),
          });
        const finalAccess = await tx.factSourceAccess.findUniqueOrThrow({
          where: { sourceId: access.sourceId },
          select: { revision: true },
        });
        await this.audit(
          tx,
          actor,
          request.projectId,
          context.correlationId,
          "fact.source_access.changed",
          {
            sourceId: access.sourceId,
            previousRevision: access.revision,
            revision: finalAccess.revision,
            previousState: access.state,
            state: request.state,
            previousReaders: previousReaders.map((reader) => reader.subject),
            readers: [...request.readers].sort(),
          },
        );
        return { sourceId: access.sourceId, revision: finalAccess.revision };
      },
    );
  }
  async listFacts(actorValue: Actor, requestValue: FactCatalogueRequest) {
    const actor = actorInput(actorValue);
    const request = input(() => factCatalogueRequestSchema.parse(requestValue));
    try {
      return await this.db.$transaction(
        async (tx) => {
          const capabilities = await authorizeFactProject(
            tx,
            actor,
            request.projectId,
            "read",
          );
          const rows = await tx.projectFact.findMany({
            where: {
              customerId: actor.customerId,
              projectId: request.projectId,
              ...(request.afterFactType === null
                ? {}
                : { factType: { gt: request.afterFactType } }),
            },
            orderBy: { factType: "asc" },
            take: request.limit + 1,
            select: { id: true, factType: true, revision: true },
          });
          const page = rows.slice(0, request.limit);
          return {
            ...capabilities,
            facts: page.map(({ id, ...row }) => ({ factId: id, ...row })),
            next: rows.length > request.limit ? page.at(-1)!.factType : null,
          };
        },
        { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 10000 },
      );
    } catch (error) {
      if (error instanceof ProjectFactError && error.code === "DENIED")
        return null;
      if (error instanceof ProjectFactError) throw error;
      // eslint-disable-next-line preserve-caught-error
      throw new Error("Project fact catalogue unavailable");
    }
  }
  async getSourceAccess(actorValue: Actor, requestValue: SourceAccessRead) {
    const actor = actorInput(actorValue);
    const request = input(() => sourceAccessReadSchema.parse(requestValue));
    try {
      return await this.db.$transaction(
        async (tx) => {
          await authorizeFactProject(tx, actor, request.projectId, "access");
          const row = await tx.factSourceAccess.findFirst({
            where: {
              customerId: actor.customerId,
              projectId: request.projectId,
              sourceId: request.sourceId,
            },
            select: {
              sourceId: true,
              revision: true,
              state: true,
              readers: {
                orderBy: { subject: "asc" },
                take: 101,
                select: { subject: true },
              },
            },
          });
          if (!row) return null;
          if (row.readers.length > 100)
            throw new Error("Source reader limit exceeded");
          return {
            sourceId: row.sourceId,
            revision: row.revision,
            state: sourceAccessChangeSchema.shape.state.parse(row.state),
            readers: row.readers.map((reader) => reader.subject),
          };
        },
        { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 10000 },
      );
    } catch (error) {
      if (error instanceof ProjectFactError && error.code === "DENIED")
        return null;
      if (error instanceof ProjectFactError) throw error;
      // eslint-disable-next-line preserve-caught-error
      throw new Error("Source access inspection unavailable");
    }
  }
}
