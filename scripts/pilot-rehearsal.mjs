// Rehearses the update-request story on this machine, in pilot mode, with no
// outside account: a TLS-only PostgreSQL, a sign-in key endpoint, a fake mail
// server and a fake AI endpoint, all on the loopback address.
//
//   pnpm build && pnpm pilot:rehearse
//
// The story: a PMO administrator imports two projects, asks their owners for an
// update, each owner gets one email and replies on its link, and the
// administrator sees the facts the reply reader proposes and confirms them.
// It needs the `openssl` command for the local certificates. It takes about
// three minutes, because the worker sends on its one-minute schedule.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createRequire } from "node:module";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createSecureContext, TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const root = fileURLToPath(new URL("..", import.meta.url));
const { Client } = createRequire(join(root, "packages/data/package.json"))("pg");
const folder = mkdtempSync(join(tmpdir(), "pdaa-rehearsal-"));
chmodSync(folder, 0o755);
const file = (name) => join(folder, name);
const openssl = (...args) => execFileSync("openssl", args, { stdio: "pipe" });
const freePort = () =>
  new Promise((resolve) => {
    const probe = createTcpServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
const cleanups = [];
let failed = false;
const step = (text) => console.log("  ok  " + text);
function check(condition, text) {
  if (!condition) throw new Error(text);
  step(text);
}

async function main() {
  // ---- Certificates: one local authority, one certificate for localhost ----
  openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=pdaa rehearsal authority",
    "-keyout", file("ca.key"), "-out", file("ca.pem"));
  writeFileSync(file("san.cnf"), "subjectAltName=DNS:localhost,IP:127.0.0.1\n");
  openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", file("server.key"), "-out", file("server.csr"));
  openssl("x509", "-req", "-in", file("server.csr"), "-CA", file("ca.pem"), "-CAkey", file("ca.key"), "-CAcreateserial",
    "-days", "2", "-extfile", file("san.cnf"), "-out", file("server.pem"));
  chmodSync(file("server.key"), 0o640);
  const tls = { key: readFileSync(file("server.key")), cert: readFileSync(file("server.pem")) };
  const ca = readFileSync(file("ca.pem"), "utf8");

  // ---- PostgreSQL 17 that accepts TLS connections only -------------------
  const [dbPort, webPort, mailPort, apiPort] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const dbPassword = randomBytes(12).toString("hex");
  const asRoot = process.getuid?.() === 0;
  const postgres = new EmbeddedPostgres({
    databaseDir: file("database"), user: "pdaa", password: dbPassword, port: dbPort, persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    postgresFlags: ["-c", "timezone=UTC", "-c", "ssl=on", "-c", `ssl_cert_file=${file("server.pem")}`,
      "-c", `ssl_key_file=${file("server.key")}`],
    createPostgresUser: asRoot, onLog: () => {}, onError: () => {},
  });
  await postgres.initialise();
  // PostgreSQL does not run as root; the account it runs as must be able to read the key.
  if (asRoot) execFileSync("chgrp", ["postgres", file("server.key")]);
  await postgres.start();
  cleanups.push(() => postgres.stop());
  await postgres.createDatabase("pdaa");
  const databaseUrl = `postgresql://pdaa:${dbPassword}@localhost:${dbPort}/pdaa?sslmode=require`;
  const sql = new Client({ host: "localhost", port: dbPort, user: "pdaa", password: dbPassword, database: "pdaa",
    ssl: { ca, rejectUnauthorized: true } });
  await sql.connect();
  cleanups.push(() => sql.end());
  // From here on, refuse any connection that is not TLS, as a hosted database does.
  writeFileSync(file("database/pg_hba.conf"), "hostssl all all all scram-sha-256\n");
  await sql.query("SELECT pg_reload_conf()");
  const migrations = join(root, "packages/data/prisma/migrations");
  const names = readdirSync(migrations, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  for (const name of names) await sql.query(readFileSync(join(migrations, name, "migration.sql"), "utf8"));
  step(`${names.length} migrations applied to a TLS-only PostgreSQL`);

  // ---- Sign-in keys and the fake AI endpoint, on one HTTPS address --------
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "rehearsal", alg: "RS256", use: "sig" };
  const issuer = `https://localhost:${webPort}/`;
  const audience = "api://rehearsal";
  const aiRequests = [];
  const web = createHttpsServer(tls, (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/keys") return send(200, { keys: [jwk] });
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") return send(404, {});
    let raw = "";
    request.on("data", (chunk) => { raw += chunk; });
    request.on("end", () => {
      const body = JSON.parse(raw);
      const input = JSON.parse(body.messages[1].content);
      aiRequests.push({ authorized: request.headers.authorization === "Bearer rehearsal-key", model: body.model,
        effort: body.reasoning_effort, input });
      // Answer as a careful model would: only what the reply lines state.
      const suggestions = [];
      for (const line of String(input.reply).split("\n")) {
        const [label, value] = line.split(": ");
        const factType = label === "Status" ? "project.status" : "project.forecast";
        if (value && input.allowedFactTypes.includes(factType)) suggestions.push({ factType, value });
      }
      send(200, { choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ suggestions }) } }] });
    });
  }).listen(webPort, "127.0.0.1");
  cleanups.push(() => new Promise((resolve) => { web.closeAllConnections(); web.close(resolve); }));

  // ---- Fake mail server: STARTTLS, sign-in required, keeps what it is given
  const mailPassword = randomBytes(12).toString("hex");
  const emails = [];
  const context = createSecureContext(tls);
  const mail = createTcpServer((socket) => {
    let stream = socket, secure = false, signedIn = false, inData = false, buffer = "", message = null;
    const reply = (line) => stream.write(line + "\r\n");
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (inData) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          message.data = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          emails.push(message);
          message = null;
          reply("250 2.0.0 queued");
          continue;
        }
        const end = buffer.indexOf("\r\n");
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const command = line.toUpperCase();
        if (command.startsWith("EHLO")) reply(secure ? "250-localhost\r\n250 AUTH PLAIN" : "250-localhost\r\n250 STARTTLS");
        else if (command === "STARTTLS" && !secure) {
          reply("220 ready");
          socket.removeListener("data", onData);
          stream = new TLSSocket(socket, { isServer: true, secureContext: context });
          secure = true;
          stream.on("data", onData);
          stream.on("error", () => {});
        } else if (!secure) reply("530 5.7.0 STARTTLS required");
        else if (command.startsWith("AUTH PLAIN ")) {
          const [, user, pass] = Buffer.from(line.slice(11), "base64").toString("utf8").split("\0");
          signedIn = user === "rehearsal" && pass === mailPassword;
          reply(signedIn ? "235 2.7.0 accepted" : "535 5.7.8 rejected");
        } else if (command === "QUIT") { reply("221 bye"); stream.end(); return; }
        else if (!signedIn) reply("530 5.7.0 sign in first");
        else if (command.startsWith("MAIL FROM:")) { message = { from: line.slice(10), to: [], secure: true }; reply("250 ok"); }
        else if (command.startsWith("RCPT TO:") && message) { message.to.push(line.slice(8).replace(/[<>]/gu, "")); reply("250 ok"); }
        else if (command === "DATA" && message) { inData = true; reply("354 go ahead"); }
        else if (command === "RSET") { message = null; reply("250 ok"); }
        else reply("502 not implemented");
      }
    };
    socket.on("data", onData);
    socket.on("error", () => {});
    reply("220 localhost rehearsal mail");
  }).listen(mailPort, "127.0.0.1");
  cleanups.push(() => new Promise((resolve) => mail.close(resolve)));

  // ---- People and settings -------------------------------------------------
  // Requests are sent on working days in the owner's time zone, so the
  // rehearsal uses a time zone where the next quarter of an hour is a weekday.
  const weekday = (zone, at) => !["Sat", "Sun"].includes(new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" }).format(at));
  const timeZone = ["Asia/Kolkata", "Pacific/Honolulu", "Pacific/Kiritimati"]
    .find((zone) => weekday(zone, Date.now()) && weekday(zone, Date.now() + 900_000));
  if (!timeZone) throw new Error("It is the weekend everywhere, and requests are sent on working days. Run the rehearsal on a weekday.");
  const admin = { subject: randomUUID(), email: "asha.admin@example.test", roles: ["system_admin", "pmo_admin"] };
  const manager = { subject: randomUUID(), email: "meera.pm@example.test", roles: ["project_manager"] };
  const token = (person) => new SignJWT({ oid: person.subject, roles: person.roles })
    .setProtectedHeader({ alg: "RS256", kid: "rehearsal" }).setSubject("pairwise-" + person.subject)
    .setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime("30m").sign(privateKey);
  const roleMap = Object.fromEntries(["system_admin", "pmo_admin", "project_manager", "leadership", "contributor"].map((role) => [role, [role]]));
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, NODE_EXTRA_CA_CERTS: file("ca.pem"),
    NODE_ENV: "production", DEPLOYMENT_MODE: "pilot", DATA_MODE: "customer", AUTH_MODE: "oidc",
    CUSTOMER_ID: randomUUID(), APP_ORIGIN: "https://rehearsal.example.test", API_HOST: "127.0.0.1", API_PORT: String(apiPort),
    PDAA_DATABASE_URL: databaseUrl, PDAA_DB_CA_FILE: file("ca.pem"), ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    OIDC_ISSUER: issuer, OIDC_JWKS_URI: issuer + "keys", OIDC_CLIENT_ID: "rehearsal-web", OIDC_AUDIENCE: audience,
    OIDC_SUBJECT_CLAIM: "oid", OIDC_GROUPS_CLAIM: "roles", OIDC_GROUP_ROLE_MAP: JSON.stringify(roleMap),
    PILOT_ROLE_MAP: JSON.stringify({ ["sub:" + admin.subject]: ["pmo_admin"] }),
    PILOT_CUSTOMER_NAME: "Rehearsal Ltd", PILOT_PORTFOLIO_NAME: "Client delivery",
    SHADOW_MODE: "false", PDAA_SHADOW_CONNECTORS: "jira",
    PILOT_MAIL_HOST: "localhost", PILOT_MAIL_PORT: String(mailPort), PILOT_MAIL_USERNAME: "rehearsal",
    PILOT_MAIL_PASSWORD: mailPassword, PILOT_MAIL_FROM: "DoNotReply@rehearsal.example.test",
    PILOT_TIME_ZONE: timeZone,
    PILOT_PEOPLE: JSON.stringify([admin, manager].map(({ email, subject }) => ({ email, subject, timeZone }))),
    PILOT_AI_ENDPOINT: `https://localhost:${webPort}/v1/chat/completions`, PILOT_AI_MODEL: "rehearsal-model", PILOT_AI_KEY: "rehearsal-key",
    PILOT_AI_REASONING_EFFORT: "none",
  };
  const run = (script) => execFileSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" });
  check(/Update requests enabled\./u.test(run("scripts/pilot-setup.mjs")), "pilot:setup opened the update-request gate");
  check(/Update requests already enabled\./u.test(run("scripts/pilot-setup.mjs")), "pilot:setup left the open gate as it was when run again");
  const service = spawn(process.execPath, ["scripts/pilot-start.mjs"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  service.stdout.on("data", (chunk) => { output += chunk; });
  service.stderr.on("data", (chunk) => { output += chunk; });
  cleanups.push(() => new Promise((resolve) => { service.once("exit", resolve); service.kill("SIGTERM"); }));
  const api = `http://127.0.0.1:${apiPort}/api`;
  const call = async (person, method, path, body) => {
    const response = await fetch(api + path, {
      method, headers: { authorization: "Bearer " + (await token(person)), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const expect = async (status, person, method, path, body) => {
    const response = await call(person, method, path, body);
    if (response.status !== status) throw new Error(`${method} ${path} answered ${response.status}, expected ${status}`);
    return response.body;
  };
  for (let waited = 0; ; waited += 1) {
    if (waited > 90 || service.exitCode !== null) throw new Error("The service did not start:\n" + output);
    if (await fetch(api + "/health/ready").then((response) => response.ok, () => false)) break;
    await sleep(1000);
  }
  check(/Update requests: 2 mailbox\(es\), 1 reply reviewer\(s\), reply reader configured, email on\./u.test(output),
    "pilot:start prepared the mail, time-zone, invitation and reply-reader settings");

  // ---- The story -----------------------------------------------------------
  const setup = await expect(200, admin, "GET", "/project-setup");
  const portfolioId = setup.portfolios[0].id;
  // The project manager signs in with an app role and is granted the portfolio.
  await expect(204, admin, "POST", "/access-grants", { subject: manager.subject, scopeType: "portfolio", scopeId: portfolioId, role: "project_manager" });
  const { csv: template } = await expect(200, admin, "GET", `/portfolios/${portfolioId}/project-import-template`);
  const header = template.split("\r\n")[0];
  const columns = header.split(",");
  const row = (cells) => columns.map((column) => cells[column] ?? "").join(",");
  const csv = [header,
    row({ "Project code": "CRM-01", "Project name": "CRM rollout", "Reported status": "Green", "Project manager": "Meera Iyer",
      "Project manager email": "Meera.PM@example.test", "Planned end date": "2027-03-01", "Last update date": "2026-12-01", "Last update note": "Design signed off" }),
    row({ "Project code": "OPS-02", "Project name": "Service desk move", "Reported status": "Amber", "Project manager": "Asha Admin",
      "Project manager email": admin.email, "Planned end date": "2027-02-01" }),
    row({ "Project code": "WEB-03", "Project name": "Website refresh", "Reported status": "Green", "Project manager": "Someone Else",
      "Project manager email": "someone.else@example.test" }),
  ].join("\r\n") + "\r\n";
  const imported = [];
  for (const line of [2, 3, 4]) imported.push(await expect(201, admin, "POST", `/portfolios/${portfolioId}/project-imports`, { csv, line }));
  check(imported.every((item) => item.outcome === "IMPORTED" && item.warnings.length === 0), "three projects imported from a CSV file");
  const [crm, ops, web3] = imported.map((item) => item.projectId);
  const ask = (projectId) => expect(200, admin, "POST", `/portfolios/${portfolioId}/update-requests`, { projectId });
  check((await ask(web3)).outcome === "OWNER_HAS_NO_MAILBOX", "a project whose manager is not in the people list is not asked");
  check((await ask(crm)).outcome === "TOO_SOON", "a project imported a moment ago is not asked yet");
  check((await call(manager, "POST", `/portfolios/${portfolioId}/update-requests`, { projectId: crm })).status === 404,
    "a project manager cannot ask for updates");
  console.log("      waiting a minute, until the projects can be asked…");
  await sleep(63_000);
  const asked = await ask(crm);
  check(asked.outcome === "REQUESTED" && asked.message.startsWith("Meera Iyer has been asked"), "the project manager is asked for an update on CRM-01");
  check((await ask(ops)).outcome === "REQUESTED", "the administrator, who manages OPS-02, is asked too");
  check((await ask(crm)).outcome === "REQUESTED", "asking again while the request is open is accepted");
  console.log("      waiting for the worker to send (it runs once a minute)…");
  for (let waited = 0; emails.length < 2; waited += 1) {
    if (waited > 240) throw new Error(`Only ${emails.length} email(s) arrived:\n` + output);
    await sleep(1000);
  }
  step("two emails arrived, one per request");
  const locators = {};
  const read = (email) => {
    // A long link is wrapped in transit (quoted-printable); a mail program joins it again.
    const text = email.data.replace(/=\r\n/gu, "").replace(/=([0-9A-F]{2})/gu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    const link = /https:\/\/rehearsal\.example\.test\/update-requests\/([0-9a-f-]{36})/u.exec(text);
    if (!email.secure || !link || email.to.length !== 1 || !/^Subject: Project update requested\r?$/mu.test(text) ||
        !/^From: DoNotReply@rehearsal\.example\.test\r?$/mu.test(text))
      throw new Error("An email was not as expected:\n" + text);
    if (/CRM|OPS|Meera|Asha|Green|Amber/u.test(text)) throw new Error("An email carries project details");
    return link[1];
  };
  for (const email of emails) locators[email.to[0]] = read(email);
  check(locators[manager.email] && locators[admin.email], "each went over TLS to the owner's mailbox, with a sign-in link and no project details");

  const invitation = await expect(200, manager, "GET", `/project-update-invitations/${locators[manager.email]}`);
  check(invitation.project.code === "CRM-01" && invitation.requiredFacts.length === 2, "the project manager opens the request after signing in");
  check((await call(admin, "GET", `/project-update-invitations/${locators[manager.email]}`)).status === 404,
    "someone else who has the link cannot open it");
  const reply = "Status: Amber\nForecast: 2027-03-15\nThe vendor contract with Northwind slipped two weeks; budget is 1.2m.";
  const receipt = await expect(201, manager, "POST", `/project-update-invitations/${locators[manager.email]}/responses`,
    { text: reply, idempotencyKey: "rehearsal-1" });
  step("the project manager replies on the link");

  const selection = await expect(200, admin, "POST", "/platform/reply-provider/selection", { providerId: "reply-reader", expectedRevision: 0 });
  check(selection.providerId === "reply-reader", "the administrator chooses the reply reader on the platform page");
  const history = JSON.stringify(await expect(200, admin, "GET", `/projects/${crm}/project-update-capture-history`));
  check(history.includes("Northwind") && history.includes('"interpretationAvailable":true'),
    "the project page lists the reply for the administrator, with the reader on offer");
  const reference = { requestId: receipt.requestId, responseId: receipt.responseId };
  const reading = await expect(200, admin, "POST", `/projects/${crm}/project-update-reply-interpretations`, reference);
  check(reading.classification === "AGENT_INFERENCE" && JSON.stringify(reading.suggestions) === JSON.stringify([
    { factType: "project.status", value: "Amber" }, { factType: "project.forecast", value: "2027-03-15" }]),
    "the administrator sees two proposed facts, marked as the reader's inference");
  const sent = aiRequests.at(-1);
  check(sent.authorized && sent.model === "rehearsal-model" && sent.effort === "none" && sent.input.reply === "Status: Amber\nForecast: 2027-03-15" &&
    !JSON.stringify(aiRequests).includes("Northwind"), "the reader was sent the status and forecast lines only, not the rest of the reply");
  const confirmed = await expect(200, admin, "POST", `/projects/${crm}/project-update-fact-confirmations`, { ...reference,
    facts: reading.suggestions.map((fact) => ({ ...fact, expectedRevision: 0 })) });
  check(confirmed.length === 2 && confirmed.every((item) => item.factSatisfied), "the administrator confirms them, and the request is satisfied");
  check((await call(manager, "GET", `/project-update-invitations/${locators[manager.email]}`)).status === 404,
    "the satisfied request is closed");

  // One person can be administrator, owner and reviewer at once, as in a first pilot.
  const own = await expect(200, admin, "GET", `/project-update-invitations/${locators[admin.email]}`);
  check(own.project.code === "OPS-02", "the administrator opens their own request for OPS-02");
  const ownReceipt = await expect(201, admin, "POST", `/project-update-invitations/${locators[admin.email]}/responses`,
    { text: "Status: On track\nWe moved the first two teams.", idempotencyKey: "rehearsal-2" });
  const ownReference = { requestId: ownReceipt.requestId, responseId: ownReceipt.responseId };
  const ownReading = await expect(200, admin, "POST", `/projects/${ops}/project-update-reply-interpretations`, ownReference);
  check(JSON.stringify(ownReading.suggestions) === JSON.stringify([{ factType: "project.status", value: "On track" }]),
    "their reply states a status only, so one fact is proposed and no forecast is invented");
  const [ownConfirmed] = await expect(200, admin, "POST", `/projects/${ops}/project-update-fact-confirmations`, { ...ownReference,
    facts: [{ ...ownReading.suggestions[0], expectedRevision: 0 }] });
  check(ownConfirmed.factSatisfied, "they confirm it; the forecast is still asked for");
  check((await call(admin, "GET", `/project-update-invitations/${locators[admin.email]}`)).status === 200, "so that request stays open");

  // A second request on the same project, as in the next week of a pilot.
  console.log("      waiting a minute, then asking for the next update on CRM-01…");
  await sleep(63_000);
  check((await ask(crm)).outcome === "REQUESTED", "the project manager is asked again");
  for (let waited = 0; emails.length < 3; waited += 1) {
    if (waited > 240) throw new Error(`The second request was not sent:\n` + output);
    await sleep(1000);
  }
  const again = await expect(200, manager, "GET", `/project-update-invitations/${read(emails[2])}`);
  check(emails[2].to[0] === manager.email && again.project.code === "CRM-01" && /Amber/u.test(again.body) && /2027-03-15/u.test(again.body),
    "a third email arrives, and the request shows the status and forecast confirmed last time");
  check(emails.length === 3, "three emails in all: asking twice while a request was open sent nothing extra");
  const { rows: stages } = await sql.query(`SELECT o.state, count(*)::int AS count FROM public."ProjectUpdateOutbox" o GROUP BY o.state ORDER BY o.state`);
  check(JSON.stringify(stages) === JSON.stringify([{ state: "SENT", count: 3 }]), "the database records three sent requests and nothing pending");
}

try {
  await main();
  console.log("\nRehearsal passed.");
} catch (error) {
  failed = true;
  console.error("\nRehearsal FAILED: " + (error instanceof Error ? error.message : String(error)));
} finally {
  for (const cleanup of cleanups.reverse()) await Promise.resolve().then(cleanup).catch(() => {});
  rmSync(folder, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}
