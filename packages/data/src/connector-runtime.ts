import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { CredentialKeyRingVault } from "@pdaa/platform";
import type { Prisma, PrismaClient as Database } from "./generated/prisma/client.js";
import { connectorJobAudit } from "./connector-job-audit.js";
import { connectorJobTime } from "./connector-job-clock.js";

type Tx = Prisma.TransactionClient;
const uuidSchema = z.uuid();
const subjectSchema = z.string().min(1).max(256).refine((value) => !/[\0\p{Surrogate}]/u.test(value));
const cloudIdSchema = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/);
const secretSchema = z.string().min(32).max(4096).refine((value) => !/[\0\p{Surrogate}]/u.test(value));
const tokenSchema = z.string().min(1).max(8192).refine((value) => !/[\0\p{Surrogate}]/u.test(value));
const scopesSchema = z.array(z.string().min(1).max(96)).max(32).refine((items) => new Set(items).size === items.length);
const oauthPayloadSchema = z.object({
  cloudId: cloudIdSchema,
  selectedUrl: z.url(),
  accessToken: tokenSchema,
  refreshToken: tokenSchema,
  expiresAt: z.iso.datetime(),
  scopes: scopesSchema,
}).strict()
  .refine((value) => value.scopes.includes("read:jira-work") && value.scopes.includes("offline_access"))
  .refine((value) => {
    try {
      const url = new URL(value.selectedUrl);
      return url.origin === value.selectedUrl && !url.username && !url.password && !url.search && !url.hash;
    } catch {
      return false;
    }
  });
const webhookPayloadSchema = z.object({ secret: secretSchema }).strict();
const webhookEventTypeSchema = z.string().min(1).max(96).regex(/^[A-Za-z0-9_.:-]+$/);
export type JiraOAuthCredential = z.infer<typeof oauthPayloadSchema>;
export type JiraCredentialRotation = {
  customerId: string;
  sourceId: string;
  operationId: string;
  revision: number;
  configRevision: number;
  mappingRevision: number;
  auditCorrelationId?: string;
  credentials: JiraOAuthCredential;
};
export type JiraOAuthAccess =
  | { kind: "access"; credentials: JiraOAuthCredential; configRevision: number; mappingRevision: number }
  | { kind: "rotate"; rotation: JiraCredentialRotation }
  | { kind: "unavailable"; reason: "ROTATION_IN_PROGRESS" | "REAUTH_REQUIRED" | "NOT_CONFIGURED" | "STALE_CONFIGURATION" };
export type ConnectorRuntimeErrorCode =
  | "INVALID_REQUEST"
  | "DENIED"
  | "CONFLICT"
  | "NOT_FOUND"
  | "STALE_CONFIGURATION"
  | "REAUTH_REQUIRED"
  | "ROTATION_IN_PROGRESS"
  | "INVALID_WEBHOOK";
export class ConnectorRuntimeError extends Error {
  constructor(readonly code: ConnectorRuntimeErrorCode) {
    super(code);
    this.name = "ConnectorRuntimeError";
  }
}

const runtimeActor = "connector:jira-runtime";
const context = (customerId: string, sourceId: string, purpose: string) =>
  `connector-credential:${customerId}:${sourceId}:${purpose}`;
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const safeUuid = (value: unknown) => {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) throw new ConnectorRuntimeError("INVALID_REQUEST");
  return parsed.data;
};
const safeSubject = (value: unknown) => {
  const parsed = subjectSchema.safeParse(value);
  if (!parsed.success) throw new ConnectorRuntimeError("INVALID_REQUEST");
  return parsed.data;
};
const addSeconds = (date: Date, seconds: number) => new Date(date.getTime() + seconds * 1000);

type SourceRow = {
  id: string;
  customerId: string;
  sourceType: string;
  origin: string;
  currentConfigRevision: number | null;
  mappingRevision: number;
  cursorRevision: bigint;
  syncGeneration: bigint;
  cursorEnvelope: string | null;
  cursorState: string;
  healthCheckedAt: Date | null;
};
type CredentialRow = {
  id: string;
  customerId: string;
  sourceId: string;
  purpose: string;
  envelope: string;
  keyId: string;
  revision: number;
  state: string;
  rotationOperationId: string | null;
  rotationDeadline: Date | null;
};

export class DatabaseConnectorRuntimeRepository {
  constructor(
    private readonly db: Database,
    private readonly vault: CredentialKeyRingVault,
    private readonly leaseDurationSeconds = 60,
  ) {
    if (!Number.isInteger(leaseDurationSeconds) || leaseDurationSeconds < 1 || leaseDurationSeconds > 60)
      throw new RangeError("Connector sync lease duration must be between 1 and 60 seconds");
  }

  private async audit(
    tx: Tx,
    customerId: string,
    actor: string,
    event: string,
    detail: Record<string, unknown>,
    occurredAt = new Date(),
    correlationId = `connector-${randomUUID()}`,
  ) {
    const id = randomUUID();
    await tx.$executeRaw`
      INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (${id}::uuid,${customerId}::uuid,${actor},${event},${correlationId},${JSON.stringify(detail)}::jsonb,${occurredAt})`;
    return id;
  }

  async acceptTaskNonce(input: {
    nonce: string;
    keyId: string;
    timestampSeconds: string;
    body: Uint8Array;
    dispatchCustomerId?: string;
    scheduledReport?: true;
  }, now = new Date()) {
    const nonce = safeUuid(input.nonce);
    const dispatchCustomerId = input.dispatchCustomerId === undefined
      ? null
      : safeUuid(input.dispatchCustomerId);
    const keyId = z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/).parse(input.keyId);
    if (!/^\d{10}$/.test(input.timestampSeconds)) return false;
    const timestamp = Number(input.timestampSeconds);
    if (!Number.isSafeInteger(timestamp) || Math.abs(Math.floor(now.getTime() / 1000) - timestamp) > 60 ||
        input.body.byteLength > (input.scheduledReport ? 512 : 64))
      return false;
    const bodyHash = digest(input.body);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        DELETE FROM public."ConnectorTaskReceipt" WHERE "createdAt"<${addSeconds(now, -600)}::timestamptz`;
      const rows = await tx.$queryRaw<{ nonce: string }[]>`
        INSERT INTO public."ConnectorTaskReceipt" (nonce,"keyId","requestTime","bodyHash","createdAt","dispatchCustomerId")
        VALUES (${nonce}::uuid,${keyId},${new Date(timestamp * 1000)},${bodyHash},${now},${dispatchCustomerId}::uuid)
        ON CONFLICT (nonce) DO NOTHING RETURNING nonce`;
      return rows.length === 1;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  private async lockSource(tx: Tx, customerId: string, sourceId: string): Promise<SourceRow> {
    const rows = await tx.$queryRaw<SourceRow[]>`
      SELECT id,"customerId","sourceType",origin,"currentConfigRevision","mappingRevision","cursorRevision","syncGeneration","cursorEnvelope","cursorState","healthCheckedAt"
      FROM public."IngestionSource" WHERE "customerId"=${customerId}::uuid AND id=${sourceId}::uuid FOR UPDATE`;
    const source = rows[0];
    if (!source || source.currentConfigRevision === null || source.sourceType !== "jira")
      throw new ConnectorRuntimeError("NOT_FOUND");
    return source;
  }

  private async assertConnectorMapping(tx: Tx, source: SourceRow) {
    const rows = await tx.$queryRaw<{ mapping: unknown }[]>`
      SELECT mapping FROM public."IngestionConfigurationRevision"
      WHERE "customerId"=${source.customerId}::uuid AND "sourceId"=${source.id}::uuid
        AND revision=${source.currentConfigRevision} AND "mappingRevision"=${source.mappingRevision} AND sealed`;
    const mapping = rows[0]?.mapping;
    if (!mapping || typeof mapping !== "object" || Array.isArray(mapping) || (mapping as Record<string, unknown>).kind !== "CONNECTOR")
      throw new ConnectorRuntimeError("STALE_CONFIGURATION");
  }

  private async lockCurrentServiceGrants(tx: Tx, source: SourceRow) {
    const rows = await tx.$queryRaw<{ projectId: string; grantId: string }[]>`
      SELECT cp."projectId",g.id AS "grantId"
      FROM public."IngestionConfigurationProject" cp
      JOIN public."IngestionConfigurationRevision" c ON c."customerId"=cp."customerId" AND c."sourceId"=cp."sourceId" AND c.revision=cp."configRevision" AND c.sealed AND c.mapping->>'kind'='CONNECTOR'
      JOIN public."ConnectorSyncGrant" g ON g."customerId"=cp."customerId" AND g."sourceId"=cp."sourceId" AND g."projectId"=cp."projectId" AND g."configRevision"=cp."configRevision" AND g.active
      WHERE cp."customerId"=${source.customerId}::uuid AND cp."sourceId"=${source.id}::uuid AND cp."configRevision"=${source.currentConfigRevision}
      ORDER BY cp."projectId" FOR SHARE OF g`;
    const configured = await tx.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count FROM public."IngestionConfigurationProject"
      WHERE "customerId"=${source.customerId}::uuid AND "sourceId"=${source.id}::uuid AND "configRevision"=${source.currentConfigRevision}`;
    if (!Number.isSafeInteger(Number(configured[0]?.count)) || rows.length !== Number(configured[0]?.count) || rows.length === 0)
      throw new ConnectorRuntimeError("STALE_CONFIGURATION");
    return rows;
  }

  private async credential(tx: Tx, customerId: string, sourceId: string, purpose: "jira_oauth" | "jira_webhook_hmac", lock = true) {
    const rows = lock
      ? await tx.$queryRaw<CredentialRow[]>`
          SELECT id,"customerId","sourceId",purpose,envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline"
          FROM public."ConnectorCredential" WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid AND purpose=${purpose} FOR UPDATE`
      : await tx.$queryRaw<CredentialRow[]>`
          SELECT id,"customerId","sourceId",purpose,envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline"
          FROM public."ConnectorCredential" WHERE "customerId"=${customerId}::uuid AND "sourceId"=${sourceId}::uuid AND purpose=${purpose}`;
    return rows[0] ?? null;
  }

  private decryptOAuth(row: CredentialRow): JiraOAuthCredential {
    try {
      const value = JSON.parse(this.vault.decrypt(row.envelope, context(row.customerId, row.sourceId, row.purpose), row.keyId)) as unknown;
      return oauthPayloadSchema.parse(value);
    } catch {
      throw new ConnectorRuntimeError("REAUTH_REQUIRED");
    }
  }

  async setOAuthCredential(input: {
    customerId: string;
    sourceId: string;
    actorSubject: string;
    credential: JiraOAuthCredential;
  }) {
    const customerId = safeUuid(input.customerId);
    const sourceId = safeUuid(input.sourceId);
    const actor = safeSubject(input.actorSubject);
    const payload = oauthPayloadSchema.parse(input.credential);
    const encoded = this.vault.encrypt(JSON.stringify(payload), context(customerId, sourceId, "jira_oauth"));
    return this.db.$transaction(async (tx) => {
      const source = await this.lockSource(tx, customerId, sourceId);
      await this.assertConnectorMapping(tx, source);
      if (new URL(payload.selectedUrl).origin !== source.origin)
        throw new ConnectorRuntimeError("DENIED");
      const scopeRows = await tx.$queryRaw<{ projectId: string; portfolioId: string }[]>`
        SELECT p.id AS "projectId",p."portfolioId" FROM public."IngestionConfigurationProject" cp
        JOIN public."Project" p ON p."customerId"=cp."customerId" AND p.id=cp."projectId"
        WHERE cp."customerId"=${customerId}::uuid AND cp."sourceId"=${sourceId}::uuid AND cp."configRevision"=${source.currentConfigRevision}
        ORDER BY p.id FOR SHARE OF p`;
      if (!scopeRows.length) throw new ConnectorRuntimeError("DENIED");
      const projectIds = scopeRows.map((row) => row.projectId);
      const admins = await tx.$queryRaw<{ projectId: string }[]>`
        SELECT p.id AS "projectId" FROM public."Project" p JOIN public."AccessGrant" g
          ON g."customerId"=p."customerId" AND g.subject=${actor} AND g.role='pmo_admin'
          AND ((g."scopeType"='project' AND g."scopeId"=p.id) OR (g."scopeType"='portfolio' AND g."scopeId"=p."portfolioId"))
        WHERE p."customerId"=${customerId}::uuid AND p.id=ANY(${projectIds}::uuid[]) ORDER BY p.id,g.id FOR SHARE OF g`;
      if (new Set(admins.map((grant) => grant.projectId)).size !== projectIds.length) throw new ConnectorRuntimeError("DENIED");
      const existing = await this.credential(tx, customerId, sourceId, "jira_oauth");
      const revision = (existing?.revision ?? 0) + 1;
      const id = existing?.id ?? randomUUID();
      const changedAt = new Date();
      const event = "ingestion.connector_credential.configured";
      const auditEventId = await this.audit(tx, customerId, actor, event, {
        sourceId, purpose: "jira_oauth", state: "ACTIVE", revision, rotationOperationId: null,
      }, changedAt);
      if (!existing) {
        await tx.$executeRaw`
          INSERT INTO public."ConnectorCredential" (id,"customerId","sourceId",purpose,name,envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline","auditEventId","changedBy")
          VALUES (${id}::uuid,${customerId}::uuid,${sourceId}::uuid,'jira_oauth',${`jira_oauth:${sourceId}`},${encoded.envelope},${encoded.keyId},${revision},'ACTIVE',NULL,NULL,${auditEventId}::uuid,${actor})`;
      } else {
        if (existing.state === "ROTATING") throw new ConnectorRuntimeError("ROTATION_IN_PROGRESS");
        await tx.$executeRaw`
          UPDATE public."ConnectorCredential" SET envelope=${encoded.envelope},"keyId"=${encoded.keyId},revision=${revision},state='ACTIVE',
            "rotationOperationId"=NULL,"rotationDeadline"=NULL,"auditEventId"=${auditEventId}::uuid,"changedBy"=${actor}
          WHERE id=${id}::uuid AND "customerId"=${customerId}::uuid`;
      }
      return { sourceId, revision };
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  async setWebhookSecret(input: {
    customerId: string;
    sourceId: string;
    actorSubject: string;
    secret: string;
  }) {
    const customerId = safeUuid(input.customerId);
    const sourceId = safeUuid(input.sourceId);
    const actor = safeSubject(input.actorSubject);
    const secret = secretSchema.parse(input.secret);
    const payload = webhookPayloadSchema.parse({ secret });
    const encoded = this.vault.encrypt(JSON.stringify(payload), context(customerId, sourceId, "jira_webhook_hmac"));
    return this.db.$transaction(async (tx) => {
      const source = await this.lockSource(tx, customerId, sourceId);
      await this.assertConnectorMapping(tx, source);
      const scopeRows = await tx.$queryRaw<{ projectId: string; portfolioId: string }[]>`
        SELECT p.id AS "projectId",p."portfolioId" FROM public."IngestionConfigurationProject" cp
        JOIN public."Project" p ON p."customerId"=cp."customerId" AND p.id=cp."projectId"
        WHERE cp."customerId"=${customerId}::uuid AND cp."sourceId"=${sourceId}::uuid AND cp."configRevision"=${source.currentConfigRevision}
        ORDER BY p.id FOR SHARE OF p`;
      const projectIds = scopeRows.map((row) => row.projectId);
      if (!projectIds.length) throw new ConnectorRuntimeError("DENIED");
      const admins = await tx.$queryRaw<{ projectId: string }[]>`
        SELECT p.id AS "projectId" FROM public."Project" p JOIN public."AccessGrant" g
          ON g."customerId"=p."customerId" AND g.subject=${actor} AND g.role='pmo_admin'
          AND ((g."scopeType"='project' AND g."scopeId"=p.id) OR (g."scopeType"='portfolio' AND g."scopeId"=p."portfolioId"))
        WHERE p."customerId"=${customerId}::uuid AND p.id=ANY(${projectIds}::uuid[]) ORDER BY p.id,g.id FOR SHARE OF g`;
      if (new Set(admins.map((grant) => grant.projectId)).size !== projectIds.length) throw new ConnectorRuntimeError("DENIED");
      const existing = await this.credential(tx, customerId, sourceId, "jira_webhook_hmac");
      const revision = (existing?.revision ?? 0) + 1;
      const id = existing?.id ?? randomUUID();
      const changedAt = new Date();
      const event = existing ? "ingestion.connector_webhook_secret.rotated" : "ingestion.connector_credential.configured";
      const auditEventId = await this.audit(tx, customerId, actor, event, {
        sourceId, purpose: "jira_webhook_hmac", state: "ACTIVE", revision, rotationOperationId: null,
      }, changedAt);
      if (!existing) {
        await tx.$executeRaw`
          INSERT INTO public."ConnectorCredential" (id,"customerId","sourceId",purpose,name,envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline","auditEventId","changedBy")
          VALUES (${id}::uuid,${customerId}::uuid,${sourceId}::uuid,'jira_webhook_hmac',${`jira_webhook_hmac:${sourceId}`},${encoded.envelope},${encoded.keyId},${revision},'ACTIVE',NULL,NULL,${auditEventId}::uuid,${actor})`;
      } else {
        await tx.$executeRaw`
          UPDATE public."ConnectorCredential" SET envelope=${encoded.envelope},"keyId"=${encoded.keyId},revision=${revision},
            "auditEventId"=${auditEventId}::uuid,"changedBy"=${actor}
          WHERE id=${id}::uuid AND "customerId"=${customerId}::uuid AND state='ACTIVE'`;
      }
      return { sourceId, revision };
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  async accessOrBeginRotation(
    customerIdInput: string, sourceIdInput: string, _now?: Date, auditCorrelationIdInput?: string,
  ): Promise<JiraOAuthAccess> {
    const customerId = safeUuid(customerIdInput);
    const sourceId = safeUuid(sourceIdInput);
    const auditCorrelationId = auditCorrelationIdInput === undefined ? undefined : safeUuid(auditCorrelationIdInput);
    return this.db.$transaction(async (tx) => {
      const databaseClock = (await tx.$queryRaw<{ databaseNow: Date; leaseDeadline: Date }[]>`
        SELECT date_trunc('milliseconds',CURRENT_TIMESTAMP) AS "databaseNow",
          date_trunc('milliseconds',CURRENT_TIMESTAMP)+interval '60 seconds' AS "leaseDeadline"`)[0]!;
      const source = await this.lockSource(tx, customerId, sourceId);
      await this.lockCurrentServiceGrants(tx, source);
      const row = await this.credential(tx, customerId, sourceId, "jira_oauth");
      if (!row) return { kind: "unavailable", reason: "NOT_CONFIGURED" } as const;
      if (row.state === "REAUTH_REQUIRED") return { kind: "unavailable", reason: "REAUTH_REQUIRED" } as const;
      const credentials = this.decryptOAuth(row);
      if (row.state === "ROTATING") {
        if (row.rotationDeadline && row.rotationDeadline.getTime() > databaseClock.databaseNow.getTime())
          return { kind: "unavailable", reason: "ROTATION_IN_PROGRESS" } as const;
        const revision = row.revision + 1;
        const changedAt = databaseClock.databaseNow;
        const auditEventId = await this.audit(tx, customerId, runtimeActor, "ingestion.connector_credential.reauth_required", {
          sourceId, purpose: "jira_oauth", state: "REAUTH_REQUIRED", revision, rotationOperationId: null,
        }, changedAt, auditCorrelationId);
        await tx.$executeRaw`
          UPDATE public."ConnectorCredential" SET state='REAUTH_REQUIRED',revision=${revision},"rotationOperationId"=NULL,"rotationDeadline"=NULL,
            "auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
          WHERE id=${row.id}::uuid AND revision=${row.revision} AND state='ROTATING'`;
        return { kind: "unavailable", reason: "REAUTH_REQUIRED" } as const;
      }
      const refreshAssessmentTime = Math.max(_now?.getTime() ?? 0, databaseClock.databaseNow.getTime());
      if (Date.parse(credentials.expiresAt) > refreshAssessmentTime + 120_000)
        return { kind: "access", credentials, configRevision: source.currentConfigRevision!, mappingRevision: source.mappingRevision } as const;
      const operationId = randomUUID();
      const revision = row.revision + 1;
      const deadline = databaseClock.leaseDeadline;
      const changedAt = databaseClock.databaseNow;
      const auditEventId = await this.audit(tx, customerId, runtimeActor, "ingestion.connector_credential.rotation_started", {
        sourceId, purpose: "jira_oauth", state: "ROTATING", revision, rotationOperationId: operationId,
      }, changedAt, auditCorrelationId);
      await tx.$executeRaw`
        UPDATE public."ConnectorCredential" SET state='ROTATING',revision=${revision},"rotationOperationId"=${operationId}::uuid,
          "rotationDeadline"=${deadline},"auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
        WHERE id=${row.id}::uuid AND revision=${row.revision} AND state='ACTIVE'`;
      return {
        kind: "rotate",
        rotation: {
          customerId, sourceId, operationId, revision, configRevision: source.currentConfigRevision!,
          mappingRevision: source.mappingRevision, credentials,
          ...(auditCorrelationId !== undefined ? { auditCorrelationId } : {}),
        },
      } as const;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  // Keep the optional fixture clock for call compatibility; lease validity is database-clock fenced.
  async completeOAuthRotation(rotation: JiraCredentialRotation, updatedInput: JiraOAuthCredential, _now?: Date) {
    const updated = oauthPayloadSchema.parse(updatedInput);
    const encoded = this.vault.encrypt(JSON.stringify(updated), context(rotation.customerId, rotation.sourceId, "jira_oauth"));
    return this.db.$transaction(async (tx) => {
      const databaseNow = (await tx.$queryRaw<{ databaseNow: Date }[]>`
        SELECT date_trunc('milliseconds',CURRENT_TIMESTAMP) AS "databaseNow"`)[0]!.databaseNow;
      const source = await this.lockSource(tx, rotation.customerId, rotation.sourceId);
      await this.lockCurrentServiceGrants(tx, source);
      const row = await this.credential(tx, rotation.customerId, rotation.sourceId, "jira_oauth");
      if (!row || row.state !== "ROTATING" || row.rotationOperationId !== rotation.operationId || row.revision !== rotation.revision)
        return { committed: false as const, reason: "FENCED" as const };
      if (row.rotationDeadline === null || row.rotationDeadline.getTime() <= databaseNow.getTime() || source.currentConfigRevision !== rotation.configRevision || source.mappingRevision !== rotation.mappingRevision || updated.cloudId !== rotation.credentials.cloudId || updated.selectedUrl !== rotation.credentials.selectedUrl || updated.scopes.some((scope) => !rotation.credentials.scopes.includes(scope))) {
        const revision = row.revision + 1;
        const changedAt = databaseNow;
        const auditEventId = await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.connector_credential.reauth_required", {
          sourceId: rotation.sourceId, purpose: "jira_oauth", state: "REAUTH_REQUIRED", revision, rotationOperationId: null,
        }, changedAt, rotation.auditCorrelationId);
        await tx.$executeRaw`
          UPDATE public."ConnectorCredential" SET state='REAUTH_REQUIRED',revision=${revision},"rotationOperationId"=NULL,"rotationDeadline"=NULL,
            "auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
          WHERE id=${row.id}::uuid AND revision=${row.revision} AND state='ROTATING' AND "rotationOperationId"=${rotation.operationId}::uuid`;
        return { committed: false as const, reason: "EXPIRED_OR_STALE" as const };
      }
      const revision = row.revision + 1;
      const changedAt = databaseNow;
      const auditEventId = await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.connector_credential.rotation_completed", {
        sourceId: rotation.sourceId, purpose: "jira_oauth", state: "ACTIVE", revision, rotationOperationId: null,
      }, changedAt, rotation.auditCorrelationId);
      const changed = await tx.$executeRaw`
        UPDATE public."ConnectorCredential" SET envelope=${encoded.envelope},"keyId"=${encoded.keyId},state='ACTIVE',revision=${revision},
          "rotationOperationId"=NULL,"rotationDeadline"=NULL,"auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
        WHERE id=${row.id}::uuid AND revision=${rotation.revision} AND state='ROTATING' AND "rotationOperationId"=${rotation.operationId}::uuid AND "rotationDeadline">CURRENT_TIMESTAMP`;
      return { committed: Number(changed) === 1, reason: Number(changed) === 1 ? "COMMITTED" as const : "FENCED" as const };
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  async failOAuthRotation(rotation: JiraCredentialRotation, now = new Date()) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<CredentialRow[]>`
        SELECT id,"customerId","sourceId",purpose,envelope,"keyId",revision,state,"rotationOperationId","rotationDeadline"
        FROM public."ConnectorCredential" WHERE "customerId"=${rotation.customerId}::uuid AND "sourceId"=${rotation.sourceId}::uuid AND purpose='jira_oauth' FOR UPDATE`;
      const row = rows[0];
      if (!row || row.state !== "ROTATING" || row.rotationOperationId !== rotation.operationId || row.revision !== rotation.revision) return false;
      const revision = row.revision + 1;
      const auditEventId = await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.connector_credential.reauth_required", {
        sourceId: rotation.sourceId, purpose: "jira_oauth", state: "REAUTH_REQUIRED", revision, rotationOperationId: null,
      }, now, rotation.auditCorrelationId);
      await tx.$executeRaw`
        UPDATE public."ConnectorCredential" SET state='REAUTH_REQUIRED',revision=${revision},"rotationOperationId"=NULL,"rotationDeadline"=NULL,
          "auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
        WHERE id=${row.id}::uuid AND revision=${rotation.revision} AND state='ROTATING' AND "rotationOperationId"=${rotation.operationId}::uuid`;
      return true;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  async deferOAuthRotation(
    rotation: JiraCredentialRotation,
    input: { jobId: string; claimGeneration: number; retryAfterMs?: number | null; requestCorrelationId?: string },
  ) {
    const jobId = safeUuid(input.jobId);
    const retryAfterMs = input.retryAfterMs ?? 0;
    if (!Number.isInteger(input.claimGeneration) || input.claimGeneration < 1 || input.claimGeneration > 100 ||
      !Number.isInteger(retryAfterMs) || retryAfterMs < 0 || retryAfterMs > 86_400_000)
      throw new ConnectorRuntimeError("INVALID_REQUEST");
    return this.db.$transaction(async (tx) => {
      const databaseNow = (await tx.$queryRaw<{ databaseNow: Date }[]>`
        SELECT date_trunc('milliseconds',CURRENT_TIMESTAMP) AS "databaseNow"`)[0]!.databaseNow;
      const source = await this.lockSource(tx, rotation.customerId, rotation.sourceId);
      await this.lockCurrentServiceGrants(tx, source);
      const jobs = await tx.$queryRaw<{
        state: string; configRevision: number; mappingRevision: number; attempts: number;
        leaseUntil: Date | null;
      }[]>`
        SELECT state,"configRevision","mappingRevision",attempts,"leaseUntil"
        FROM public."ConnectorSyncJob"
        WHERE "customerId"=${rotation.customerId}::uuid AND "sourceId"=${rotation.sourceId}::uuid AND id=${jobId}::uuid FOR UPDATE`;
      const job = jobs[0];
      if (!job || job.state !== "RUNNING" || job.attempts !== input.claimGeneration || !job.leaseUntil ||
        job.leaseUntil.getTime() <= databaseNow.getTime() || source.currentConfigRevision !== rotation.configRevision ||
        source.mappingRevision !== rotation.mappingRevision || job.configRevision !== rotation.configRevision ||
        job.mappingRevision !== rotation.mappingRevision) return false;
      const row = await this.credential(tx, rotation.customerId, rotation.sourceId, "jira_oauth");
      if (!row || row.state !== "ROTATING" || row.rotationOperationId !== rotation.operationId ||
        row.revision !== rotation.revision || !row.rotationDeadline || row.rotationDeadline.getTime() <= databaseNow.getTime()) return false;
      const backoffMs = Math.max(retryAfterMs, Math.min(15 * 60_000, 1000 * 2 ** Math.max(0, job.attempts - 1)));
      const availableAt = new Date(databaseNow.getTime() + backoffMs);
      const retryable = job.attempts < 5;
      const deferredJob = await tx.$executeRaw`
        UPDATE public."ConnectorSyncJob" SET state=${retryable ? "READY" : "FAILED"},"leaseUntil"=NULL,"availableAt"=${availableAt}
        WHERE "customerId"=${rotation.customerId}::uuid AND "sourceId"=${rotation.sourceId}::uuid AND id=${jobId}::uuid
          AND state='RUNNING' AND attempts=${input.claimGeneration} AND "leaseUntil">CURRENT_TIMESTAMP`;
      if (Number(deferredJob) !== 1) return false;
      const healthState = retryable ? "DEGRADED" : "FAILED";
      const audit = connectorJobAudit(jobId, job.attempts, input.requestCorrelationId);
      const healthEventId = await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.health.updated", {
        sourceId: source.id, state: healthState, code: "RATE_LIMITED",
      }, databaseNow, audit.correlationId);
      void healthEventId;
      await tx.$executeRaw`
        UPDATE public."IngestionSource" SET "healthState"=${healthState},"healthCode"='RATE_LIMITED',"healthCheckedAt"=${databaseNow}
        WHERE "customerId"=${rotation.customerId}::uuid AND id=${source.id}::uuid`;
      const revision = row.revision + 1;
      const auditEventId = await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.connector_credential.rotation_deferred", {
        sourceId: rotation.sourceId, purpose: "jira_oauth", state: "ACTIVE", revision, rotationOperationId: null,
        reason: "RATE_LIMITED",
      }, databaseNow, audit.correlationId);
      const changed = await tx.$executeRaw`
        UPDATE public."ConnectorCredential" SET state='ACTIVE',revision=${revision},"rotationOperationId"=NULL,"rotationDeadline"=NULL,
          "auditEventId"=${auditEventId}::uuid,"changedBy"=${runtimeActor}
        WHERE id=${row.id}::uuid AND revision=${rotation.revision} AND state='ROTATING'
          AND "rotationOperationId"=${rotation.operationId}::uuid AND "rotationDeadline">CURRENT_TIMESTAMP`;
      if (Number(changed) !== 1) throw new ConnectorRuntimeError("CONFLICT");
      await this.audit(tx, rotation.customerId, runtimeActor, "ingestion.connector_job.outcome", {
        sourceId: source.id, outcome: "ROTATION_DEFERRED", code: "RATE_LIMITED",
        jobState: retryable ? "READY" : "FAILED", ...audit.detail,
      }, databaseNow, audit.correlationId);
      return true;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 30000 });
  }

  async acceptWebhook(input: {
    sourceId: string;
    eventId: string;
    signature: string;
    rawBody: Uint8Array;
    now?: Date;
  }) {
    const sourceId = safeUuid(input.sourceId);
    const eventId = z.string().min(1).max(256).regex(/^[\x21-\x7e]+$/).parse(input.eventId);
    if (input.rawBody.byteLength < 1 || input.rawBody.byteLength > 1_048_576 || !/^sha256=[a-f0-9]{64}$/.test(input.signature))
      throw new ConnectorRuntimeError("INVALID_WEBHOOK");
    const payloadHash = digest(input.rawBody);
    const authenticationRows = await this.db.$queryRaw<{
      id: string;
      customerId: string;
      sourceType: string;
      currentConfigRevision: number | null;
      credentialId: string;
      envelope: string;
      keyId: string;
      revision: number;
      state: string;
    }[]>`
      SELECT s.id,s."customerId",s."sourceType",s."currentConfigRevision",
        c.id AS "credentialId",c.envelope,c."keyId",c.revision,c.state
      FROM public."IngestionSource" s
      JOIN public."ConnectorCredential" c ON c."customerId"=s."customerId" AND c."sourceId"=s.id
        AND c.purpose='jira_webhook_hmac'
      WHERE s.id=${sourceId}::uuid`;
    const authentication = authenticationRows[0];
    if (!authentication || authentication.sourceType !== "jira" || authentication.currentConfigRevision === null)
      throw new ConnectorRuntimeError("NOT_FOUND");
    if (authentication.state !== "ACTIVE") throw new ConnectorRuntimeError("INVALID_WEBHOOK");
    let secret: string;
    try {
      const parsed = webhookPayloadSchema.parse(JSON.parse(this.vault.decrypt(
        authentication.envelope,
        context(authentication.customerId, sourceId, "jira_webhook_hmac"),
        authentication.keyId,
      )) as unknown);
      secret = parsed.secret;
    } catch {
      throw new ConnectorRuntimeError("INVALID_WEBHOOK");
    }
    const expected = createHmac("sha256", secret).update(input.rawBody).digest();
    const supplied = Buffer.from(input.signature.slice("sha256=".length), "hex");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied))
      throw new ConnectorRuntimeError("INVALID_WEBHOOK");
    let eventType: string;
    try {
      const body: unknown = JSON.parse(Buffer.from(input.rawBody).toString("utf8"));
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid webhook body");
      eventType = webhookEventTypeSchema.parse((body as Record<string, unknown>).webhookEvent);
    } catch {
      throw new ConnectorRuntimeError("INVALID_WEBHOOK");
    }
    return this.db.$transaction(async (tx) => {
      const sourceRows = await tx.$queryRaw<SourceRow[]>`
        SELECT id,"customerId","sourceType",origin,"currentConfigRevision","mappingRevision","cursorRevision","syncGeneration","cursorEnvelope","cursorState","healthCheckedAt"
        FROM public."IngestionSource" WHERE id=${sourceId}::uuid AND "sourceType"='jira' FOR UPDATE`;
      const source = sourceRows[0];
      if (!source || source.currentConfigRevision === null) throw new ConnectorRuntimeError("NOT_FOUND");
      const credential = await this.credential(tx, source.customerId, sourceId, "jira_webhook_hmac");
      if (!credential || credential.state !== "ACTIVE" || credential.id !== authentication.credentialId || credential.revision !== authentication.revision)
        throw new ConnectorRuntimeError("INVALID_WEBHOOK");
      await this.lockCurrentServiceGrants(tx, source);
      const previous = await tx.$queryRaw<{ id: string; eventId: string; payloadHash: string; jobId: string }[]>`
        SELECT id,"eventId","payloadHash","jobId" FROM public."ConnectorWebhookReceipt"
        WHERE "customerId"=${source.customerId}::uuid AND "sourceId"=${sourceId}::uuid
          AND ("eventId"=${eventId} OR "payloadHash"=${payloadHash})
        ORDER BY ("eventId"=${eventId}) DESC LIMIT 1`;
      if (previous[0]) {
        if (previous[0].eventId === eventId && previous[0].payloadHash !== payloadHash)
          throw new ConnectorRuntimeError("CONFLICT");
        return { receiptId: previous[0].id, jobId: previous[0].jobId, replayed: true };
      }
      const receiptId = randomUUID();
      const now = input.now ?? await connectorJobTime(tx);
      const expiresAt = addSeconds(now, 24 * 60 * 60);
      const queued = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM public."ConnectorSyncJob" WHERE "customerId"=${source.customerId}::uuid AND "sourceId"=${sourceId}::uuid AND kind='WEBHOOK' AND state='READY' ORDER BY "createdAt",id LIMIT 1 FOR UPDATE`;
      let jobId = queued[0]?.id;
      if (!jobId) {
        await tx.$executeRaw`
          UPDATE public."ConnectorSyncJob" SET state='EXPIRED',"leaseUntil"=NULL
          WHERE "customerId"=${source.customerId}::uuid AND "sourceId"=${sourceId}::uuid AND kind='SCHEDULED' AND state='READY'`;
        jobId = randomUUID();
        await tx.$executeRaw`
          INSERT INTO public."ConnectorSyncJob" (id,"customerId","sourceId","configRevision","mappingRevision",kind,state,"eventId","idempotencyKey","resetRequested","resetCompleted",attempts,"createdAt","availableAt","expiresAt")
          VALUES (${jobId}::uuid,${source.customerId}::uuid,${sourceId}::uuid,${source.currentConfigRevision},${source.mappingRevision},'WEBHOOK','READY',${eventId},${`webhook:${eventId}`},true,false,0,${now},${now},${expiresAt})`;
      }
      await tx.$executeRaw`
        INSERT INTO public."ConnectorWebhookReceipt" (id,"customerId","sourceId","eventId","payloadHash","eventType","jobId","createdAt")
        VALUES (${receiptId}::uuid,${source.customerId}::uuid,${sourceId}::uuid,${eventId},${payloadHash},${eventType},${jobId}::uuid,${now})`;
      return { receiptId, jobId, replayed: false };
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 15000 });
  }

  async enqueueDueJobs(customerIdInput: string, intervalMinutes = 15, limit = 20, nowInput?: Date) {
    const customerId = safeUuid(customerIdInput);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 1440 || !Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new ConnectorRuntimeError("INVALID_REQUEST");
    return this.db.$transaction(async (tx) => {
      const now = nowInput ?? await connectorJobTime(tx);
      const due = await tx.$queryRaw<SourceRow[]>`
        SELECT s.id,s."customerId",s."sourceType",s.origin,s."currentConfigRevision",s."mappingRevision",s."cursorRevision",s."syncGeneration",s."cursorEnvelope",s."cursorState",s."healthCheckedAt"
        FROM public."IngestionSource" s
        WHERE s."customerId"=${customerId}::uuid AND s."sourceType"='jira' AND s."currentConfigRevision" IS NOT NULL
          AND EXISTS (SELECT 1 FROM public."IngestionConfigurationRevision" c WHERE c."customerId"=s."customerId" AND c."sourceId"=s.id AND c.revision=s."currentConfigRevision" AND c."mappingRevision"=s."mappingRevision" AND c.sealed AND c.mapping->>'kind'='CONNECTOR')
          AND (s."healthCheckedAt" IS NULL OR s."healthCheckedAt"<=${now}::timestamptz - make_interval(mins => ${intervalMinutes}))
          AND NOT EXISTS (SELECT 1 FROM public."ConnectorSyncJob" prior WHERE prior."customerId"=s."customerId" AND prior."sourceId"=s.id AND prior.state IN ('FAILED','EXPIRED') AND prior."availableAt">${now}::timestamptz)
          AND NOT EXISTS (SELECT 1 FROM public."ConnectorSyncJob" j WHERE j."customerId"=s."customerId" AND j."sourceId"=s.id AND j.state IN ('READY','RUNNING'))
        ORDER BY s."healthCheckedAt" ASC NULLS FIRST,s.id LIMIT ${limit} FOR UPDATE OF s SKIP LOCKED`;
      const ids: string[] = [];
      const slot = Math.floor(now.getTime() / (intervalMinutes * 60_000));
      for (const source of due) {
        if (source.currentConfigRevision === null) continue;
        const grantRows = await this.lockCurrentServiceGrants(tx, source);
        const id = randomUUID();
        const result = await tx.$executeRaw`
          INSERT INTO public."ConnectorSyncJob" (id,"customerId","sourceId","configRevision","mappingRevision",kind,state,"eventId","idempotencyKey","resetRequested","resetCompleted",attempts,"createdAt","availableAt","expiresAt")
          VALUES (${id}::uuid,${customerId}::uuid,${source.id}::uuid,${source.currentConfigRevision},${source.mappingRevision},'SCHEDULED','READY',NULL,${`schedule:${source.currentConfigRevision}:${source.mappingRevision}:${slot}`},${source.cursorState !== "READY"},false,0,${now},${now},${addSeconds(now, 24 * 60 * 60)})
          ON CONFLICT DO NOTHING`;
        if (Number(result) === 1) ids.push(id);
        void grantRows;
      }
      return ids;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 30000 });
  }

  async claimNextJob(customerIdInput: string, dispatchNonceInput?: string) {
    const customerId = safeUuid(customerIdInput);
    const dispatchNonce = dispatchNonceInput === undefined ? null : safeUuid(dispatchNonceInput);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE public."ConnectorSyncJob" SET state='EXPIRED',"leaseUntil"=NULL
        WHERE "customerId"=${customerId}::uuid AND state IN ('READY','RUNNING') AND "expiresAt"<=CURRENT_TIMESTAMP`;
      const candidates = await tx.$queryRaw<{ id: string; sourceId: string }[]>`
        SELECT j.id,j."sourceId" FROM public."ConnectorSyncJob" j
        WHERE j."customerId"=${customerId}::uuid AND j."expiresAt">CURRENT_TIMESTAMP AND j."availableAt"<=CURRENT_TIMESTAMP
          AND (j.state='READY' OR (j.state='RUNNING' AND j."leaseUntil"<=CURRENT_TIMESTAMP))
          AND NOT EXISTS (SELECT 1 FROM public."ConnectorSyncJob" prior WHERE prior."customerId"=j."customerId" AND prior."sourceId"=j."sourceId" AND prior.id<>j.id AND prior.state IN ('FAILED','EXPIRED') AND prior."availableAt">CURRENT_TIMESTAMP)
        ORDER BY j."availableAt",j."createdAt",j.id LIMIT 100`;
      for (const candidate of candidates) {
        const sources = await tx.$queryRaw<SourceRow[]>`
          SELECT id,"customerId","sourceType",origin,"currentConfigRevision","mappingRevision","cursorRevision","syncGeneration","cursorEnvelope","cursorState","healthCheckedAt"
          FROM public."IngestionSource" WHERE "customerId"=${customerId}::uuid AND id=${candidate.sourceId}::uuid FOR UPDATE SKIP LOCKED`;
        const source = sources[0];
        if (!source) continue;
        const deferred = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM public."ConnectorSyncJob" WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid
            AND state IN ('FAILED','EXPIRED') AND "availableAt">CURRENT_TIMESTAMP LIMIT 1`;
        if (deferred.length) continue;
        const jobs = await tx.$queryRaw<{
          id: string; sourceId: string; state: string; configRevision: number; mappingRevision: number; attempts: number;
          leaseUntil: Date | null; expiresAt: Date;
        }[]>`
          SELECT id,"sourceId",state,"configRevision","mappingRevision",attempts,"leaseUntil","expiresAt"
          FROM public."ConnectorSyncJob" WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${candidate.id}::uuid FOR UPDATE`;
        const job = jobs[0];
        if (!job) continue;
        if (job.state !== "READY" && job.state !== "RUNNING") continue;
        if (job.attempts >= 100 || source.sourceType !== "jira" || source.currentConfigRevision !== job.configRevision || source.mappingRevision !== job.mappingRevision) {
          await tx.$executeRaw`
            UPDATE public."ConnectorSyncJob" SET state='EXPIRED',"leaseUntil"=NULL
            WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${job.id}::uuid AND state IN ('READY','RUNNING')`;
          continue;
        }
        const running = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM public."ConnectorSyncJob" WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND state='RUNNING' AND id<>${job.id}::uuid LIMIT 1`;
        if (running.length) continue;
        try {
          await this.lockCurrentServiceGrants(tx, source);
        } catch {
          await tx.$executeRaw`
            UPDATE public."ConnectorSyncJob" SET state='EXPIRED',"leaseUntil"=NULL
            WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${job.id}::uuid AND state IN ('READY','RUNNING')`;
          continue;
        }
        const claimed = await tx.$queryRaw<{ id: string; attempts: number }[]>`
          UPDATE public."ConnectorSyncJob" SET state='RUNNING',attempts=attempts+1,"leaseUntil"=date_trunc('milliseconds',CURRENT_TIMESTAMP)+make_interval(secs => ${this.leaseDurationSeconds}::double precision)
          WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${job.id}::uuid
            AND "expiresAt">CURRENT_TIMESTAMP AND "availableAt"<=CURRENT_TIMESTAMP
            AND (state='READY' OR (state='RUNNING' AND "leaseUntil"<=CURRENT_TIMESTAMP))
          RETURNING id,attempts`;
        if (!claimed[0]) continue;
        if (dispatchNonce !== null) {
          await tx.$executeRaw`
            SELECT public.bind_connector_task_claim(
              ${customerId}::uuid,${job.id}::uuid,${claimed[0].attempts}::integer,${dispatchNonce}::uuid
            )`;
        }
        return { jobId: job.id, customerId, sourceId: source.id, claimGeneration: claimed[0].attempts };
      }
      return null;
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 30000 });
  }

  // Keep the optional fixture clock for call compatibility; leases and retry windows use database time.
  async failRunningJob(input: {
    customerId: string;
    jobId: string;
    claimGeneration: number;
    code: "INVALID_CREDENTIALS" | "EXPIRED_CREDENTIALS" | "PERMISSION_DENIED" | "RATE_LIMITED" | "TEMPORARILY_UNAVAILABLE" | "INVALID_RESPONSE" | "NOT_FOUND" | "UNKNOWN_OUTCOME" | "INTEGRITY_CONFLICT" | "CURSOR_CONFLICT";
    retryAfterMs?: number | null;
    requestCorrelationId?: string;
  }, _now?: Date) {
    const customerId = safeUuid(input.customerId);
    const jobId = safeUuid(input.jobId);
    const retryAfterMs = input.retryAfterMs ?? 0;
    if (!Number.isInteger(input.claimGeneration) || input.claimGeneration < 1 || input.claimGeneration > 100 || !Number.isInteger(retryAfterMs) || retryAfterMs < 0 || retryAfterMs > 86_400_000)
      throw new ConnectorRuntimeError("INVALID_REQUEST");
    return this.db.$transaction(async (tx) => {
      const locator = await tx.$queryRaw<{ sourceId: string }[]>`
        SELECT "sourceId" FROM public."ConnectorSyncJob" WHERE "customerId"=${customerId}::uuid AND id=${jobId}::uuid`;
      if (!locator[0]) throw new ConnectorRuntimeError("NOT_FOUND");
      const sources = await tx.$queryRaw<SourceRow[]>`
        SELECT id,"customerId","sourceType",origin,"currentConfigRevision","mappingRevision","cursorRevision","syncGeneration","cursorEnvelope","cursorState","healthCheckedAt"
        FROM public."IngestionSource" WHERE "customerId"=${customerId}::uuid AND id=${locator[0].sourceId}::uuid FOR UPDATE`;
      const source = sources[0];
      if (!source) throw new ConnectorRuntimeError("NOT_FOUND");
      const jobs = await tx.$queryRaw<{ state: string; configRevision: number; mappingRevision: number; attempts: number; leaseUntil: Date | null }[]>`
        SELECT state,"configRevision","mappingRevision",attempts,"leaseUntil" FROM public."ConnectorSyncJob"
        WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${jobId}::uuid FOR UPDATE`;
      const job = jobs[0];
      if (!job || job.state !== "RUNNING") return { state: job?.state ?? "MISSING" };
      const databaseNow = (await tx.$queryRaw<{ databaseNow: Date }[]>`
        SELECT date_trunc('milliseconds',CURRENT_TIMESTAMP) AS "databaseNow"`)[0]!.databaseNow;
      if (job.attempts !== input.claimGeneration || !job.leaseUntil || job.leaseUntil.getTime() <= databaseNow.getTime())
        return { state: "STALE_CLAIM" };
      const audit = connectorJobAudit(jobId, job.attempts, input.requestCorrelationId);
      let expiryCode: "STALE_CONFIGURATION" | "SERVICE_SCOPE_UNAVAILABLE" | undefined;
      if (source.currentConfigRevision !== job.configRevision || source.mappingRevision !== job.mappingRevision) {
        expiryCode = "STALE_CONFIGURATION";
      } else {
        try {
          await this.lockCurrentServiceGrants(tx, source);
        } catch {
          expiryCode = "SERVICE_SCOPE_UNAVAILABLE";
        }
      }
      if (expiryCode) {
        await tx.$executeRaw`
          UPDATE public."ConnectorSyncJob" SET state='EXPIRED',"leaseUntil"=NULL
          WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${jobId}::uuid AND state='RUNNING'`;
        await this.audit(tx, customerId, runtimeActor, "ingestion.connector_job.outcome", {
          sourceId: source.id, outcome: "EXPIRED", code: expiryCode, jobState: "EXPIRED", ...audit.detail,
        }, databaseNow, audit.correlationId);
        return { state: "EXPIRED" };
      }
      const retryableFailure = ["RATE_LIMITED", "TEMPORARILY_UNAVAILABLE", "UNKNOWN_OUTCOME"].includes(input.code);
      const retryable = retryableFailure && job.attempts < 5;
      const backoffMs = Math.max(retryAfterMs, Math.min(15 * 60_000, 1000 * 2 ** Math.max(0, job.attempts - 1)));
      // Retain the provider delay even after the retry budget is exhausted or
      // this job expires; the scheduler and claim path use this as a source fence.
      const availableAt = retryableFailure ? new Date(databaseNow.getTime() + backoffMs) : databaseNow;
      const nextState = retryable ? "READY" : "FAILED";
      await tx.$executeRaw`
        UPDATE public."ConnectorSyncJob" SET state=${nextState},"leaseUntil"=NULL,"availableAt"=${availableAt}
        WHERE "customerId"=${customerId}::uuid AND "sourceId"=${source.id}::uuid AND id=${jobId}::uuid AND state='RUNNING'`;
      const failedCredential = input.code === "INVALID_CREDENTIALS" || input.code === "EXPIRED_CREDENTIALS";
      const healthState = retryable ? "DEGRADED" : "FAILED";
      const healthCode = input.code;
      const auditEventId = await this.audit(tx, customerId, runtimeActor, "ingestion.health.updated", {
        sourceId: source.id, state: healthState, code: healthCode,
      }, databaseNow, audit.correlationId);
      void auditEventId;
      await tx.$executeRaw`
        UPDATE public."IngestionSource" SET "healthState"=${healthState},"healthCode"=${healthCode},"healthCheckedAt"=${databaseNow}
        WHERE "customerId"=${customerId}::uuid AND id=${source.id}::uuid`;
      if (failedCredential) {
        const row = await this.credential(tx, customerId, source.id, "jira_oauth");
        if (row && row.state === "ACTIVE") {
          const revision = row.revision + 1;
          const credentialAuditId = await this.audit(tx, customerId, runtimeActor, "ingestion.connector_credential.reauth_required", {
            sourceId: source.id, purpose: "jira_oauth", state: "REAUTH_REQUIRED", revision, rotationOperationId: null,
          }, databaseNow, audit.correlationId);
          await tx.$executeRaw`
            UPDATE public."ConnectorCredential" SET state='REAUTH_REQUIRED',revision=${revision},"auditEventId"=${credentialAuditId}::uuid,"changedBy"=${runtimeActor}
            WHERE id=${row.id}::uuid AND revision=${row.revision} AND state='ACTIVE'`;
        }
      }
      await this.audit(tx, customerId, runtimeActor, "ingestion.connector_job.outcome", {
        sourceId: source.id, outcome: "FAILED", code: healthCode, jobState: nextState, ...audit.detail,
      }, databaseNow, audit.correlationId);
      return { state: nextState, availableAt, healthState, healthCode };
    }, { isolationLevel: "ReadCommitted", maxWait: 5000, timeout: 30000 });
  }
}
