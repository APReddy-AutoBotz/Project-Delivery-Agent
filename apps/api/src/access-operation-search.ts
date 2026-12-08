import { BadRequestException, HttpException, ServiceUnavailableException } from "@nestjs/common";
import {
  accessOperationSearchPageSchema, accessOperationSearchRequestSchema, readAccessOperationSearchRows,
  type AccessOperationPosition, type AccessOperationSearchRepository, type Actor,
} from "@pdaa/domain";
import { operationalLog } from "@pdaa/platform";
import { AccessOperationCursorCodec } from "./access-operation-cursor.js";

export { recordedWallTimeSchema, accessOperationSearchFiltersSchema, accessOperationPositionSchema,
  type AccessOperationSearchFilters, type AccessOperationPosition } from "@pdaa/domain";

export class AccessOperationSearch {
  private readonly cursors: AccessOperationCursorCodec;
  private windowStart = -Infinity;
  private admitted = 0;

  constructor(private readonly repository: AccessOperationSearchRepository, configuredEncryptionKey: string) {
    // Deployment configuration accepts equivalent Base64 spellings. The
    // cursor codec requires a canonical spelling of those same key bytes.
    const canonicalKey = Buffer.from(configuredEncryptionKey, "base64").toString("base64");
    this.cursors = new AccessOperationCursorCodec(canonicalKey);
  }

  async page(actor: Actor, body: unknown, correlationId: string) {
    // One instance for the route on each API process. Bound total admitted
    // attempts, including invalid cursors, before running cursor cryptography.
    const now = performance.now();
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.admitted = 0;
    }
    if (this.admitted >= 4) throw new HttpException("Too many requests", 429);
    this.admitted++;

    const parsed = accessOperationSearchRequestSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid request");
    const { filters, cursor } = parsed.data;
    const context = { customerId: actor.customerId, subject: actor.subject };
    let after: AccessOperationPosition | null = null;
    try {
      this.cursors.assertCanIssue(context, filters);
      if (cursor !== undefined) after = this.cursors.open(cursor, context, filters).position;
    } catch {
      throw new BadRequestException("Invalid request");
    }

    try {
      const rows = await this.repository.search(actor, filters, after);
      const validated = readAccessOperationSearchRows(rows.map(({ occurredAt, ...row }) => ({
        ...row, occurredAt: occurredAt.toISOString(),
      })), filters, after);
      const entries = validated.slice(0, 30);
      const nextPosition = entries[29];
      let nextCursor = null;
      if (validated.length === 31 && nextPosition) {
        const { id, occurredAt } = nextPosition;
        nextCursor = cursor === undefined
          ? this.cursors.issue(context, filters, { id, occurredAt })
          : this.cursors.advance(cursor, context, filters, { id, occurredAt });
      }
      const page = accessOperationSearchPageSchema.parse({ entries, nextCursor });
      if (nextCursor !== null) operationalLog("audit.access_search.cursor_issued", { correlationId });
      return page;
    } catch {
      operationalLog("audit.access_search.unavailable", { correlationId });
      throw new ServiceUnavailableException("Access operation search unavailable");
    }
  }
}
