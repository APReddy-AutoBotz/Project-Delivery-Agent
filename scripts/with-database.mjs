// Runs one Node script with the local database available.
// Usage: node scripts/local.mjs scripts/with-database.mjs <script> [args...]
// Starts the database when nothing answers on its port, and stops it again
// afterwards only if this process started it.
import { spawn } from "node:child_process";
import { ensureLocalDatabase } from "./local-database.mjs";

const [script, ...args] = process.argv.slice(2);
if (!script) {
  console.error("Usage: with-database.mjs <script> [args...]");
  process.exit(2);
}

const database = await ensureLocalDatabase();
const child = spawn(process.execPath, [script, ...args], {
  env: process.env,
  stdio: "inherit",
});
let finishing = false;
async function finish(code) {
  if (finishing) return;
  finishing = true;
  await database.stop().catch(() => {});
  // Set the code and let Node exit by itself, so the database package's own
  // shutdown hook has nothing left to do.
  process.exitCode = code;
}
child.on("error", () => {
  console.error("The script could not start");
  void finish(1);
});
child.on("exit", (code) => void finish(code ?? 1));
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
