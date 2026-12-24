// One-time setup of a pilot database, after the migrations have run.
// Usage (with the pilot settings in the environment): pnpm pilot:setup
// Creates the customer record, its update-issuance gate, one portfolio, and a
// portfolio grant for every PMO administrator named by token subject in
// PILOT_ROLE_MAP. Safe to run again: it never changes existing rows.
import { randomUUID } from "node:crypto";
import { createDatabase } from "../packages/data/dist/index.js";
import { loadConfig } from "../packages/platform/dist/index.js";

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
  console.log(
    `Pilot database ready: customer "${customerName}", portfolio "${portfolio.name}", ${grants} PMO administrator grant(s).`,
  );
} finally {
  await db.$disconnect();
}
