import {
  outboundActions, outboundConnectors, outboundShadowCommandSchema, outboundShadowPolicySchema,
  type Actor, type OutboundAction,
} from "@pdaa/domain";
import { outboundShadowed } from "@pdaa/platform";
import type { Prisma, PrismaClient } from "./generated/prisma/client.js";

const event = "outbound.shadow.changed";
type Reader = Pick<Prisma.TransactionClient, "$queryRaw">;

export class DatabaseOutboundShadow {
  private readonly customerId: string;

  constructor(private readonly db: PrismaClient, customerId: string) {
    this.customerId = customerId.toLowerCase();
  }

  private async current(tx: Reader) {
    const [entry] = await tx.$queryRaw<{ detail: unknown }[]>`
      SELECT detail FROM public."AuditEvent"
      WHERE "customerId" = ${this.customerId}::uuid AND event = ${event}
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

  async blocks(tx: Reader, customerId: string, action: OutboundAction) {
    if (customerId.toLowerCase() !== this.customerId) return true;
    const key = "outbound-shadow:" + this.customerId;
    // Dispatch transactions use Read Committed so the read after acquiring the
    // shared lock sees any administrator change that committed while waiting.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key},0)) IS NULL AS locked`;
    const policy = await this.current(tx);
    return outboundShadowed({
      SHADOW_MODE: policy.global ? "true" : "false",
      PDAA_SHADOW_CONNECTORS: policy.connectors,
      PDAA_SHADOW_ACTIONS: policy.actions,
    }, action);
  }

  async save(actor: Actor, input: unknown, correlationId: string) {
    if (actor.customerId.toLowerCase() !== this.customerId || !actor.roles.includes("system_admin"))
      return { state: "DENIED" } as const;
    const command = outboundShadowCommandSchema.parse(input);
    return this.db.$transaction(async (tx) => {
      const key = "outbound-shadow:" + this.customerId;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key},0)) IS NULL AS locked`;
      const current = await this.current(tx);
      if (current.revision !== command.expectedRevision) return { state: "STALE" } as const;
      const connectors = outboundConnectors.filter((value) => command.connectors.includes(value));
      const actions = outboundActions.filter((value) => command.actions.includes(value));
      if (current.global === command.global &&
          current.connectors.join() === connectors.join() && current.actions.join() === actions.join())
        return { state: "SAVED", policy: current } as const;
      const detail = { global: command.global, connectors, actions, revision: current.revision + 1 };
      await tx.auditEvent.create({ data: {
        customerId: this.customerId, event, actor: actor.subject, correlationId, detail,
      } });
      return { state: "SAVED", policy: detail } as const;
    }, { isolationLevel: "ReadCommitted" });
  }
}
