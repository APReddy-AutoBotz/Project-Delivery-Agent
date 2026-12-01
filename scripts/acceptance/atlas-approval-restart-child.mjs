import { createApp } from "../../apps/api/dist/app.js";
import { createDatabase, DatabaseProjectRepository, DatabaseProjectUpdateRepository } from "../../packages/data/dist/index.js";
import { assertSyntheticDatabaseUrl, loadConfig } from "../../packages/platform/dist/index.js";

const url = assertSyntheticDatabaseUrl(process.env.PDAA_DATABASE_URL ?? "");
if (process.env.NODE_ENV === "production" || process.env.DATA_MODE !== "synthetic" ||
    !["127.0.0.1", "localhost"].includes(url.hostname) || !/^\/pdaa_test_[0-9]+$/.test(url.pathname) || !process.send)
  throw new Error("The Atlas approval restart requires an isolated synthetic database and parent process");

const fixture = JSON.parse(process.env.PDAA_ATLAS_RESTART_FIXTURE ?? "null");
const config = loadConfig({ ...process.env, CUSTOMER_ID: fixture.customerId });
const db = createDatabase(url.toString());
const apiDb = { $transaction: (operation, options) => db.$transaction(async (tx) => {
  await tx.$executeRawUnsafe("SET LOCAL ROLE pdaa_api");
  return operation(tx);
}, options) };
const updates = new DatabaseProjectUpdateRepository(apiDb, fixture.service, fixture.zones,
  () => ({ globalShadowMode: "false", configuration: fixture.configuration }), true);
const { app } = await createApp(config, new DatabaseProjectRepository(db), undefined,
  undefined, undefined, undefined, undefined, undefined, (target) => {
    if (process.env.PDAA_ATLAS_RESTART_HOLD !== "1") return;
    const approvalPath = `/api/projects/${fixture.projectId}/atlas-approval`;
    target.use((request, response, next) => {
      if (request.method !== "POST" || request.url !== approvalPath) return next();
      const json = response.json.bind(response);
      response.json = (body) => {
        if (response.statusCode !== 200) return json(body);
        process.send({ event: "approval-committed" });
        return response; // The parent kills this process while the response is held.
      };
      next();
    });
  }, undefined, undefined, updates);

let stopping;
const stop = () => stopping ??= (async () => {
  await app.close();
  await db.$disconnect();
  process.exit(0);
})();
process.once("disconnect", stop);
process.once("SIGTERM", stop);
await app.listen(0, "127.0.0.1");
process.send({ event: "listening", origin: await app.getUrl() });
