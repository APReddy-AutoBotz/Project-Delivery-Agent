import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import {
  createDatabase,
  DatabaseProjectRepository,
  DatabaseWorkerHeartbeatRepository,
  DatabaseAccessOperationSearchRepository,
  createAccessOperationAdmission,
} from "../packages/data/dist/index.js";
import {
  loadConfig,
  IdentityService,
  assertSyntheticDatabaseUrl,
} from "../packages/platform/dist/index.js";
import { createApp } from "../apps/api/dist/app.js";
import type { Actor, Grant } from "../packages/domain/src/index.js";
import { jiraCommentDecisionEvent } from "../packages/domain/src/jira-comment-review.js";
import { verifyAccessOperationProcessRecovery } from "../scripts/acceptance/access-operation-search-recovery.mjs";

const url = process.env.PDAA_DATABASE_URL!;
const target = assertSyntheticDatabaseUrl(url ?? "");
if (!/^\/pdaa_test_[0-9]+$/.test(target.pathname) ||
    process.env.NODE_ENV === "production" || process.env.DATA_MODE !== "synthetic")
  throw new Error("Integration tests require a local, non-production synthetic pdaa_test database");
const db = createDatabase(url);
const repository = new DatabaseProjectRepository(db);
const customerId = process.env.CUSTOMER_ID!;
const atlas = "30000000-0000-4000-8000-000000000001";
const draco = "30000000-0000-4000-8000-000000000002";
const operator: Actor = {
  subject: "operator",
  roles: ["system_admin"],
  customerId,
};
const manager: Actor = {
  subject: "pm-atlas",
  roles: ["project_manager"],
  customerId,
};
const grant: Grant = {
  subject: "pm-atlas",
  scopeType: "project",
  scopeId: draco,
  role: "contributor",
};
const config = loadConfig(process.env);
const identity = new IdentityService(config);
let app: Awaited<ReturnType<typeof createApp>>["app"];
let base: string;
let pmToken: string;
let opToken: string;
beforeAll(async () => {
  ({ app } = await createApp(config, repository));
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
  pmToken = await identity.developmentToken("pm-atlas");
  opToken = await identity.developmentToken("operator");
});
afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});
const api = (path: string, token?: string, method = "GET", body?: unknown) =>
  fetch(base + "/api" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

describe("Real database and HTTP foundation boundaries", () => {
  it("records verified sign-in and sign-out requests and keeps reads and denials out of the ledger", async () => {
    const development = await api("/auth/development", undefined, "POST", { persona: "pm-atlas" });
    expect(development.status).toBe(200);
    const assertRecorded = async (response: Response, actor: string, event: string) => {
      const correlationId = response.headers.get("x-request-id");
      expect(correlationId).toMatch(/^[a-f0-9-]{36}$/);
      const rows = await db.auditEvent.findMany({
        where: { correlationId: correlationId! },
        select: { customerId: true, actor: true, event: true, detail: true },
      });
      expect(rows).toEqual([{ customerId, actor, event, detail: { actorKind: "human" } }]);
    };
    await assertRecorded(development, "pm-atlas", "auth.development.issued");
    const developmentSignOut = await api("/auth/sign-out", pmToken, "POST");
    expect(developmentSignOut.status).toBe(204);
    await assertRecorded(developmentSignOut, "pm-atlas", "auth.application.sign_out_requested");

    const issuer = "https://sign-in.audit.example.test";
    const oidc = loadConfig({
      ...process.env,
      AUTH_MODE: "oidc",
      OIDC_ISSUER: issuer,
      OIDC_JWKS_URI: issuer + "/keys",
      OIDC_AUDIENCE: "pdaa-audit-api",
      OIDC_CLIENT_ID: "pdaa-audit-web",
    });
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const oidcApp = (await createApp(oidc, repository, new IdentityService(oidc, async () => publicKey))).app;
    try {
      await oidcApp.listen(0, "127.0.0.1");
      const origin = await oidcApp.getUrl();
      const subject = "synthetic-sign-in-audit";
      const token = await new SignJWT({ email: "private-fixture@example.test" })
        .setProtectedHeader({ alg: "RS256" })
        .setSubject(subject)
        .setIssuer(issuer)
        .setAudience("pdaa-audit-api")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      const call = (path: string, method: string, credential: string) =>
        fetch(origin + path, { method, headers: { Authorization: "Bearer " + credential } });
      const accepted = await call("/api/auth/session", "POST", token);
      expect(accepted.status).toBe(204);
      await assertRecorded(accepted, subject, "auth.oidc.verified");
      const refresh = await call("/api/me", "GET", token);
      expect(refresh.status).toBe(200);
      const denied = await call("/api/auth/session", "POST", "invalid-fixture-bearer");
      expect(denied.status).toBe(401);
      const signOut = await call("/api/auth/sign-out", "POST", token);
      expect(signOut.status).toBe(204);
      await assertRecorded(signOut, subject, "auth.application.sign_out_requested");
      const deniedSignOut = await call("/api/auth/sign-out", "POST", "invalid-fixture-bearer");
      expect(deniedSignOut.status).toBe(401);
      for (const response of [refresh, denied, deniedSignOut]) {
        const correlationId = response.headers.get("x-request-id");
        expect(correlationId).toMatch(/^[a-f0-9-]{36}$/);
        expect(await db.auditEvent.count({ where: { correlationId: correlationId! } })).toBe(0);
      }
      const unavailable = vi.spyOn(repository, "recordSignIn").mockRejectedValue(new Error("private-audit-storage-fixture"));
      try {
        const failedOidc = await call("/api/auth/session", "POST", token);
        const failedDevelopment = await api("/auth/development", undefined, "POST", { persona: "pm-atlas" });
        for (const response of [failedOidc, failedDevelopment]) {
          expect(response.status).toBe(503);
          expect(await response.json()).toEqual({ statusCode: 503, message: "Service unavailable" });
        }
      } finally {
        unavailable.mockRestore();
      }
      const failedSignOutAudit = vi.spyOn(repository, "recordSignOut").mockRejectedValue(new Error("private-sign-out-storage-fixture"));
      const logs = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const failed = await call("/api/auth/sign-out", "POST", token);
        expect(failed.status).toBe(503);
        expect(await failed.json()).toEqual({ statusCode: 503, message: "Service unavailable" });
        expect(logs.mock.calls.map(([entry]) => JSON.parse(entry))).toContainEqual({
          timestamp: expect.any(String),
          event: "auth.application.sign_out_audit_unavailable",
          correlationId: failed.headers.get("x-request-id"),
        });
        expect(JSON.stringify(logs.mock.calls)).not.toContain("private-sign-out-storage-fixture");
      } finally {
        logs.mockRestore();
        failedSignOutAudit.mockRestore();
      }
    } finally {
      await oidcApp.close();
    }
  });

  it("bounds cooperating search transactions with real advisory locks", async () => {
    const customer = randomUUID();
    await db.customer.create({ data: { id: customer, name: "Synthetic search admission" } });
    const principal: Actor = { subject: "operator", roles: ["system_admin"], customerId: customer };
    const filters = { from: "2026-10-01T00:00:00.000Z", until: "2026-10-02T00:00:00.000Z" };
    const observations: { sql: string; args: unknown[]; result: unknown }[] = [], holderPids: number[] = [], searchPids: number[] = [];
    const roleBound = new DatabaseAccessOperationSearchRepository({
      $transaction: (fn: (tx: unknown) => unknown, options: unknown) => db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
        const [identity] = await tx.$queryRaw<{ pid: number; role: string }[]>`SELECT pg_backend_pid()::int AS pid, current_user AS role`;
        expect(identity?.role).toBe("pdaa_api"); searchPids.push(identity!.pid);
        return fn({
          $executeRawUnsafe: tx.$executeRawUnsafe.bind(tx),
          $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
            const result = await tx.$queryRawUnsafe(sql, ...args); observations.push({ sql, args, result }); return result;
          },
        });
      }, options as never),
    } as unknown as typeof db, createAccessOperationAdmission());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const holders = Array.from({ length: 4 }, (_, slot) => {
      let ready!: () => void;
      const started = new Promise<void>((resolve) => { ready = resolve; });
      const running = db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
        const [result] = await tx.$queryRaw<{ locked: boolean; pid: number; role: string }[]>`
          SELECT pg_catalog.pg_try_advisory_xact_lock(1346650451,${slot}::integer) AS locked,
            pg_backend_pid()::int AS pid, current_user AS role`;
        expect(result?.role).toBe("pdaa_api"); expect(result?.locked).toBe(true); holderPids.push(result!.pid); ready(); await gate;
      }, { maxWait: 5000, timeout: 15000 });
      return { running, started: Promise.race([started, running.then(() => { throw new Error("holder ended early"); })]) };
    });
    try {
      await Promise.all(holders.map((holder) => holder.started));
      await expect(roleBound.search(principal, filters, null)).rejects.toThrow("Access operation search unavailable");
      expect(new Set(holderPids).size).toBe(4); expect(searchPids).toHaveLength(1);
      expect(holderPids).not.toContain(searchPids[0]);
      expect(observations).toHaveLength(5);
      expect(observations.map((entry) => entry.result)).toEqual([[{ locked: true }], ...Array(4).fill([{ locked: false }])]);
      expect(observations.map((entry) => entry.args)).toEqual([[customer], [0], [1], [2], [3]]);
      expect(observations.every((entry) => entry.sql.includes("pg_try_advisory_xact_lock"))).toBe(true);
    } finally {
      release();
      const settled = await Promise.allSettled(holders.map((holder) => holder.running));
      for (const result of settled) if (result.status === "rejected") throw result.reason;
    }
    await expect(roleBound.search(principal, filters, null)).resolves.toEqual([]);
  }, 30000);
  it("releases permits after PostgreSQL statement cancellation and lock timeout", async () => {
    const customer = randomUUID();
    await db.customer.create({ data: { id: customer, name: "Synthetic access cancellation" } });
    const audit = await db.auditEvent.create({ data: { customerId: customer, actor: "synthetic-actor",
      event: "access.granted", correlationId: "synthetic", detail: {}, occurredAt: new Date("2026-10-15T12:00:00.000Z") } });
    const admission = createAccessOperationAdmission();
    let sleepBeforeRead = true;
    let lastPid: number;
    const roleBound = new DatabaseAccessOperationSearchRepository({
      $transaction: (operation: (tx: unknown) => unknown, options: unknown) => db.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL ROLE pdaa_api`;
        const [connection] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        lastPid = connection!.pid;
        return operation({
          $executeRawUnsafe: tx.$executeRawUnsafe.bind(tx),
          $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
            if (sleepBeforeRead && sql.includes("CROSS JOIN LATERAL"))
              await tx.$queryRaw`SELECT 1::int FROM pg_catalog.pg_sleep(8)`;
            return tx.$queryRawUnsafe(sql, ...args);
          },
        });
      }, options as never),
    } as unknown as typeof db, admission);
    const principal: Actor = { subject: "operator", roles: ["system_admin"], customerId: customer };
    const filters = { from: "2026-10-15T00:00:00.000Z", until: "2026-10-16T00:00:00.000Z" };
    const expectReleased = async () => {
      await expect(roleBound.search(principal, filters, null)).rejects.toThrow("Access operation search unavailable");
      expect(admission.status()).toEqual({ used: 0, poisoned: 0, limit: 4 });
      const locks = await db.$queryRaw`SELECT classid FROM pg_locks
        WHERE pid=${lastPid!}::integer AND locktype='advisory' AND classid IN (1346650450, 1346650451)`;
      expect(locks).toEqual([]);
    };
    await expectReleased();
    sleepBeforeRead = false;
    await db.$transaction(async (blocker) => {
      await blocker.$executeRaw`LOCK TABLE public."AuditEvent" IN ACCESS EXCLUSIVE MODE`;
      await expectReleased();
    }, { timeout: 10000 });
    const recovered = await roleBound.search(principal, filters, null);
    expect(recovered.map((row) => row.id)).toEqual([audit.id]);
  }, 30000);
  it("releases PostgreSQL slots when a search backend is terminated across processes", async () => {
    await verifyAccessOperationProcessRecovery(url);
  }, 35000);
  it("searches access operations with role-switched, non-UTC recorded-wall-time keysets", async () => {
    const customer = randomUUID(), other = randomUUID();
    await db.customer.createMany({ data: [{ id: customer, name: "Synthetic search A" }, { id: other, name: "Synthetic search B" }] });
    const tied = new Date("2026-10-15T10:11:12.123Z");
    const rows = Array.from({ length: 35 }, () => ({ id: randomUUID(), customerId: customer, actor: "Case Sensitive",
      event: "access.granted", correlationId: "synthetic", detail: {}, occurredAt: tied }));
    const otherId = randomUUID(), fromId = randomUUID(), beforeUntilId = randomUUID();
    await db.auditEvent.createMany({ data: [...rows,
      { ...rows[0]!, id: otherId, customerId: other },
      { ...rows[0]!, id: randomUUID(), actor: "case sensitive" },
      { ...rows[0]!, id: randomUUID(), event: "access.revoked" },
      { ...rows[0]!, id: randomUUID(), event: "health.assessed" },
      { ...rows[0]!, id: randomUUID(), occurredAt: new Date("2026-10-16T00:00:00.000Z") },
      { ...rows[0]!, id: fromId, actor: "boundary", occurredAt: new Date("2026-10-15T00:00:00.000Z") },
      { ...rows[0]!, id: beforeUntilId, actor: "boundary", occurredAt: new Date("2026-10-15T23:59:59.999Z") },
      { ...rows[0]!, id: randomUUID(), actor: "boundary", occurredAt: new Date("2026-10-16T00:00:00.000Z") },
    ] });
    const [stored] = await db.$queryRaw<{ wall: string }[]>`SELECT to_char("occurredAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS wall
      FROM public."AuditEvent" WHERE id=${rows[0]!.id}::uuid`;
    expect(stored?.wall).toBe("2026-10-15T10:11:12.123Z");
    const principal: Actor = { subject: "operator", roles: ["system_admin"], customerId: customer };
    const filtered = { actor: "Case Sensitive", action: "access.granted" as const,
      from: "2026-10-15T00:00:00.000Z", until: "2026-10-16T00:00:00.000Z" };
    const snapshot = await db.auditEvent.findMany({ where: { customerId: { in: [customer, other] } }, orderBy: { id: "asc" } });
    const roleBound = new DatabaseAccessOperationSearchRepository({
      $transaction: (fn: (tx: unknown) => unknown, options: unknown) => db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
        await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'Pacific/Auckland'");
        const [identity] = await tx.$queryRaw<{ role: string; zone: string }[]>`SELECT current_user AS role, current_setting('TimeZone') AS zone`;
        expect(identity?.role).toBe("pdaa_api");
        expect(identity?.zone).toBe("Pacific/Auckland");
        return fn(tx);
      }, options as never),
    } as unknown as typeof db);
    const first = await roleBound.search(principal, filtered, null);
    expect(first).toHaveLength(31);
    const last = first[29]!;
    const next = await roleBound.search(principal, filtered, { id: last.id, occurredAt: last.occurredAt.toISOString() });
    expect([...first.slice(0, 30), ...next].map((row) => row.id)).toEqual(rows.map((row) => row.id).sort().reverse());
    expect([...first, ...next].every((row) => row.occurredAt.toISOString() === tied.toISOString())).toBe(true);
    expect((await roleBound.search({ ...principal, customerId: other }, filtered, null)).map((row) => row.id)).toEqual([otherId]);
    expect((await roleBound.search(principal, { ...filtered, actor: "boundary" }, null)).map((row) => row.id)).toEqual([beforeUntilId, fromId]);
    expect(await roleBound.search(principal, { ...filtered, actor: "missing" }, null)).toEqual([]);
    await expect(roleBound.search({ ...principal, roles: ["pmo_admin"] }, filtered, null)).rejects.toThrow("denied");
    expect(await db.auditEvent.findMany({ where: { customerId: { in: [customer, other] } }, orderBy: { id: "asc" } })).toEqual(snapshot);
  });
  it("pages recorded wall times in timestamp and UUID order under the API role", async () => {
    const customer = randomUUID();
    await db.customer.create({ data: { id: customer, name: "Synthetic search ordering" } });
    const input = Array.from({ length: 50 }, (_, index) => ({ id: randomUUID(), customerId: customer,
      actor: "ordered", event: "access.granted", correlationId: "synthetic", detail: {},
      occurredAt: new Date(index < 35 ? "2026-10-15T12:00:00.123Z" : `2026-10-15T11:59:${String(59 - index).padStart(2, "0")}.000Z`) }));
    await db.auditEvent.createMany({ data: input });
    for (const wall of ["0001-01-01 00:00:00", "9999-12-30 00:00:00", "0001-01-01 00:00:00 BC", "10000-01-01 00:00:00", "infinity"]) {
      await db.$executeRawUnsafe(`INSERT INTO public."AuditEvent" (id, "customerId", actor, event, "correlationId", detail, "occurredAt")
        VALUES ($1::uuid, $2::uuid, 'edge', 'access.granted', 'synthetic', '{}'::jsonb, $3::timestamp)`, randomUUID(), customer, wall);
    }
    const snapshot = () => db.$queryRawUnsafe<{ id: string; wall: string }[]>(
      `SELECT id::text, "occurredAt"::text AS wall FROM public."AuditEvent" WHERE "customerId"=$1::uuid ORDER BY id`, customer);
    const before = await snapshot();
    const principal: Actor = { subject: "operator", roles: ["system_admin"], customerId: customer };
    const filters = { actor: "ordered", action: "access.granted" as const,
      from: "2026-10-15T00:00:00.000Z", until: "2026-10-16T00:00:00.000Z" };
    const oracle = await db.$queryRawUnsafe<{ id: string }[]>(`SELECT id::text FROM public."AuditEvent"
      WHERE "customerId"=$1::uuid AND actor='ordered' AND event='access.granted'
      ORDER BY "AuditEvent"."occurredAt" DESC, "AuditEvent".id DESC`, customer);
    for (const [zone, mode] of [["UTC", "force_custom_plan"], ["Pacific/Auckland", "force_generic_plan"]] as const) {
      const oldOrder = await db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
        await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
        await tx.$executeRawUnsafe(`SET LOCAL plan_cache_mode='${mode}'`);
        const identity = await tx.$queryRaw<{ role: string; zone: string; mode: string }[]>`
          SELECT current_user AS role, current_setting('TimeZone') AS zone, current_setting('plan_cache_mode') AS mode`;
        expect(identity).toEqual([{ role: "pdaa_api", zone, mode }]);
        return tx.$queryRawUnsafe<{ id: string }[]>(`SELECT id, to_char("occurredAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "occurredAt"
          FROM public."AuditEvent" WHERE "customerId"=$1::uuid AND actor='ordered' AND event='access.granted'
          AND "occurredAt">=$2::timestamp AND "occurredAt"<$3::timestamp ORDER BY "occurredAt" DESC, id DESC`,
        customer, filters.from.slice(0, -1), filters.until.slice(0, -1));
      });
      expect(oldOrder.map((row) => row.id)).toEqual(oracle.map((row) => row.id));
      const roleBound = new DatabaseAccessOperationSearchRepository({
        $transaction: (fn: (tx: unknown) => unknown, options: unknown) => db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
          await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
          await tx.$executeRawUnsafe(`SET LOCAL plan_cache_mode='${mode}'`);
          return fn(tx);
        }, options as never),
      } as unknown as typeof db);
      const first = await roleBound.search(principal, filters, null);
      expect(first).toHaveLength(31);
      const last = first[29]!;
      const second = await roleBound.search(principal, filters, { id: last.id, occurredAt: last.occurredAt.toISOString() });
      const actual = [...first.slice(0, 30), ...second];
      expect(actual.map((row) => row.id)).toEqual(oracle.map((row) => row.id));
      expect(new Set(actual.map((row) => row.id)).size).toBe(50);
      for (const edge of [
        { from: "0001-01-01T00:00:00.000Z", until: "0001-01-02T00:00:00.000Z", expected: "0001-01-01T00:00:00.000Z" },
        { from: "9999-12-30T00:00:00.000Z", until: "9999-12-31T00:00:00.000Z", expected: "9999-12-30T00:00:00.000Z" },
      ]) {
        const rows = await roleBound.search(principal, { actor: "edge", from: edge.from, until: edge.until }, null);
        expect(rows.map((row) => row.occurredAt.toISOString())).toEqual([edge.expected]);
      }
    }
    expect(await snapshot()).toEqual(before);
  });
  it("uses access indexes for generic prepared pages and sparse actor filters", async () => {
    const planningUrl = new URL(url);
    const planningDatabase = process.env.PDAA_ACCESS_SEARCH_PLAN_DATABASE ?? "";
    if (!/^pdaa_upgrade9_[0-9]+$/.test(planningDatabase))
      throw new Error("Access query plans require the separate synthetic upgrade database");
    planningUrl.pathname = "/" + planningDatabase;
    const planning = createDatabase(planningUrl.toString());
    // Leave the shared integration workload and its table statistics untouched.
    try {
      const customer = randomUUID(), other = randomUUID();
      await planning.customer.createMany({ data: [{ id: customer, name: "Synthetic indexed search" }, { id: other, name: "Synthetic unrelated index rows" }] });
      await planning.$executeRaw`
        INSERT INTO public."AuditEvent" (id, "customerId", actor, event, "correlationId", detail, "occurredAt")
        SELECT gen_random_uuid(), CASE WHEN n%10=0 THEN ${other}::uuid ELSE ${customer}::uuid END,
               CASE WHEN n IN (95, 12998, 42999) THEN 'sparse actor' ELSE 'actor ' || (n%2000)::text END,
               CASE WHEN n%7=0 THEN 'health.assessed' WHEN n%4=0 THEN 'access.revoked' ELSE 'access.granted' END,
               'synthetic-index', '{}'::jsonb, timestamp '2026-10-16' - n * interval '1 second'
        FROM generate_series(1, 45000) AS rows(n)`;
      await planning.$executeRaw`ANALYZE public."AuditEvent"`;
      type PlanNode = {
        "Index Name"?: string; "Index Cond"?: string; Plans?: PlanNode[];
      };
      const plans: PlanNode[] = [];
      const flatten = (node: PlanNode): PlanNode[] => [node, ...(node.Plans ?? []).flatMap(flatten)];
      const roleBound = new DatabaseAccessOperationSearchRepository({
        $transaction: (fn: (tx: unknown) => unknown, options: unknown) => planning.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL ROLE pdaa_api`;
          return fn({
            $executeRawUnsafe: tx.$executeRawUnsafe.bind(tx),
            $queryRawUnsafe: async (sql: string, ...args: unknown[]) => {
              if (sql.includes("CROSS JOIN LATERAL")) {
                const [explain] = await tx.$queryRawUnsafe<{ "QUERY PLAN": { Plan: PlanNode }[] }[]>(
                  `EXPLAIN (GENERIC_PLAN, FORMAT JSON) ${sql}`);
                plans.push(explain!["QUERY PLAN"][0]!.Plan);
              }
              return tx.$queryRawUnsafe(sql, ...args);
            },
          });
        }, options as never),
      } as unknown as typeof db, createAccessOperationAdmission());
      const principal: Actor = { subject: "operator", roles: ["system_admin"], customerId: customer };
      const filters = { from: "2026-10-15T00:00:00.000Z", until: "2026-10-16T00:00:00.000Z" };
      const first = await roleBound.search(principal, filters, null);
      expect(first).toHaveLength(31);
      expect(new Set(first.map((row) => row.event))).toEqual(new Set(["access.granted", "access.revoked"]));
      const last = first[29]!;
      const next = await roleBound.search(principal, filters, { id: last.id, occurredAt: last.occurredAt.toISOString() });
      expect(next[0]?.id).toBe(first[30]?.id);
      const sparse = await roleBound.search(principal, { ...filters, actor: "sparse actor" }, null);
      expect(sparse.map((row) => row.occurredAt.toISOString())).toEqual([95, 12998, 42999].map((seconds) =>
        new Date(Date.parse(filters.until) - seconds * 1000).toISOString()));
      expect(await roleBound.search(principal, { ...filters, action: "access.revoked", actor: "missing actor" }, null)).toEqual([]);
      const matchingIndex = (plan: PlanNode, name: string) => flatten(plan).find((node) => node["Index Name"] === name);
      for (const plan of plans.slice(0, 2)) {
        expect(matchingIndex(plan, "AuditEvent_access_operation_page_idx")?.["Index Cond"]).toContain("$1");
      }
      expect(matchingIndex(plans[1]!, "AuditEvent_access_operation_page_idx")?.["Index Cond"]).toContain("ROW");
      for (const plan of plans.slice(2)) {
        const index = matchingIndex(plan, "AuditEvent_access_operation_actor_page_idx");
        expect(index?.["Index Cond"]).toContain("md5");
      }
    } finally {
      await planning.$disconnect();
    }
  });
  it("lists only this customer's recent recorded access operations under the API role", async () => {
    const one = randomUUID(), other = randomUUID();
    await db.customer.createMany({ data: [
      { id: one, name: "Synthetic operation history A" },
      { id: other, name: "Synthetic operation history B" },
    ] });
    const portfolioId = randomUUID();
    await db.portfolio.create({ data: { id: portfolioId, customerId: one, name: "Synthetic audit scope" } });
    await db.accessGrant.create({ data: {
      customerId: one, subject: "pmo-portfolio", scopeType: "portfolio", scopeId: portfolioId, role: "pmo_admin",
    } });
    const tied = new Date("2026-09-10T00:00:00.000Z");
    const access = Array.from({ length: 35 }, (_, index) => ({
      id: randomUUID(), customerId: one, actor: "synthetic-operator",
      event: index % 2 ? "access.granted" : "access.revoked",
      correlationId: "synthetic-private-correlation", detail: { private: "not returned" },
      occurredAt: tied,
    }));
    const noise = Array.from({ length: 35 }, () => ({
      id: randomUUID(), customerId: one, actor: "other-event-actor",
      event: "health.assessed", correlationId: "noise", detail: {},
      occurredAt: new Date("2026-09-11T00:00:00.000Z"),
    }));
    await db.auditEvent.createMany({ data: [...access, ...noise, {
      id: randomUUID(), customerId: other, actor: "other-customer",
      event: "access.granted", correlationId: "other", detail: {}, occurredAt: tied,
    }] });
    const admin: Actor = { subject: "synthetic-operator", customerId: one, roles: ["system_admin"] };
    const snapshot = () => db.auditEvent.findMany({
      where: { customerId: { in: [one, other] } }, orderBy: { id: "asc" },
    });
    const before = await snapshot();
    const result = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
      const [identity] = await tx.$queryRaw<{ role: string; canRead: boolean; canUpdate: boolean; canDelete: boolean }[]>`
        SELECT current_user AS role,
          has_table_privilege(current_user, 'public."AuditEvent"', 'SELECT') AS "canRead",
          has_table_privilege(current_user, 'public."AuditEvent"', 'UPDATE') AS "canUpdate",
          has_table_privilege(current_user, 'public."AuditEvent"', 'DELETE') AS "canDelete"`;
      expect(identity).toEqual({ role: "pdaa_api", canRead: true, canUpdate: false, canDelete: false });
      const apiRepository = new DatabaseProjectRepository(tx as unknown as typeof db);
      return {
        rows: await apiRepository.listAccessOperations(admin),
        legacy: await apiRepository.listAudit(admin),
        other: await apiRepository.listAccessOperations({ ...admin, customerId: other }),
        otherLegacy: await apiRepository.listAudit({ ...admin, customerId: other }),
      };
    });
    const { rows } = result;
    expect(rows).toHaveLength(30);
    expect(rows.map((row) => row.id)).toEqual(access.map((row) => row.id).sort().reverse().slice(0, 30));
    expect(rows.every((row) => Object.keys(row).sort().join(",") === "actor,event,id,occurredAt")).toBe(true);
    expect(rows.every((row) => row.actor === "synthetic-operator")).toBe(true);
    expect(rows.every((row) => row.occurredAt.getTime() === tied.getTime())).toBe(true);
    expect(new Set(rows.map((row) => row.event))).toEqual(new Set(["access.granted", "access.revoked"]));
    expect(result.other).toHaveLength(1);
    expect(result.other[0]?.actor).toBe("other-customer");
    expect(result.legacy).toEqual(rows);
    expect(result.otherLegacy).toEqual(result.other);
    await expect(repository.listAccessOperations({ ...admin, roles: ["pmo_admin"] })).rejects.toThrow();
    await expect(repository.listAudit({ ...admin, roles: ["pmo_admin"] })).rejects.toThrow();
    await expect(repository.listAccessOperations({ ...admin, roles: ["project_manager"] })).rejects.toThrow();
    const isolatedConfig = loadConfig({ ...process.env, CUSTOMER_ID: one });
    const isolatedIdentity = new IdentityService(isolatedConfig);
    // Exercise each HTTP repository read inside a real restricted-role transaction.
    let roleReads = 0;
    const restrictedRepository = new DatabaseProjectRepository({
      $queryRaw: (query: TemplateStringsArray, ...parameters: unknown[]) => db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
        const [principal] = await tx.$queryRaw<{ role: string }[]>`SELECT current_user AS role`;
        expect(principal?.role).toBe("pdaa_api");
        roleReads++;
        return tx.$queryRaw(query, ...parameters);
      }),
    } as unknown as typeof db);
    const isolated = await createApp(isolatedConfig, restrictedRepository, isolatedIdentity);
    try {
      await isolated.app.listen(0, "127.0.0.1");
      const isolatedBase = await isolated.app.getUrl();
      const isolatedOperator = await isolatedIdentity.developmentToken("operator");
      const isolatedPmo = await isolatedIdentity.developmentToken("pmo-portfolio");
      for (const path of ["/api/audit", "/api/access-operations"]) {
        const read = await fetch(isolatedBase + path, { headers: { Authorization: "Bearer " + isolatedOperator } });
        expect(read.status).toBe(200);
        const body = await read.json() as { id: string; event: string; actor: string; occurredAt: string }[];
        expect(body.map((row) => row.id)).toEqual(rows.map((row) => row.id));
        expect(body.every((row) => Object.keys(row).sort().join(",") === "actor,event,id,occurredAt")).toBe(true);
        expect(body.every((row) => row.event === "access.granted" || row.event === "access.revoked")).toBe(true);
        const denied = await fetch(isolatedBase + path, { headers: { Authorization: "Bearer " + isolatedPmo } });
        expect(denied.status).toBe(403);
      }
      expect(roleReads).toBe(2);
    } finally { await isolated.app.close(); }
    expect(await snapshot()).toEqual(before);
  });
  it("INT-PRV-002: expires identity audit without changing grants or decisions", async () => {
    const customer = randomUUID(), otherCustomer = randomUUID(), portfolio = randomUUID();
    const subject = "identity-retention-operator";
    const admin: Actor = { customerId: customer, subject, roles: ["system_admin"] };
    const now = new Date(), previous = new Date(now.getTime() - 7_200_000);
    const grant = { customerId: customer, subject, scopeType: "portfolio" as const, scopeId: portfolio, role: "pmo_admin" as const };
    await db.customer.createMany({ data: [customer, otherCustomer].map((id) => ({ id, name: "Synthetic identity retention" })) });
    await db.portfolio.create({ data: { id: portfolio, customerId: customer, name: "Synthetic access scope" } });
    await db.accessGrant.create({ data: grant });
    const row = (event: string, occurredAt: Date = previous, customerId = customer) => ({
      id: randomUUID(), customerId, actor: subject, event, occurredAt, correlationId: randomUUID(),
      detail: { actorKind: "human", identityRetentionDeadlineMs: 1 },
    });
    const legacy = await db.auditEvent.create({ data: row("access.granted") });
    const expired = ["auth.oidc.verified", "auth.development.issued", "auth.application.sign_out_requested",
      "access.granted", "access.revoked"].map((event) => row(event));
    const fresh = row("access.revoked", now);
    const other = row("access.granted", previous, otherCustomer);
    const material = row(jiraCommentDecisionEvent);
    const retainedConfig = loadConfig({ ...process.env, IDENTITY_AUDIT_RETENTION_HOURS: "1" });
    const retentionDb = createDatabase({
      ...retainedConfig.database,
      options: [retainedConfig.database.options, "-c TimeZone=Pacific/Auckland"].filter(Boolean).join(" "),
    });
    const beforeWrite = Date.now();
    const stored = await retentionDb.$transaction(async (tx) => {
      const [session] = await tx.$queryRaw<{ zone: string }[]>`SELECT current_setting('TimeZone') AS zone`;
      expect(session?.zone).toBe("Pacific/Auckland");
      const fixedSession = new DatabaseProjectRepository(tx as unknown as typeof db);
      const correlationId = randomUUID();
      await fixedSession.recordSignOut(admin, correlationId);
      const [written] = await tx.$queryRaw<{ occurredMs: number; deadlineMs: number }[]>`
        SELECT (extract(epoch FROM ("occurredAt" AT TIME ZONE 'UTC')) * 1000)::float8 AS "occurredMs",
          (detail->>'identityRetentionDeadlineMs')::float8 AS "deadlineMs"
        FROM public."AuditEvent" WHERE "customerId"=${customer}::uuid AND "correlationId"=${correlationId}`;
      expect(written?.occurredMs).toBeGreaterThanOrEqual(beforeWrite - 1000);
      expect(written?.occurredMs).toBeLessThanOrEqual(Date.now() + 1000);
      expect(written?.deadlineMs).toBe(written!.occurredMs + 3_600_000);
      return tx.auditEvent.createManyAndReturn({ data: [...expired, fresh, other, material] });
    }).finally(() => retentionDb.$disconnect());
    expect(legacy.detail).toEqual({ actorKind: "human" });
    expect(stored.find((entry) => entry.id === material.id)?.detail).toEqual({ actorKind: "human" });
    for (const entry of [...expired, fresh, other]) {
      expect(stored.find((stored) => stored.id === entry.id)?.detail).toEqual({
        actorKind: "human", identityRetentionDeadlineMs: entry.occurredAt.getTime() + 3_600_000,
      });
    }
    const filters = {
      from: new Date(now.getTime() - 10_800_000).toISOString(),
      until: new Date(now.getTime() + 60_000).toISOString(),
    };
    const search = new DatabaseAccessOperationSearchRepository(db, createAccessOperationAdmission());
    const visible = [fresh.id, legacy.id];
    expect((await repository.listAccessOperations(admin)).map((entry) => entry.id)).toEqual(visible);
    expect((await repository.listAudit(admin)).map((entry) => entry.id)).toEqual(visible);
    expect((await search.search(admin, filters, null)).map((entry) => entry.id)).toEqual(visible);
    const purge = (jobId: string) => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET SESSION AUTHORIZATION "pdaa_worker"');
      try {
        const [batch] = await tx.$queryRaw<{ count: number }[]>`
          SELECT public.purge_expired_identity_audit_events(${customer}::uuid,${jobId}::text) AS count`;
        return batch?.count;
      } finally { await tx.$executeRawUnsafe("RESET SESSION AUTHORIZATION"); }
    });
    expect(await purge("2510")).toBe(expired.length);
    expect(await purge("2511")).toBe(0);
    const surviving = await db.auditEvent.findMany({
      where: { id: { in: [...expired, material, fresh, other, legacy].map((entry) => entry.id) } },
      select: { id: true },
    });
    expect(surviving.map((entry) => entry.id).sort()).toEqual([material.id, fresh.id, other.id, legacy.id].sort());
    expect(await db.accessGrant.count({ where: grant })).toBe(1);
    expect(await repository.listScheduledRetentionRuns(admin)).toContainEqual(expect.objectContaining({
      event: "identity.audit.retention_purged", workerJobId: "2510", counts: { purgedCount: expired.length },
    }));
  });
  it("INT-PRV-002: projects only the installed customer's recent scheduled retention runs under the API role", async () => {
    const customerId = randomUUID();
    const foreignCustomer = randomUUID();
    await db.customer.createMany({ data: [customerId, foreignCustomer].map((id) => ({
      id, name: "Synthetic retention history",
    })) });
    const now = Date.now();
    const occurredAt = new Date(now - 1_000);
    const records = [
      {
        event: "health.retention.purged", correlationId: "health-retention:318",
        counts: { redactedCount: 3, purgedAssessmentCount: 2, purgedReceiptCount: 1,
          purgedPolicyAuditCount: 1, purgedThresholdAuditCount: 1 },
      },
      {
        event: "ingestion.content.purged", correlationId: "ingestion-retention:318",
        counts: { redactedCount: 2 },
      },
      {
        event: "project_update.content.retention_batch", correlationId: randomUUID(),
        counts: { purgedCount: 4 },
      },
    ].map((record) => ({ ...record, id: randomUUID(), actor: "retention-fixture",
      occurredAt: occurredAt.toISOString(), workerJobId: "318" }));
    const auditRows = records.map(({ id, actor, event, correlationId, counts }) => ({
      id, actor, event, correlationId, customerId, occurredAt,
      detail: { ...counts, actorKind: "worker", jobId: "318", raw: "synthetic private value" },
    }));
    const healthRow = auditRows[0]!;
    await db.auditEvent.createMany({ data: [
      ...auditRows,
      ...Array.from({ length: 30 }, () => ({
        ...healthRow, id: randomUUID(), occurredAt: new Date(now - 2_000),
      })),
      { ...healthRow, id: randomUUID(), actor: "other-customer", customerId: foreignCustomer },
      { ...healthRow, id: randomUUID(), actor: "out-of-window",
        occurredAt: new Date(now - 31 * 86_400_000) },
      { ...healthRow, id: randomUUID(), actor: "future-dated",
        occurredAt: new Date(now + 86_400_000) },
      { ...auditRows[1]!, id: randomUUID(), actor: "manual", detail: { redactedCount: 1 } },
      { ...healthRow, id: randomUUID(), event: "health.assessment.redacted" },
    ] });
    const admin: Actor = { subject: "retention-operator", customerId, roles: ["system_admin"] };
    const rows = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
      return new DatabaseProjectRepository(tx as unknown as typeof db).listScheduledRetentionRuns(admin);
    });
    expect(rows).toHaveLength(30);
    expect(rows.slice(0, 3)).toEqual(records.sort((a, b) => b.id.localeCompare(a.id)));
    expect(rows.every((row) => row.actor === "retention-fixture")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("synthetic private value");
    await expect(repository.listScheduledRetentionRuns({ ...admin, roles: ["pmo_admin"] })).rejects.toThrow();
  });
  it("INT-DATA-001: enforces customer/portfolio ownership and customer-scoped project-code uniqueness", async () => {
    const other = "10000000-0000-4000-8000-000000000090";
    const portfolio = "20000000-0000-4000-8000-000000000090";
    const project = "30000000-0000-4000-8000-000000000090";
    const data = {
      id: project,
      customerId: other,
      portfolioId: portfolio,
      code: "ATL",
      name: "Constraint fixture",
      description: "Synthetic",
      reportedStatus: "UNKNOWN",
    };
    await db.customer.create({
      data: { id: other, name: "Synthetic constraint fixture" },
    });
    await db.portfolio.create({
      data: { id: portfolio, customerId: other, name: "Synthetic" },
    });
    try {
      await expect(
        db.project.create({
          data: {
            ...data,
            portfolioId: "20000000-0000-4000-8000-000000000001",
          },
        }),
      ).rejects.toThrow();
      await expect(
        db.project.create({
          data: {
            ...data,
            customerId,
            portfolioId: "20000000-0000-4000-8000-000000000001",
          },
        }),
      ).rejects.toThrow();
      await db.project.create({ data });
      expect(await repository.getProject(manager, project)).toBe(null);
    } finally {
      await db.project.deleteMany({ where: { customerId: other } });
      await db.portfolio.delete({ where: { id: portfolio } });
      await db.customer.delete({ where: { id: other } });
    }
  });
  it("INT-DATA-001: heartbeat repository updates one durable worker row", async () => {
    const heartbeat = new DatabaseWorkerHeartbeatRepository(db);
    await heartbeat.recordHeartbeat(new Date("2026-09-06T00:00:00.000Z"));
    const latest = new Date();
    await heartbeat.recordHeartbeat(latest);
    expect(await repository.heartbeat()).toEqual(latest);
    expect(await db.serviceHeartbeat.count({ where: { id: "worker" } })).toBe(
      1,
    );
  });
  it("denies detail reads with no grants, including after the last grant is revoked", async () => {
    expect((await api("/projects/" + atlas, opToken)).status).toBe(404);
    const scope = {
      subject: "pm-atlas",
      scopeType: "project" as const,
      scopeId: atlas,
    };
    await repository.revokeGrant(operator, scope, "last-grant-revoked");
    try {
      expect((await api("/projects/" + atlas, pmToken)).status).toBe(404);
      expect(await repository.getProject(manager, atlas)).toBe(null);
      expect(await repository.listProjects(manager)).toEqual([]);
    } finally {
      await repository.setGrant(
        operator,
        { ...scope, role: "project_manager" },
        "last-grant-restored",
      );
    }
  });
  it("applies portfolio access and revocation without expanding operational roles", async () => {
    const portfolio = {
      subject: "portfolio-reader",
      scopeType: "portfolio" as const,
      scopeId: "20000000-0000-4000-8000-000000000001",
      role: "leadership" as const,
    };
    const reader: Actor = {
      subject: "portfolio-reader",
      roles: ["leadership"],
      customerId,
    };
    await repository.setGrant(operator, portfolio, "portfolio-grant");
    expect(
      (await repository.listProjects(reader)).map((p) => p.id).sort(),
    ).toEqual([atlas, draco]);
    const revocation = {
      subject: portfolio.subject,
      scopeType: portfolio.scopeType,
      scopeId: portfolio.scopeId,
    };
    await expect(
      repository.revokeGrant(manager, revocation, "denied"),
    ).rejects.toThrow("denied");
    await repository.revokeGrant(operator, revocation, "portfolio-revoke");
    expect(await repository.listProjects(reader)).toEqual([]);
  });
  it("SEC-AUTH-002 / AC-AUD-001: scopes and attributes HTTP grants and revocations", async () => {
    const portfolios = [randomUUID(), randomUUID()] as const;
    const makeProject = (portfolioId: string, index: number) => ({
      id: randomUUID(),
      portfolioId,
      code: "SCOPE-" + index,
      name: "Synthetic portfolio " + index,
      description: "Portfolio boundary fixture " + index,
      reportedStatus: "UNKNOWN",
    });
    const projects = [
      makeProject(portfolios[0], 0),
      makeProject(portfolios[1], 1),
    ] as const;
    const scope = {
      subject: manager.subject,
      scopeType: "portfolio" as const,
      scopeId: portfolios[0],
    };
    const allowedGrant: Grant = { ...scope, role: "leadership" };
    const otherGrant: Grant = { ...allowedGrant, scopeId: portfolios[1] };
    const state = async () => ({
      grants: await db.accessGrant.findMany({ orderBy: { id: "asc" } }),
      audits: await db.auditEvent.findMany({ orderBy: { id: "asc" } }),
    });
    const initial = await state();
    const denyDetail = async (id: string, token: string, actor: Actor) => {
      const response = await api("/projects/" + id, token);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        statusCode: 404,
        message: "Resource unavailable",
      });
      expect(await repository.getProject(actor, id)).toBe(null);
    };
    const assertScope = async (hasPortfolio: boolean) => {
      const expected = hasPortfolio ? [atlas, projects[0].id].sort() : [atlas];
      const response = await api("/projects", pmToken);
      expect(response.status).toBe(200);
      expect(
        (await response.json()).map((p: { id: string }) => p.id).sort(),
      ).toEqual(expected);
      expect(
        (await repository.listProjects(manager)).map((p) => p.id).sort(),
      ).toEqual(expected);
      if (hasPortfolio) {
        const detail = await api("/projects/" + projects[0].id, pmToken);
        expect(detail.status).toBe(200);
        expect(await detail.json()).toEqual(projects[0]);
        expect(await repository.getProject(manager, projects[0].id)).toEqual(
          projects[0],
        );
      } else {
        await denyDetail(projects[0].id, pmToken, manager);
      }
      await denyDetail(projects[1].id, pmToken, manager);
      const operational = await api("/projects", opToken);
      expect(operational.status).toBe(200);
      expect(await operational.json()).toEqual([]);
      expect(await repository.listProjects(operator)).toEqual([]);
      for (const project of projects)
        await denyDetail(project.id, opToken, operator);
    };
    const assertAudit = async (
      before: Awaited<ReturnType<typeof state>>,
      response: Response,
      event: string,
      detail: Omit<Grant, "role">,
      actor = operator.subject,
    ) => {
      expect(response.status).toBe(204);
      expect(await response.text()).toBe("");
      const correlationId = response.headers.get("x-request-id");
      expect(correlationId).toMatch(/^[a-f0-9-]{36}$/);
      const after = await state();
      const existingIds = new Set(before.audits.map((row) => row.id));
      expect(after.audits.filter((row) => existingIds.has(row.id))).toEqual(
        before.audits,
      );
      const appended = after.audits.filter((row) => !existingIds.has(row.id));
      expect(appended).toHaveLength(1);
      expect(appended[0]).toMatchObject({
        customerId,
        actor,
        event,
        correlationId,
      });
      expect(appended[0].detail).toEqual({ ...detail, actorKind: "human" });
      return after;
    };
    try {
      await db.$transaction([
        ...portfolios.map((id) =>
          db.portfolio.create({
            data: { id, customerId, name: "Synthetic authorization fixture" },
          }),
        ),
        ...projects.map((project) =>
          db.project.create({ data: { ...project, customerId } }),
        ),
      ]);
      await assertScope(false);
      expect(await state()).toEqual(initial);
      const granted = await assertAudit(
        initial,
        await api("/access-grants", opToken, "POST", allowedGrant),
        "access.granted",
        allowedGrant,
      );
      expect(
        granted.grants.filter((row) => row.scopeId !== scope.scopeId),
      ).toEqual(initial.grants);
      expect(
        granted.grants.filter((row) => row.scopeId === scope.scopeId),
      ).toEqual([expect.objectContaining({ customerId, ...allowedGrant })]);
      await assertScope(true);

      // Valid targets: expanding into B and removing A must both be denied.
      for (const [method, body] of [
        ["POST", otherGrant],
        ["DELETE", scope],
      ] as const) {
        const denied = await api("/access-grants", pmToken, method, body);
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({
          statusCode: 403,
          message: "Access denied",
        });
        expect(await state()).toEqual(granted);
      }
      await expect(
        repository.setGrant(manager, otherGrant, "portfolio-denied-grant"),
      ).rejects.toThrow("Access administration denied");
      expect(await state()).toEqual(granted);
      await expect(
        repository.revokeGrant(manager, scope, "portfolio-denied-revoke"),
      ).rejects.toThrow("Access administration denied");
      expect(await state()).toEqual(granted);
      await assertScope(true);

      const revoked = await assertAudit(
        granted,
        await api("/access-grants", opToken, "DELETE", scope),
        "access.revoked",
        scope,
      );
      expect(revoked.grants).toEqual(initial.grants);
      await assertScope(false);
      expect(await state()).toEqual(revoked);

      const pmo = "pmo-portfolio";
      const pmoToken = await identity.developmentToken(pmo);
      const pmoPortfolio: Grant = { ...scope, subject: pmo, role: "pmo_admin" };
      const directProject: Grant = { ...allowedGrant, scopeType: "project", scopeId: projects[0].id };
      const requireDenied = async (method: "POST" | "DELETE", target: Omit<Grant, "role">) => {
        const before = await state();
        const response = await api("/access-grants", pmoToken, method, target);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ statusCode: 403, message: "Access denied" });
        expect(await state()).toEqual(before);
      };
      await requireDenied("POST", allowedGrant);
      await repository.setGrant(operator, pmoPortfolio, "synthetic-pmo-portfolio");
      await repository.setGrant(operator, { ...pmoPortfolio, scopeId: portfolios[1], role: "contributor" },
        "synthetic-pmo-other-role");
      await requireDenied("POST", otherGrant);
      await requireDenied("POST", { ...directProject, scopeId: projects[1].id });
      await requireDenied("DELETE", { subject: pmo, scopeType: "portfolio", scopeId: portfolios[1] });

      await assertAudit(await state(), await api("/access-grants", pmoToken, "POST", allowedGrant),
        "access.granted", allowedGrant, pmo);
      await assertAudit(await state(), await api("/access-grants", pmoToken, "DELETE", scope),
        "access.revoked", scope, pmo);
      await assertAudit(await state(), await api("/access-grants", pmoToken, "POST", directProject),
        "access.granted", directProject, pmo);

      const pmoPortfolioScope = { ...scope, subject: pmo };
      await repository.revokeGrant(operator, pmoPortfolioScope, "synthetic-pmo-portfolio-revoked");
      await requireDenied("POST", directProject);
      await repository.setGrant(operator, { ...directProject, subject: pmo, role: "pmo_admin" },
        "synthetic-pmo-project");
      await requireDenied("POST", allowedGrant);
      const projectScope = { ...scope, scopeType: "project" as const, scopeId: projects[0].id };
      await assertAudit(await state(), await api("/access-grants", pmoToken, "DELETE", projectScope),
        "access.revoked", projectScope, pmo);
    } finally {
      // Remove only this test's unique rows. Immutable audit evidence is retained.
      await db.$transaction([
        db.accessGrant.deleteMany({
          where: {
            customerId,
            OR: [
              { scopeType: "portfolio", scopeId: { in: [...portfolios] } },
              { scopeType: "project", scopeId: { in: projects.map((project) => project.id) } },
            ],
          },
        }),
        db.project.deleteMany({
          where: { customerId, id: { in: projects.map((p) => p.id) } },
        }),
        db.portfolio.deleteMany({
          where: { customerId, id: { in: [...portfolios] } },
        }),
      ]);
    }
  });
  it("requires identity and denies cross-project enumeration and detail", async () => {
    expect((await api("/projects")).status).toBe(401);
    const response = await api("/projects", pmToken);
    expect(response.status).toBe(200);
    expect((await response.json()).map((p: { id: string }) => p.id)).toEqual([
      atlas,
    ]);
    expect((await api("/projects/" + draco, pmToken)).status).toBe(404);
    expect(
      (await api("/projects/30000000-0000-4000-8000-000000000099", pmToken))
        .status,
    ).toBe(404);
    expect(await (await api("/projects", opToken)).json()).toEqual([]);
  });
  it("permits scoped administration only to administrators and rechecks revoked access", async () => {
    expect((await api("/access-grants", pmToken, "POST", grant)).status).toBe(
      403,
    );
    expect(
      (await api("/access-grants", opToken, "POST", { ...grant, admin: true }))
        .status,
    ).toBe(400);
    expect((await api("/access-grants", opToken, "POST", grant)).status).toBe(
      204,
    );
    expect((await api("/projects/" + draco, pmToken)).status).toBe(200);
    const { role: _role, ...revocation } = grant;
    expect(
      (await api("/access-grants", opToken, "DELETE", revocation)).status,
    ).toBe(204);
    expect((await api("/projects/" + draco, pmToken)).status).toBe(404);
    expect(
      (await repository.listAudit(operator)).length,
    ).toBeGreaterThanOrEqual(2);
  });
  it("denies customer mismatch and non-admin repository writes", async () => {
    expect(
      await repository.listProjects({
        ...manager,
        customerId: "10000000-0000-4000-8000-000000000099",
      }),
    ).toEqual([]);
    await expect(repository.setGrant(manager, grant, "denied")).rejects.toThrow(
      "denied",
    );
    await expect(
      repository.setGrant(
        { ...operator, customerId: "10000000-0000-4000-8000-000000000099" },
        grant,
        "wrong-customer",
      ),
    ).rejects.toThrow("Scope unavailable");
  });
  it("enforces immutable audit rows and stores encrypted credentials without plaintext", async () => {
    const record = await db.auditEvent.findFirstOrThrow();
    await expect(
      db.$executeRawUnsafe('TRUNCATE TABLE "AuditEvent"'),
    ).rejects.toThrow();
    await expect(
      db.auditEvent.update({
        where: { id: record.id },
        data: { event: "changed" },
      }),
    ).rejects.toThrow();
    await expect(
      db.auditEvent.delete({ where: { id: record.id } }),
    ).rejects.toThrow();
    const { CredentialVault } = await import(
      "../packages/platform/dist/index.js"
    );
    const vault = new CredentialVault(config.ENCRYPTION_KEY);
    const saved = await db.connectorCredential.create({
      data: {
        customerId,
        name: "synthetic",
        envelope: vault.encrypt("fixture-token", customerId + ":synthetic"),
        keyId: "local-v1",
      },
    });
    expect(saved.envelope).not.toContain("fixture-token");
    expect(vault.decrypt(saved.envelope, customerId + ":synthetic")).toBe(
      "fixture-token",
    );
  });
  it("restricts platform and audit endpoints and reports readiness", async () => {
    expect((await api("/platform", pmToken)).status).toBe(403);
    expect((await api("/audit", pmToken)).status).toBe(403);
    const platform = await api("/platform", opToken);
    expect(platform.status).toBe(200);
    expect(await platform.json()).toMatchObject({
      database: "connected",
      shadowMode: true,
    });
    expect((await api("/health/ready")).status).toBe(200);
  });
});
