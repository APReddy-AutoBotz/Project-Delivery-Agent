import type { PrismaClient, Prisma } from "./generated/prisma/client.js";
import { z } from "zod";
import {
  capturedReplyInterpreterMetadataSchema,
  replyProviderSelectionSchema,
  type Actor,
  type CapturedReplyInterpreter,
  type ReplyProviderSelectionCommand,
  type ReplyProviderSelectionView,
} from "@pdaa/domain";

const event = "ai.reply_provider.selected";
const selectionAuditSchema = replyProviderSelectionSchema.extend({ actorKind: z.literal("human").optional() });
const lockKey = (customerId: string) => "reply-provider-selection:" + customerId;

export class DatabaseReplyProviderSelection {
  private readonly customerId: string;
  constructor(
    private readonly db: PrismaClient,
    customerId: string,
    private readonly approved: ReadonlyMap<string, CapturedReplyInterpreter>,
  ) {
    this.customerId = customerId.toLowerCase();
  }

  private async readSelection(tx: Pick<Prisma.TransactionClient, "$queryRaw">) {
    const [latest] = await tx.$queryRaw<{ detail: unknown }[]>`
      SELECT detail FROM public."AuditEvent"
      WHERE "customerId" = ${this.customerId}::uuid AND event = ${event}
      ORDER BY (detail->>'revision')::bigint DESC
      LIMIT 1
    `;
    return latest ? selectionAuditSchema.parse(latest.detail) : { providerId: null, revision: 0 };
  }

  private view({ providerId, revision }: Omit<ReplyProviderSelectionView, "approvedProviderIds">): ReplyProviderSelectionView {
    return {
      approvedProviderIds: [...this.approved.keys()],
      providerId: providerId && this.approved.has(providerId) ? providerId : null,
      revision,
    };
  }

  async read() {
    return this.view(await this.readSelection(this.db));
  }

  async resolve(customerId: string, tx?: Pick<Prisma.TransactionClient, "$queryRaw">) {
    if (customerId.toLowerCase() !== this.customerId) return undefined;
    // Dispatch and audit use the same lock as configuration changes.
    if (tx) await tx.$queryRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${lockKey(this.customerId)},0)) IS NULL AS locked`;
    const { providerId, revision } = await this.readSelection(tx ?? this.db);
    const interpreter = providerId === null ? undefined : this.approved.get(providerId);
    return { providerId, interpreter, revision };
  }

  async recordCheck(actor: Actor, selection: { providerId: string; revision: number },
    outcome: "STARTED" | "AVAILABLE" | "UNAVAILABLE", correlationId: string) {
    const interpreter = this.approved.get(selection.providerId);
    if (actor.customerId.toLowerCase() !== this.customerId || !actor.roles.includes("system_admin") || !interpreter)
      throw new Error("Reply provider check audit denied");
    const metadata = capturedReplyInterpreterMetadataSchema.parse(interpreter.metadata);
    const checkEvent = outcome === "STARTED" ? "ai.reply_provider.check_started" : "ai.reply_provider.checked";
    const detail = { providerId: selection.providerId, revision: selection.revision, ...metadata,
      actorKind: "human", actionKind: "ai_assisted", purpose: "REPLY_PROVIDER_CHECK", sourceIds: [], outcome };
    await this.db.$transaction((tx) => tx.$executeRaw`
      INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),${this.customerId}::uuid,${actor.subject},${checkEvent},${correlationId},
        ${JSON.stringify(detail)}::jsonb,date_trunc('milliseconds',clock_timestamp()) AT TIME ZONE 'UTC')`);
  }

  async choose(actor: Actor, command: ReplyProviderSelectionCommand, correlationId: string) {
    if (actor.customerId.toLowerCase() !== this.customerId || !actor.roles.includes("system_admin"))
      return { state: "DENIED" } as const;
    if (command.providerId !== null && !this.approved.has(command.providerId))
      return { state: "UNAPPROVED" } as const;
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey(this.customerId)},0)) IS NULL AS locked`;
      const current = await this.readSelection(tx);
      if (current.revision !== command.expectedRevision) return { state: "STALE" } as const;
      if (current.providerId === command.providerId)
        return { state: "SELECTED", selection: this.view(current) } as const;
      const detail = { providerId: command.providerId, revision: current.revision + 1, actorKind: "human" };
      await tx.auditEvent.create({ data: {
        customerId: this.customerId, actor: actor.subject, event, correlationId, detail,
      } });
      return { state: "SELECTED", selection: this.view(detail) } as const;
    }, { isolationLevel: "ReadCommitted" });
  }
}
