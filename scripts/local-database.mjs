// Local PostgreSQL for synthetic development, without Docker.
// Starts the PostgreSQL 17 binaries shipped by the embedded-postgres package
// on the loopback address in PDAA_DATABASE_URL. Data lives in .postgres.local
// (ignored by Git). Run through scripts/local.mjs so the synthetic target
// guard has already checked the address.
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { clearInterval, setInterval } from "node:timers";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

const dataDirectory = fileURLToPath(
  new URL("../.postgres.local", import.meta.url),
);

function listening(host, port) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Starts the local database unless one already answers on the port.
 * Returns { started, stop }. stop() is a no-op when another process owns it.
 */
export async function ensureLocalDatabase(env = process.env) {
  const url = new URL(env.PDAA_DATABASE_URL ?? "");
  const host = url.hostname;
  const port = Number(url.port);
  if (await listening(host, port))
    return { started: false, stop: async () => {} };

  const postgres = new EmbeddedPostgres({
    databaseDir: dataDirectory,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    port,
    persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    // The code reads database timestamps as UTC, as a hosted database returns them.
    postgresFlags: ["-c", "timezone=UTC"],
    // PostgreSQL refuses to run as root; containers and CI often are root.
    createPostgresUser: process.getuid?.() === 0,
    onLog: () => {},
    onError: (message) => {
      if (env.PDAA_LOCAL_DATABASE_LOG === "1") console.error(String(message));
    },
  });
  const fresh = !existsSync(dataDirectory + "/PG_VERSION");
  if (fresh) await postgres.initialise();
  await postgres.start();
  if (fresh) await postgres.createDatabase(url.pathname.slice(1));
  let stopped = false;
  return {
    started: true,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await postgres.stop();
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const database = await ensureLocalDatabase();
  if (!database.started) {
    console.log(
      "A database already answers on the local port. Nothing to start.",
    );
  } else {
    console.log("Local PostgreSQL is running. Press Ctrl+C to stop it.");
    const keepAlive = setInterval(() => {}, 1 << 30);
    const stop = () => database.stop().finally(() => clearInterval(keepAlive));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  }
}
