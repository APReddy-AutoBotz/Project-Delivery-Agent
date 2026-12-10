import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "./generated/prisma/client.js";
import { AccessAdministrationDenied, ProjectFactError, scheduledRetentionRunsSchema } from "@pdaa/domain";
import { authorizeFactProject } from "./fact-authorization.js";
export { DatabasePmActionQueueRepository } from "./pm-action-queue.js";
export { DatabaseBlockerAgeAdviceRepository } from "./blocker-age-advice.js";
export { DatabaseAccessOperationSearchRepository } from "./access-operation-search.js";
export { createAccessOperationAdmission } from "./access-operation-admission.js";
export { DatabaseProjectFactRepository } from "./project-facts.js";
export { DatabaseAuthorityRepository } from "./authority-persistence.js";
export { DatabaseMilestoneConsistencyRepository } from "./milestone-persistence.js";
export { DatabaseMilestoneReconciliationRepository } from "./milestone-reconciliation.js";
export { DatabaseScalarReconciliationRepository } from "./scalar-reconciliation.js";
export { DatabaseCanonicalProjectRepository } from "./canonical-project.js";
export { DatabaseIngestionRepository } from "./ingestion-persistence.js";
export { DatabaseHealthAssessmentRepository } from "./health-assessment.js";
export { DatabaseProjectUpdateRepository } from "./project-updates.js";
export { DatabaseReplyProviderSelection } from "./reply-provider-selection.js";
export { DatabaseOutboundShadow } from "./outbound-shadow.js";
export { IngestionPersistenceError } from "@pdaa/domain";
export { DatabaseConnectorRuntimeRepository } from "./connector-runtime.js";
export type { JiraOAuthAccess, JiraOAuthCredential, JiraCredentialRotation } from "./connector-runtime.js";
export { ConnectorRuntimeError } from "./connector-runtime.js";
import type {
  Actor,
  Grant,
  AccessOperation,
  ProjectRepository,
  ScheduledRetentionRuns,
  WorkerHeartbeatRepository,
} from "@pdaa/domain";

export function createDatabase(
  connection: string | import("@pdaa/platform").DatabaseTransport,
) {
  return new PrismaClient({
    adapter: new PrismaPg({
      ...(typeof connection === "string"
        ? { connectionString: connection }
        : connection),
      max: 5,
      connectionTimeoutMillis: 5000,
      query_timeout: 10000,
      idleTimeoutMillis: 10000,
    }),
  });
}
export type Database = ReturnType<typeof createDatabase>;
export class DatabaseWorkerHeartbeatRepository
  implements WorkerHeartbeatRepository
{
  constructor(private readonly db: Database) {}
  async recordHeartbeat(occurredAt: Date): Promise<void> {
    await this.db.serviceHeartbeat.upsert({
      where: { id: "worker" },
      create: { id: "worker", occurredAt },
      update: { occurredAt },
    });
  }
}
const projectSelect = {
  id: true,
  portfolioId: true,
  code: true,
  name: true,
  description: true,
  reportedStatus: true,
} as const;
export class DatabaseProjectRepository implements ProjectRepository {
  constructor(readonly db: Database) {}
  private async scope(actor: Actor) {
    const grants = await this.db.accessGrant.findMany({
      where: { customerId: actor.customerId, subject: actor.subject },
    });
    // Do not rely on ORM normalization of an empty OR nested under AND.
    if (grants.length === 0) return null;
    return {
      customerId: actor.customerId,
      OR: grants.map((g) =>
        g.scopeType === "portfolio"
          ? { portfolioId: g.scopeId }
          : { id: g.scopeId },
      ),
    };
  }
  async listProjects(actor: Actor) {
    const scope = await this.scope(actor);
    if (!scope) return [];
    return this.db.project.findMany({
      where: scope,
      orderBy: { code: "asc" },
      select: projectSelect,
    });
  }
  async getProject(actor: Actor, id: string) {
    const scope = await this.scope(actor);
    if (!scope) return null;
    return this.db.project.findFirst({
      where: { AND: [scope, { id }] },
      select: projectSelect,
    });
  }
  async recordSignIn(
    actor: Pick<Actor, "customerId" | "subject">,
    mode: "oidc" | "development",
    correlationId: string,
  ) {
    await this.recordAuthenticationEvent(actor,
      mode === "oidc" ? "auth.oidc.verified" : "auth.development.issued", correlationId);
  }
  async recordSignOut(actor: Pick<Actor, "customerId" | "subject">, correlationId: string) {
    await this.recordAuthenticationEvent(actor, "auth.application.sign_out_requested", correlationId);
  }
  private async recordAuthenticationEvent(
    actor: Pick<Actor, "customerId" | "subject">,
    event: "auth.oidc.verified" | "auth.development.issued" | "auth.application.sign_out_requested",
    correlationId: string,
  ) {
    await this.db.auditEvent.create({
      data: {
        customerId: actor.customerId,
        actor: actor.subject,
        event,
        correlationId,
        detail: { actorKind: "human" },
      },
    });
  }
  private async authorizeGrantTarget(
    tx: Prisma.TransactionClient,
    actor: Actor,
    scope: Pick<Grant, "scopeType" | "scopeId">,
  ) {
    if (actor.roles.includes("system_admin")) return;
    if (!actor.roles.includes("pmo_admin")) throw new AccessAdministrationDenied();

    if (scope.scopeType === "project") {
      try {
        // Share the project lock with current readers while checking the PMO grant.
        const access = await authorizeFactProject(tx, actor, scope.scopeId, "read");
        if (access.canConfigure) return;
      } catch (error) {
        if (error instanceof ProjectFactError && error.code === "DENIED")
          throw new AccessAdministrationDenied();
        throw error;
      }
      throw new AccessAdministrationDenied();
    }

    // Keep the scope and the authorizing grant current through the mutation.
    const portfolios = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public."Portfolio"
      WHERE "customerId"=${actor.customerId}::uuid AND id=${scope.scopeId}::uuid
      FOR SHARE`;
    if (!portfolios.length) throw new AccessAdministrationDenied();
    const grants = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM public."AccessGrant"
      WHERE "customerId"=${actor.customerId}::uuid AND subject=${actor.subject}
        AND "scopeType"='portfolio' AND "scopeId"=${scope.scopeId}::uuid AND role='pmo_admin'
      FOR SHARE`;
    if (!grants.length) throw new AccessAdministrationDenied();
  }
  async setGrant(actor: Actor, grant: Grant, correlationId: string) {
    await this.db.$transaction(async (tx) => {
      await this.authorizeGrantTarget(tx, actor, grant);
      const exists =
        grant.scopeType === "project"
          ? await tx.project.findFirst({
              where: { customerId: actor.customerId, id: grant.scopeId },
            })
          : await tx.portfolio.findFirst({
              where: { customerId: actor.customerId, id: grant.scopeId },
            });
      if (!exists) throw new Error("Scope unavailable");
      const key = {
        customerId: actor.customerId,
        subject: grant.subject,
        scopeType: grant.scopeType,
        scopeId: grant.scopeId,
      };
      await tx.accessGrant.upsert({
        where: { customerId_subject_scopeType_scopeId: key },
        create: { ...key, role: grant.role },
        update: { role: grant.role },
      });
      await tx.auditEvent.create({
        data: {
          customerId: actor.customerId,
          actor: actor.subject,
          event: "access.granted",
          correlationId,
          detail: { ...grant, actorKind: "human" },
        },
      });
    });
  }
  async revokeGrant(
    actor: Actor,
    grant: Omit<Grant, "role">,
    correlationId: string,
  ) {
    await this.db.$transaction(async (tx) => {
      await this.authorizeGrantTarget(tx, actor, grant);
      await tx.accessGrant.deleteMany({
        where: { customerId: actor.customerId, ...grant },
      });
      await tx.auditEvent.create({
        data: {
          customerId: actor.customerId,
          actor: actor.subject,
          event: "access.revoked",
          correlationId,
          detail: { ...grant, actorKind: "human" },
        },
      });
    });
  }
  async listAudit(actor: Actor) {
    // Deprecated compatibility entry: retain the same scoped role boundary.
    return this.listAccessOperations(actor);
  }
  async listAccessOperations(actor: Actor): Promise<AccessOperation[]> {
    // Identity administration is an operational system-administrator function.
    // This role is scoped to the authenticated customer, not a project grant.
    if (!actor.roles.includes("system_admin"))
      throw new Error("Access operation history denied");
    const rows = await this.db.$queryRaw<(Omit<AccessOperation, "event"> & { event: string })[]>`
      SELECT id, event, actor, "occurredAt" FROM public."AuditEvent"
      WHERE "customerId"=${actor.customerId}::uuid AND event COLLATE "C" IN ('access.granted','access.revoked')
        AND (NOT (detail ? 'identityRetentionDeadlineMs') OR
          (detail->'identityRetentionDeadlineMs') > to_jsonb(extract(epoch FROM statement_timestamp()) * 1000))
      ORDER BY "occurredAt" DESC, id DESC LIMIT 30`;
    return rows.map((row) => {
      if (row.event !== "access.granted" && row.event !== "access.revoked")
        throw new Error("Invalid access operation");
      return { ...row, event: row.event };
    });
  }
  async listScheduledRetentionRuns(actor: Actor): Promise<ScheduledRetentionRuns> {
    if (!actor.roles.includes("system_admin"))
      throw new Error("Scheduled retention history denied");
    const rows = await this.db.$queryRaw<({ occurredAt: Date } & Record<string, unknown>)[]>`
      SELECT id, actor, event, "correlationId", "occurredAt",
        detail->>'jobId' AS "workerJobId",
        CASE event
          WHEN 'health.retention.purged' THEN jsonb_build_object(
            'redactedCount',detail->'redactedCount',
            'purgedAssessmentCount',detail->'purgedAssessmentCount',
            'purgedReceiptCount',detail->'purgedReceiptCount',
            'purgedPolicyAuditCount',detail->'purgedPolicyAuditCount',
            'purgedThresholdAuditCount',detail->'purgedThresholdAuditCount')
          WHEN 'ingestion.content.purged' THEN jsonb_build_object('redactedCount',detail->'redactedCount')
          WHEN 'project_update.content.retention_batch' THEN jsonb_build_object('purgedCount',detail->'purgedCount')
          WHEN 'project_report.content.purged' THEN jsonb_build_object('purgedCount',detail->'purgedCount')
          WHEN 'fact.evidence_statements.purged' THEN jsonb_build_object('purgedCount',detail->'purgedCount')
          WHEN 'ai.activity.retention_purged' THEN jsonb_build_object('purgedCount',detail->'purgedCount')
          WHEN 'identity.audit.retention_purged' THEN jsonb_build_object('purgedCount',detail->'purgedCount')
        END AS counts
      FROM public."AuditEvent"
      WHERE "customerId"=${actor.customerId}::uuid
        AND "occurredAt" BETWEEN (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - INTERVAL '30 days'
          AND (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')
        AND event IN ('health.retention.purged', 'ingestion.content.purged', 'project_update.content.retention_batch',
          'project_report.content.purged', 'fact.evidence_statements.purged', 'ai.activity.retention_purged',
          'identity.audit.retention_purged')
        AND detail->>'actorKind'='worker'
      ORDER BY "occurredAt" DESC, id DESC LIMIT 30`;
    return scheduledRetentionRunsSchema.parse(
      rows.map((row) => ({ ...row, occurredAt: row.occurredAt.toISOString() })),
    );
  }
  async ready() {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.db.$queryRaw`SELECT 1`.then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), 3000);
        }),
      ]);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }
  async heartbeat() {
    return (
      (await this.db.serviceHeartbeat.findUnique({ where: { id: "worker" } }))
        ?.occurredAt ?? null
    );
  }
}
export * from "./milestone-conflict-observation.js";
export * from "./scalar-conflict-observation.js";
export * from "./milestone-state-disagreement.js";
