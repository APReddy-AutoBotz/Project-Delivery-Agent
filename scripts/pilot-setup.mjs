// One-time setup of a pilot database, after the migrations have run.
// Usage (with the pilot settings in the environment): pnpm pilot:setup
// Creates the customer record, its update-issuance gate, one portfolio, and a
// portfolio grant for every PMO administrator named by token subject in
// PILOT_ROLE_MAP. On a Supabase database it also removes the public API roles'
// access to the tables. When the update-request mail settings are present it
// opens the update-issuance gate. Safe to run again: it never changes existing
// rows, and an open gate stays as it is.
import { randomUUID } from "node:crypto";
import { createDatabase } from "../packages/data/dist/index.js";
import { loadConfig } from "../packages/platform/dist/index.js";
import { enableUpdateIssuance, readUpdateRequestSettings } from "./pilot-update-requests.mjs";

const config = loadConfig(process.env);
if (config.DEPLOYMENT_MODE !== "pilot")
  throw new Error("pilot:setup runs only with DEPLOYMENT_MODE=pilot");
const name = (value, fallback) => {
  const text = (value ?? fallback).trim();
  if (!text || text.length > 120) throw new Error("Names must have 1 to 120 characters");
  return text;
};
const customerName = name(process.env.PILOT_CUSTOMER_NAME, "Pilot customer");
const portfolioName = name(process.env.PILOT_PORTFOLIO_NAME, "Pilot portfolio");

// Checked before anything is written, so incomplete settings stop the setup.
const updateRequests = readUpdateRequestSettings(process.env, config);

const db = createDatabase(config.database);
try {
  const customerId = config.CUSTOMER_ID;
  await db.customer.upsert({
    where: { id: customerId },
    create: { id: customerId, name: customerName },
    update: {},
  });
  await db.$executeRaw`INSERT INTO public."ProjectUpdateIssuanceGate" ("customerId") VALUES (${customerId}::uuid) ON CONFLICT DO NOTHING`;
  const portfolio =
    (await db.portfolio.findFirst({ where: { customerId }, orderBy: { id: "asc" } })) ??
    (await db.portfolio.create({ data: { id: randomUUID(), customerId, name: portfolioName } }));
  // A Supabase database gives its public API roles access to every new table in
  // the public schema. This product never uses that API, so that access is removed.
  const apiRoles = (
    await db.$queryRaw`SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role') ORDER BY rolname`
  ).map((row) => row.rolname);
  if (apiRoles.length) {
    const roles = apiRoles.map((role) => `"${role}"`).join(", ");
    for (const objects of ["TABLES", "SEQUENCES", "FUNCTIONS"]) {
      await db.$executeRawUnsafe(`REVOKE ALL ON ALL ${objects} IN SCHEMA public FROM ${roles}`);
      await db.$executeRawUnsafe(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${objects} FROM ${roles}`,
      );
    }
    await db.$executeRawUnsafe("REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC");
    await db.$executeRawUnsafe("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC");
  }
  let grants = 0;
  for (const [subject, roles] of config.pilotRoles.subjects) {
    if (!roles.includes("pmo_admin")) continue;
    const key = { customerId, subject, scopeType: "portfolio", scopeId: portfolio.id };
    await db.accessGrant.upsert({
      where: { customerId_subject_scopeType_scopeId: key },
      create: { ...key, role: "pmo_admin" },
      update: {},
    });
    grants += 1;
  }
  const opened = updateRequests ? await enableUpdateIssuance(db, customerId) : false;
  console.log(
    `Pilot database ready: customer "${customerName}", portfolio "${portfolio.name}", ${grants} PMO administrator grant(s).` +
      (apiRoles.length ? ` Public API roles closed: ${apiRoles.join(", ")}.` : "") +
      (updateRequests ? ` Update requests ${opened ? "enabled" : "already enabled"}.` : ""),
  );
} finally {
  await db.$disconnect();
}
