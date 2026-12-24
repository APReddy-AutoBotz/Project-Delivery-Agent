// Starts the API (which also serves the web application) and the worker for a
// pilot deployment. Usage, with the pilot settings in the environment:
//   pnpm pilot:start
// Hosting services give the public port in PORT; it is used when API_PORT is unset.
import { spawn } from "node:child_process";
import { clearTimeout, setTimeout } from "node:timers";

if (process.env.DEPLOYMENT_MODE !== "pilot") {
  console.error("pilot:start runs only with DEPLOYMENT_MODE=pilot");
  process.exit(2);
}
const env = {
  ...process.env,
  API_PORT: process.env.API_PORT ?? process.env.PORT ?? "3001",
  API_HOST: process.env.API_HOST ?? "0.0.0.0",
};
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
}
start("apps/api/dist/main.js", false);
start("apps/worker/dist/main.js", true);
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
