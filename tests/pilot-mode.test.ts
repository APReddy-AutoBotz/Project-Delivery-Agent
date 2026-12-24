import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { generateKeyPair, SignJWT } from "jose";
import {
  IdentityService,
  loadConfig,
  loadDatabaseConfig,
  migrationDatabaseUrl,
} from "../packages/platform/src/index.js";

// Pilot deployment: a hosted service for real data, configured from the host's
// environment. TR-DEP-003, NFR-SEC-003/005, TR-AUTH-001.
const dir = mkdtempSync(join(tmpdir(), "pdaa-pilot-"));
const caFile = join(dir, "ca.pem");
writeFileSync(caFile, "-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const secret = "Pw-" + randomBytes(12).toString("hex");
const fixture = (): NodeJS.ProcessEnv => ({
  NODE_ENV: "production",
  DEPLOYMENT_MODE: "pilot",
  AUTH_MODE: "oidc",
  DATA_MODE: "customer",
  CUSTOMER_ID: "10000000-0000-4000-8000-000000000001",
  APP_ORIGIN: "https://pilot.example.test",
  PDAA_DATABASE_URL: `postgresql://app.user:${secret}@db.example.test:6543/pdaa?sslmode=require`,
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  OIDC_ISSUER: "https://identity.example.test/",
  OIDC_JWKS_URI: "https://identity.example.test/.well-known/jwks.json",
  OIDC_CLIENT_ID: "pdaa-web",
  OIDC_AUDIENCE: "https://pilot.example.test/api",
});
const failure = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("Pilot deployment configuration", () => {
  it("accepts a hosted database URL and environment secrets, with TLS always verified", () => {
    const config = loadConfig(fixture());
    expect(config.DEPLOYMENT_MODE).toBe("pilot");
    expect(config.database).toMatchObject({
      host: "db.example.test",
      port: 6543,
      database: "pdaa",
      user: "app.user",
      password: secret,
      ssl: { rejectUnauthorized: true },
    });
    expect(config.SHADOW_MODE).toBe("true");
    expect(new URL(config.PDAA_DATABASE_URL).search).toBe("");
    const migration = new URL(migrationDatabaseUrl(loadDatabaseConfig(fixture())));
    expect(migration.searchParams.get("sslmode")).toBe("require");
    expect(migration.searchParams.get("sslaccept")).toBe("strict");
  });

  it("accepts the channel_binding option that some providers add to their URL", () => {
    const url = (extra: string) => `postgresql://app:${secret}@db.example.test/pdaa?sslmode=require${extra}`;
    const database = (extra: string) => loadConfig({ ...fixture(), PDAA_DATABASE_URL: url(extra) }).database;
    expect(database("&channel_binding=require")).toMatchObject({ enableChannelBinding: true, ssl: { rejectUnauthorized: true } });
    expect(database("&channel_binding=prefer")).toMatchObject({ enableChannelBinding: true });
    expect(database("&channel_binding=disable")).not.toHaveProperty("enableChannelBinding");
    expect(database("")).not.toHaveProperty("enableChannelBinding");
    expect(failure(() => database("&channel_binding=other"))).toBeInstanceOf(Error);
    expect(new URL(loadConfig({ ...fixture(), PDAA_DATABASE_URL: url("&channel_binding=require") }).PDAA_DATABASE_URL).search).toBe("");
  });

  it("reads the provider's certificate authority from a file and passes it to migrations", () => {
    const env = { ...fixture(), PDAA_DB_CA_FILE: caFile };
    const config = loadConfig(env);
    expect(config.database.ssl).toMatchObject({ rejectUnauthorized: true });
    expect((config.database.ssl as { ca?: string }).ca).toContain("BEGIN CERTIFICATE");
    expect(new URL(migrationDatabaseUrl(loadDatabaseConfig(env))).searchParams.get("sslcert")).toBe(caFile);
    expect(failure(() => loadConfig({ ...fixture(), PDAA_DB_CA_FILE: join(dir, "missing") }))).toBeInstanceOf(Error);
  });

  it("refuses anything but production, customer data, OIDC sign-in and verified TLS", () => {
    for (const change of [
      { NODE_ENV: "development" },
      { NODE_ENV: "test" },
      { DATA_MODE: "synthetic" },
      { AUTH_MODE: "development", SESSION_SECRET: randomBytes(48).toString("base64url") },
      { SESSION_SECRET: randomBytes(48).toString("base64url") },
      { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
      { APP_ORIGIN: "http://pilot.example.test" },
      { OIDC_ISSUER: "http://identity.example.test/" },
      { OIDC_JWKS_URI: undefined },
      { OIDC_AUDIENCE: "pdaa-web" },
    ])
      expect(failure(() => loadConfig({ ...fixture(), ...change })), JSON.stringify(Object.keys(change))).toBeInstanceOf(Error);
  });

  it("refuses database URLs that weaken TLS, add options or mix in file settings, without repeating them", () => {
    for (const url of [
      undefined,
      "not a url",
      `mysql://app:${secret}@db.example.test/pdaa`,
      `postgresql://app:${secret}@db.example.test/pdaa?sslmode=disable`,
      `postgresql://app:${secret}@db.example.test/pdaa?sslmode=prefer`,
      `postgresql://app:${secret}@db.example.test/pdaa?sslmode=require&options=-c%20role%3Dother`,
      `postgresql://app:${secret}@db.example.test/pdaa?host=elsewhere.example.test`,
      `postgresql://app:${secret}@db.example.test/`,
      `postgresql://app:${secret}@db.example.test/pdaa/extra`,
      `postgresql://app@db.example.test/pdaa`,
      `postgresql://:${secret}@db.example.test/pdaa`,
      `postgresql://app:${secret}@db.example.test/pdaa#fragment`,
    ]) {
      const error = failure(() => loadConfig({ ...fixture(), PDAA_DATABASE_URL: url }));
      expect(error, String(url)).toBeInstanceOf(Error);
      expect(inspect(error)).not.toContain(secret);
    }
    for (const extra of [
      { PDAA_DB_HOST: "database" },
      { PDAA_DB_NAME: "pdaa" },
      { PDAA_DB_USER: "pdaa_api" },
      { PDAA_DB_PASSWORD_FILE: caFile },
    ])
      expect(failure(() => loadConfig({ ...fixture(), ...extra }))).toBeInstanceOf(Error);
  });

  it("keeps the customer and local modes closed to pilot settings", () => {
    // A URL is still refused for a customer deployment, and the role map is pilot-only.
    expect(failure(() => loadDatabaseConfig({ ...fixture(), DEPLOYMENT_MODE: "customer" }))).toBeInstanceOf(Error);
    expect(
      failure(() =>
        loadConfig({
          NODE_ENV: "test",
          AUTH_MODE: "oidc",
          DATA_MODE: "synthetic",
          CUSTOMER_ID: "10000000-0000-4000-8000-000000000001",
          PDAA_DATABASE_URL: "postgresql://pdaa:fixture@127.0.0.1:55432/pdaa_test",
          ENCRYPTION_KEY: randomBytes(32).toString("base64"),
          OIDC_ISSUER: "https://identity.example.test",
          OIDC_JWKS_URI: "https://identity.example.test/keys",
          OIDC_AUDIENCE: "pdaa",
          OIDC_CLIENT_ID: "web",
          PILOT_ROLE_MAP: JSON.stringify({ "sub:someone": ["system_admin"] }),
        }),
      ),
    ).toBeInstanceOf(Error);
  });

  it("refuses malformed role maps without repeating their values", () => {
    const canary = randomBytes(16).toString("hex");
    for (const mapping of [
      "{",
      JSON.stringify({ [canary]: ["pmo_admin"] }),
      JSON.stringify({ ["sub:" + canary]: [canary] }),
      JSON.stringify({ ["sub:" + canary]: [] }),
      JSON.stringify({ ["email:" + canary + "@example.test"]: "pmo_admin" }),
      JSON.stringify([canary]),
      "null",
    ]) {
      const error = failure(() => loadConfig({ ...fixture(), PILOT_ROLE_MAP: mapping }));
      expect(error, mapping).toBeInstanceOf(Error);
      expect(inspect(error)).not.toContain(canary);
    }
  });
});

describe("Pilot sign-in roles", () => {
  const sign = async (
    privateKey: CryptoKey,
    claims: Record<string, unknown>,
    subject: string,
    env: NodeJS.ProcessEnv,
  ) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256" })
      .setSubject(subject)
      .setIssuer(env.OIDC_ISSUER!)
      .setAudience(env.OIDC_AUDIENCE!)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);

  it("gives roles by token subject, by verified email, and by a renamed groups claim", async () => {
    const key = await generateKeyPair("RS256");
    const env = {
      ...fixture(),
      OIDC_GROUPS_CLAIM: "https://pilot.example.test/groups",
      OIDC_GROUP_ROLE_MAP: JSON.stringify({ leaders: ["leadership"] }),
      PILOT_ROLE_MAP: JSON.stringify({
        "sub:auth|owner-1": ["system_admin", "pmo_admin"],
        "email:Pm@Firm.example": ["project_manager"],
      }),
    };
    const identity = new IdentityService(loadConfig(env), async () => key.publicKey);
    const roles = async (claims: Record<string, unknown>, subject: string) =>
      (await identity.authenticate(await sign(key.privateKey, claims, subject, env))).roles;

    expect(await roles({}, "auth|owner-1")).toEqual(["system_admin", "pmo_admin"]);
    expect(await roles({ email: "pm@firm.example", email_verified: true }, "auth|pm-7")).toEqual(["project_manager"]);
    expect(await roles({ "https://pilot.example.test/groups": ["leaders", "constructor"] }, "auth|lead-2")).toEqual(["leadership"]);
    // Not listed, an unverified email, the default claim name, or a subject that only looks like an email key.
    expect(await roles({}, "auth|stranger")).toEqual([]);
    expect(await roles({ email: "pm@firm.example" }, "auth|pm-8")).toEqual([]);
    expect(await roles({ email: "pm@firm.example", email_verified: "true" }, "auth|pm-9")).toEqual([]);
    expect(await roles({ groups: ["leaders"] }, "auth|lead-3")).toEqual([]);
    expect(await roles({}, "email:pm@firm.example")).toEqual([]);
  });

  it("can identify people by Microsoft Entra object ID and take roles from app roles", async () => {
    const key = await generateKeyPair("RS256");
    const oid = "0b6f4c1e-2a3d-4e5f-8a9b-1c2d3e4f5a6b";
    const env = {
      ...fixture(),
      OIDC_SUBJECT_CLAIM: "oid",
      OIDC_GROUPS_CLAIM: "roles",
      OIDC_GROUP_ROLE_MAP: JSON.stringify({ pmo_admin: ["pmo_admin"], leadership: ["leadership"] }),
      PILOT_ROLE_MAP: JSON.stringify({ ["sub:" + oid]: ["system_admin"] }),
    };
    const identity = new IdentityService(loadConfig(env), async () => key.publicKey);
    const actor = await identity.authenticate(
      await sign(key.privateKey, { oid, roles: ["pmo_admin", "unknown_role"] }, "pairwise-subject-for-this-app", env),
    );
    expect(actor.subject).toBe(oid);
    expect(actor.roles.sort()).toEqual(["pmo_admin", "system_admin"]);
    // A token without the chosen claim is refused, and only the two immutable identifiers are accepted.
    await expect(identity.authenticate(await sign(key.privateKey, {}, "pairwise-subject", env))).rejects.toThrow();
    await expect(identity.authenticate(await sign(key.privateKey, { oid: 42 }, "pairwise-subject", env))).rejects.toThrow();
    for (const claim of ["email", "preferred_username", "upn", ""])
      expect(failure(() => loadConfig({ ...fixture(), OIDC_SUBJECT_CLAIM: claim })), claim).toBeInstanceOf(Error);
  });

  it("still requires a valid signature, issuer and audience", async () => {
    const key = await generateKeyPair("RS256");
    const other = await generateKeyPair("RS256");
    const env = { ...fixture(), PILOT_ROLE_MAP: JSON.stringify({ "sub:auth|owner-1": ["system_admin"] }) };
    const identity = new IdentityService(loadConfig(env), async () => key.publicKey);
    await expect(identity.authenticate(await sign(other.privateKey, {}, "auth|owner-1", env))).rejects.toThrow();
    await expect(
      identity.authenticate(await sign(key.privateKey, {}, "auth|owner-1", { ...env, OIDC_AUDIENCE: "someone-else" })),
    ).rejects.toThrow();
    await expect(
      identity.authenticate(await sign(key.privateKey, {}, "auth|owner-1", { ...env, OIDC_ISSUER: "https://other.example.test/" })),
    ).rejects.toThrow();
  });
});
