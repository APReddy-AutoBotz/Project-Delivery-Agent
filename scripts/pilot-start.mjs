// Starts the API (which also serves the web application) and the worker for a
// pilot deployment. Usage, with the pilot settings in the environment:
//   pnpm pilot:start
// Hosting services give the public port in PORT; it is used when API_PORT is unset.
// When the update-request settings are present (see pilot-update-requests.mjs),
// their files are written first and removed again when the service stops.
import { spawn } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";
import { createDatabase } from "../packages/data/dist/index.js";
import { loadConfig } from "../packages/platform/dist/index.js";
import {
  prepareUpdateRequests,
  UPDATE_REQUEST_SECRET_KEYS,
  UpdateRequestSettingsError,
} from "./pilot-update-requests.mjs";

if (process.env.DEPLOYMENT_MODE !== "pilot") {
  console.error("pilot:start runs only with DEPLOYMENT_MODE=pilot");
  process.exit(2);
}
const env = {
  ...process.env,
  API_PORT: process.env.API_PORT ?? process.env.PORT ?? "3001",
  API_HOST: process.env.API_HOST ?? "0.0.0.0",
};
let updateRequests = null;
let config;
try {
  config = loadConfig(env);
} catch (error) {
  // Configuration messages name a setting, never its value.
  console.error("pilot:start stopped: " + (error instanceof Error ? error.message : "settings unavailable"));
  process.exit(2);
}
const db = createDatabase(config.database);
try {
  updateRequests = await prepareUpdateRequests(env, config, db);
} catch (error) {
  // A database error can repeat connection details, so only our own messages are shown.
  console.error("pilot:start stopped: " + (error instanceof UpdateRequestSettingsError
    ? error.message : "the update-request settings could not be prepared"));
  process.exit(2);
} finally {
  await db.$disconnect();
}
if (updateRequests) {
  Object.assign(env, updateRequests.env);
  // The secrets are in the files now; the API and the worker do not need them again.
  for (const key of UPDATE_REQUEST_SECRET_KEYS) delete env[key];
  console.log(updateRequests.summary);
}
const children = new Set();
let stopping = false;
let retry;
function start(file, restart) {
  const child = spawn(process.execPath, [file], { stdio: "inherit", env });
  children.add(child);
  child.on("exit", (code) => {
    children.delete(child);
    if (stopping) return;
    // The worker is restarted; if the API stops, the whole service stops so the host restarts it.
    if (restart) retry = setTimeout(() => start(file, true), 5000);
    else stop(code ?? 1);
  });
  child.on("error", () => stop(1));
}
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  clearTimeout(retry);
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
  updateRequests?.remove();
}
start("apps/api/dist/main.js", false);
start("apps/worker/dist/main.js", true);
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
