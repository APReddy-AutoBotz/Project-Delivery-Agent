import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  createAccessOperationAdmission,
  createDatabase,
  DatabaseAccessOperationSearchRepository,
} from "../../packages/data/dist/index.js";
import { assertSyntheticDatabaseUrl } from "../../packages/platform/dist/index.js";

function createFixtureDatabase(databaseUrl) {
  const url = assertSyntheticDatabaseUrl(databaseUrl ?? "");
  assert.match(url.pathname, /^\/pdaa_test_\d+$/);
  assert.equal(process.env.DATA_MODE, "synthetic");
  assert.notEqual(process.env.NODE_ENV, "production");
  return createDatabase(url.toString());
}
const filters = { from: "2026-10-15T00:00:00.000Z", until: "2026-10-16T00:00:00.000Z" };

function child() {
  const database = createFixtureDatabase(process.env.PDAA_DATABASE_URL);
  const customerId = process.env.PDAA_ACCESS_SEARCH_FIXTURE_CUSTOMER;
  assert.match(customerId, /^[a-f0-9-]{36}$/);
  const admission = createAccessOperationAdmission();
  const repository = new DatabaseAccessOperationSearchRepository({
    $transaction: (operation, options) => database.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL ROLE pdaa_api`;
      return operation({
        $executeRawUnsafe: tx.$executeRawUnsafe.bind(tx),
        $queryRawUnsafe: async (sql, ...parameters) => {
          if (process.env.PDAA_ACCESS_SEARCH_HOLD === "1" && sql.includes("CROSS JOIN LATERAL")) {
            const [identity] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid, current_user AS role`;
            const release = once(process, "message", { signal: AbortSignal.timeout(8500) });
            process.send({ event: "before-read", ...identity });
            const [command] = await release;
            assert.equal(command, "resume");
          }
          return tx.$queryRawUnsafe(sql, ...parameters);
        },
      });
    }, options),
  }, admission);
  process.on("disconnect", () => database.$disconnect());
  process.on("message", async (command) => {
    if (command !== "search") return;
    const actor = { customerId, subject: "synthetic-operator", roles: ["system_admin"] };
    const result = await repository.search(actor, filters, null).then(
      (rows) => ({ ids: rows.map(({ id }) => id) }),
      (error) => ({ message: error.message }),
    );
    process.send({ event: "result", ...result, admission: admission.status() });
  });
  process.send({ event: "ready", pid: process.pid });
}

function start(databaseUrl, customer, hold = false) {
  const processHandle = fork(new URL(import.meta.url), ["--access-search-child"], {
    env: { ...process.env, PDAA_DATABASE_URL: databaseUrl, PDAA_ACCESS_SEARCH_FIXTURE_CUSTOMER: customer, PDAA_ACCESS_SEARCH_HOLD: hold ? "1" : "0" },
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  const closed = once(processHandle, "close");
  const next = async () => {
    const [message] = await Promise.race([
      once(processHandle, "message", { signal: AbortSignal.timeout(8000) }),
      closed.then(([code, signal]) => { throw new Error(`Search process exited: ${code ?? signal}`); }),
    ]);
    return message;
  };
  const ready = next().then((message) => {
    assert.deepEqual(message, { event: "ready", pid: processHandle.pid });
    return message.pid;
  });
  const send = async (command) => {
    const reply = next();
    processHandle.send(command);
    return reply;
  };
  const close = () => {
    if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill("SIGKILL");
    return closed;
  };
  return { ready, send, close };
}

export async function verifyAccessOperationProcessRecovery(databaseUrl) {
  const database = createFixtureDatabase(databaseUrl);
  const customer = randomUUID(), auditId = randomUUID();
  const processes = [];
  try {
    await database.customer.create({ data: { id: customer, name: "Synthetic cross-process access search" } });
    await database.auditEvent.create({
      data: { id: auditId, customerId: customer, actor: "synthetic-actor", event: "access.granted",
        detail: {}, correlationId: "synthetic", occurredAt: new Date("2026-10-15T12:00:00.000Z") },
    });
    const old = start(databaseUrl, customer, true);
    processes.push(old);
    const replacement = start(databaseUrl, customer);
    processes.push(replacement);
    const [oldPid, replacementPid] = await Promise.all([old.ready, replacement.ready]);
    assert.notEqual(oldPid, replacementPid);
    const hold = await old.send("search");
    assert.equal(hold.event, "before-read");
    assert.equal(hold.role, "pdaa_api");
    assert(Number.isSafeInteger(hold.pid) && hold.pid > 0);
    const held = () => database.$queryRaw`
      SELECT l.classid::integer AS namespace
      FROM pg_locks AS l JOIN pg_stat_activity AS s ON s.pid=l.pid
      WHERE l.pid=${hold.pid}::integer AND l.locktype='advisory' AND l.granted
        AND l.classid IN (1346650450, 1346650451) AND s.datname=current_database()
      ORDER BY l.classid`;
    assert.deepEqual(await held(), [{ namespace: 1346650450 }, { namespace: 1346650451 }]);
    const zero = { used: 0, poisoned: 0, limit: 4 };
    const busy = { event: "result", message: "Access operation search unavailable" };
    assert.deepEqual(await replacement.send("search"), { ...busy, admission: zero });
    const [terminated] = await database.$queryRaw`
      SELECT pg_terminate_backend(pid, 2000) AS stopped
      FROM pg_stat_activity WHERE pid=${hold.pid}::integer AND datname=current_database()
        AND pid<>pg_backend_pid()`;
    assert.equal(terminated.stopped, true);
    assert.deepEqual(await held(), []);
    const available = { event: "result", ids: [auditId], admission: zero };
    assert.deepEqual(await replacement.send("search"), available);
    assert.deepEqual(await old.send("resume"), { ...busy, admission: { used: 1, poisoned: 1, limit: 4 } });
    await old.close();
    const restarted = start(databaseUrl, customer);
    processes.push(restarted);
    assert.notEqual(await restarted.ready, oldPid);
    assert.deepEqual(await restarted.send("search"), available);
    assert.equal(await database.auditEvent.count({ where: { customerId: customer } }), 1);
  } finally {
    try {
      await Promise.all(processes.map((process) => process.close()));
    } finally {
      await database.$disconnect();
    }
  }
}

if (process.argv[2] === "--access-search-child" && process.send) child();
