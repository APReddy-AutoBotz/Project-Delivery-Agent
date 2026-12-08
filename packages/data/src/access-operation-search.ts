import { z } from "zod";
import { accessOperationPositionSchema, accessOperationSearchFiltersSchema, recordedWallTimeSchema,
  type AccessOperationSearchRepository, type AccessOperationSearchFilters, type AccessOperationPosition,
  type AccessOperation, type Actor } from "@pdaa/domain";
import type { PrismaClient as Database } from "./generated/prisma/client.js";
import { sharedAccessOperationAdmission, type AccessOperationAdmission } from "./access-operation-admission.js";

const rowSchema = z.strictObject({ id: z.uuid(), actor: z.string().min(1).max(512),
  event: z.enum(["access.granted", "access.revoked"]), occurredAt: recordedWallTimeSchema });

function isConfirmedPostgresCancellation(error: unknown): boolean {
  const value = error as { code?: unknown; meta?: {
    driverAdapterError?: { cause?: { kind?: unknown; code?: unknown; originalCode?: unknown } };
  } } | null;
  const cause = value?.meta?.driverAdapterError?.cause;
  return value?.code === "P2010" && cause?.kind === "postgres" &&
    cause.code === cause.originalCode && (cause.code === "57014" || cause.code === "55P03");
}

// Not wired into the application: native concurrency, index and migration
// verification, operational monitoring and process-recovery tests remain gates.
export class DatabaseAccessOperationSearchRepository implements AccessOperationSearchRepository {
  constructor(private readonly db: Database, private readonly admission: AccessOperationAdmission = sharedAccessOperationAdmission) {}

  async search(actor: Actor, input: AccessOperationSearchFilters, after: AccessOperationPosition | null): Promise<AccessOperation[]> {
    if (!actor.roles.includes("system_admin")) throw new Error("Access operation search denied");
    try {
      const customerId = z.uuid().parse(actor.customerId), filters = accessOperationSearchFiltersSchema.parse(input);
      const position = after === null ? null : accessOperationPositionSchema.parse(after);
      if (position && (position.occurredAt < filters.from || position.occurredAt >= filters.until)) throw new Error();
      const lease = this.admission.acquire();
      if (!lease) throw new Error();
      let releasePermit = false;
      let result: unknown[] | null;
      try {
        result = await this.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL statement_timeout='3s'");
        await tx.$executeRawUnsafe("SET LOCAL lock_timeout='2s'");
        await tx.$executeRawUnsafe("SET LOCAL idle_in_transaction_session_timeout='5s'");
        // Two-int advisory keys occupy a separate PostgreSQL lock space from
        // this application's existing bigint locks. Keep these namespaces stable.
        const tenant = await tx.$queryRawUnsafe<{ locked: boolean }[]>(
          'SELECT pg_catalog.pg_try_advisory_xact_lock(1346650450,pg_catalog.hashtext($1::text)) AS locked', customerId.toLowerCase());
        if (tenant.length !== 1 || typeof tenant[0]?.locked !== "boolean") throw new Error();
        if (!tenant[0].locked) return null;
        let granted = false;
        for (let slot = 0; slot < 4; slot++) {
          const attempt = await tx.$queryRawUnsafe<{ locked: boolean }[]>(
            'SELECT pg_catalog.pg_try_advisory_xact_lock(1346650451,$1::integer) AS locked', slot);
          if (attempt.length !== 1 || typeof attempt[0]?.locked !== "boolean") throw new Error();
          if (attempt[0].locked) { granted = true; break; }
        }
        if (!granted) return null;
        const parameters = [customerId, filters.from.slice(0, -1), filters.until.slice(0, -1), filters.action ?? null];
        const bind = (value: string) => `$${parameters.push(value)}`;
        const actorParameter = filters.actor === undefined ? null : bind(filters.actor);
        // The digest narrows the index scan. Exact comparison still determines matches.
        const actorPredicate = actorParameter === null ? "" : `
             AND pg_catalog.md5(actor) COLLATE "C" = pg_catalog.md5(${actorParameter}::text) COLLATE "C"
             AND actor COLLATE "C" = ${actorParameter}::text COLLATE "C"`;
        const cursorPredicate = position === null ? "" : `
             AND ("occurredAt",id) < (${bind(position.occurredAt.slice(0, -1))}::timestamp,${bind(position.id)}::uuid)`;
        // Each allowed action contributes at most one lookahead page. Keeping
        // optional actor and keyset predicates out of OR clauses lets generic
        // prepared plans use them as index conditions when supplied.
        return tx.$queryRawUnsafe<unknown[]>(
          `SELECT page.id, page.actor, page.event,
             to_char(page."occurredAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt"
           FROM (VALUES ('access.granted'),('access.revoked')) AS selected(event)
           CROSS JOIN LATERAL (
             SELECT id, actor, event, "occurredAt"
             FROM public."AuditEvent"
             WHERE "customerId"=$1::uuid AND event COLLATE "C" IN ('access.granted','access.revoked')
               AND event COLLATE "C" = selected.event COLLATE "C"
               AND "occurredAt">=$2::timestamp AND "occurredAt"<$3::timestamp${actorPredicate}${cursorPredicate}
             ORDER BY "occurredAt" DESC, id DESC LIMIT 31
           ) AS page
           WHERE $4::text IS NULL OR selected.event COLLATE "C" = $4::text COLLATE "C"
           ORDER BY page."occurredAt" DESC, page.id DESC LIMIT 31`,
          ...parameters,
        );
        }, { isolationLevel: "ReadCommitted", maxWait: 2000, timeout: 6000 });
        releasePermit = true;
      } catch (error) {
        // PostgreSQL returned a cancellation or lock timeout for the owned
        // transaction. A lost connection or client timeout stays uncertain.
        releasePermit = isConfirmedPostgresCancellation(error);
        throw error;
      } finally {
        if (releasePermit) lease.complete();
        else lease.poison();
      }
      if (result === null) throw new Error();
      const rows = z.array(rowSchema).max(31).parse(result);
      const seen = new Set<string>();
      let previous = position;
      for (const row of rows) {
        const id = row.id.toLowerCase();
        if ((filters.actor !== undefined && row.actor !== filters.actor) ||
          (filters.action !== undefined && row.event !== filters.action) ||
          row.occurredAt < filters.from || row.occurredAt >= filters.until || seen.has(id) ||
          (previous && (row.occurredAt > previous.occurredAt ||
            (row.occurredAt === previous.occurredAt && id >= previous.id.toLowerCase())))) throw new Error();
        seen.add(id); previous = { occurredAt: row.occurredAt, id };
      }
      return rows.map((row) => ({ ...row, occurredAt: new Date(row.occurredAt) }));
    } catch { throw new Error("Access operation search unavailable"); }
  }
}
