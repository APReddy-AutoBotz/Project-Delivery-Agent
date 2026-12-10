import { expect, it, vi } from "vitest";
import { DatabaseProjectRepository } from "../packages/data/src/index.js";
import type { Actor } from "../packages/domain/src/index.js";

const actor: Actor = { customerId: "10000000-0000-4000-8000-000000000001", subject: "operator", roles: ["system_admin"] };

it("applies the customer and event filters before limiting the operation projection", async () => {
  const queryRaw = vi.fn(async (_query: TemplateStringsArray, ..._parameters: unknown[]) => [{
    id: "50000000-0000-4000-8000-000000000001", event: "access.granted",
    actor: "synthetic", occurredAt: new Date("2026-09-06T00:00:00.000Z"),
  }]);
  const repository = new DatabaseProjectRepository({ $queryRaw: queryRaw } as never);
  expect(await repository.listAccessOperations(actor)).toHaveLength(1);
  const [query, customerId] = queryRaw.mock.calls[0]!;
  expect(customerId).toBe(actor.customerId);
  const sql = query.join("?");
  expect(sql).toContain("IN ('access.granted','access.revoked')");
  expect(sql).toContain("detail->'identityRetentionDeadlineMs'");
  expect(sql).toContain('ORDER BY "occurredAt" DESC, id DESC LIMIT 30');
  expect(await repository.listAudit(actor)).toHaveLength(1);
  expect(queryRaw).toHaveBeenCalledTimes(2);
});

it("rejects unsupported roles and unexpected event kinds", async () => {
  const queryRaw = vi.fn(async () => [{ id: "id", event: "health.assessed", actor: "synthetic", occurredAt: new Date() }]);
  const repository = new DatabaseProjectRepository({ $queryRaw: queryRaw } as never);
  await expect(repository.listAccessOperations({ ...actor, roles: ["pmo_admin"] })).rejects.toThrow();
  await expect(repository.listAudit({ ...actor, roles: ["pmo_admin"] })).rejects.toThrow();
  expect(queryRaw).not.toHaveBeenCalled();
  await expect(repository.listAccessOperations(actor)).rejects.toThrow();
});
