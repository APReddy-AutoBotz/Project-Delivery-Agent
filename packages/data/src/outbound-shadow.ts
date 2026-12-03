import {
  outboundActions, outboundConnectors, outboundShadowCommandSchema, outboundShadowPolicySchema,
  projectFactIdSchema, ProjectFactError, type Actor, type OutboundAction,
  type OutboundShadowCommand, type OutboundShadowPolicy,
} from "@pdaa/domain";
import { outboundShadowed } from "@pdaa/platform";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";
import { authorizeFactProject } from "./fact-authorization.js";

const event = "outbound.shadow.changed";
const projectEvent = "outbound.project_shadow.changed";
type Reader = Pick<Prisma.TransactionClient, "$queryRaw">;

export class DatabaseOutboundShadow {
  private readonly customerId: string;

  constructor(private readonly db: PrismaClient, customerId: string) {
    this.customerId = customerId.toLowerCase();
  }

  private async current(tx: Reader, projectId: string | null = null) {
    const [entry] = await tx.$queryRaw<{ detail: unknown }[]>`
      SELECT detail - 'projectId' AS detail FROM public."AuditEvent"
      WHERE "customerId" = ${this.customerId}::uuid AND event = ${projectId ? projectEvent : event}
        AND (detail->>'projectId') IS NOT DISTINCT FROM ${projectId}::text
      ORDER BY (detail->>'revision')::bigint DESC
      LIMIT 1
    `;
    return outboundShadowPolicySchema.parse(entry
      ? entry.detail
      : { global: false, connectors: [], actions: [], revision: 0 });
  }

  read() {
    return this.current(this.db);
  }

  async blocks(tx: Reader, customerId: string, projectId: string, action: OutboundAction) {
    if (customerId.toLowerCase() !== this.customerId) return true;
    const key = "outbound-shadow:" + this.customerId;
    // Dispatch transactions use Read Committed so the read after acquiring the
    // shared lock sees any administrator change that committed while waiting.
    const [database] = await tx.$queryRaw<{ quarantined: boolean }[]>`
      SELECT pg_advisory_xact_lock_shared(hashtextextended(${key},0)) IS NULL AS locked,
        COALESCE(pg_catalog.shobj_description(
          (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()),
          'pg_database'
        ), '') LIKE 'pdaa.restore.quarantine.%' AS quarantined
    `;
    if (database?.quarantined !== false) return true;
    const blocksAction = (policy: OutboundShadowPolicy) => outboundShadowed({
      SHADOW_MODE: policy.global ? "true" : "false",
      PDAA_SHADOW_CONNECTORS: policy.connectors,
      PDAA_SHADOW_ACTIONS: policy.actions,
    }, action);
    // Both callers already hold the project row lock before taking the tenant lock.
    return blocksAction(await this.current(tx)) || blocksAction(await this.current(tx, projectId));
  }

  async save(actor: Actor, input: unknown, correlationId: string) {
    if (actor.customerId.toLowerCase() !== this.customerId || !actor.roles.includes("system_admin"))
      return { state: "DENIED" } as const;
    const command = outboundShadowCommandSchema.parse(input);
    return this.db.$transaction(async (tx) => {
      const key = "outbound-shadow:" + this.customerId;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0)) IS NULL AS locked`;
      return this.saveRevision(tx, actor, command, correlationId);
    }, { isolationLevel: "ReadCommitted" });
  }

  async readProject(actor: Actor, value: string) {
    const projectId = projectFactIdSchema.parse(value).toLowerCase();
    return this.db.$transaction(async (tx) => {
      if (!await this.projectAllowed(tx, actor, projectId, false)) return null;
      return { policy: await this.current(tx, projectId), installation: await this.current(tx) };
    }, { isolationLevel: "ReadCommitted" });
  }

  async saveProject(actor: Actor, value: string, input: unknown, correlationId: string) {
    const projectId = projectFactIdSchema.parse(value).toLowerCase();
    const command = outboundShadowCommandSchema.parse(input);
    return this.db.$transaction(async (tx) => {
      if (!await this.projectAllowed(tx, actor, projectId, true)) return { state: "DENIED" } as const;
      const result = await this.saveRevision(tx, actor, command, correlationId, projectId);
      return result.state === "SAVED" ? { ...result, installation: await this.current(tx) } : result;
    }, { isolationLevel: "ReadCommitted" });
  }

  private async projectAllowed(tx: Prisma.TransactionClient, actor: Actor, projectId: string, write: boolean) {
    if (actor.customerId.toLowerCase() !== this.customerId || !actor.roles.includes("pmo_admin")) return false;
    try {
      return (await authorizeFactProject(tx, actor, projectId, write ? "access" : "read")).canConfigure;
    } catch (error) {
      if (error instanceof ProjectFactError && error.code === "DENIED") return false;
      throw error;
    }
  }

  private async saveRevision(tx: Prisma.TransactionClient, actor: Actor, command: OutboundShadowCommand,
    correlationId: string, projectId?: string) {
    const current = await this.current(tx, projectId);
    if (current.revision !== command.expectedRevision) return { state: "STALE" } as const;
    const connectors = outboundConnectors.filter((value) => command.connectors.includes(value));
    const actions = outboundActions.filter((value) => command.actions.includes(value));
    if (current.global === command.global &&
        current.connectors.join() === connectors.join() && current.actions.join() === actions.join())
      return { state: "SAVED", policy: current } as const;
    const policy = { global: command.global, connectors, actions, revision: current.revision + 1 };
    await tx.auditEvent.create({ data: {
      customerId: this.customerId, event: projectId ? projectEvent : event, actor: actor.subject, correlationId,
      detail: projectId ? { ...policy, projectId } : policy,
    } });
    return { state: "SAVED", policy } as const;
  }
}
