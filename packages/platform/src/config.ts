import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { z } from "zod";
import { roleSchema, canonicalSubjectSchema, projectUpdateNamedTimeZoneSchema, projectUpdateZoneConfigurationSchema, projectUpdateCaptureConfigurationSchema, type ProjectUpdateCaptureConfiguration, type ProjectUpdateZoneConfiguration, type Role } from "@pdaa/domain";
import { projectReportScheduleSchema, type ProjectReportSchedule } from "@pdaa/domain";
import { assertSyntheticDatabaseUrl } from "./database-target.js";
import { outboundActions, outboundConnectors } from "./outbound.js";
import { projectUpdateMailConfigurationSchema, type ProjectUpdateMailConfiguration } from "./project-update-mail.js";

const shadowList = <const T extends readonly [string, ...string[]]>(values: T) =>
  z.string().default("").transform((value) => value === "" ? [] : value.split(",").map((entry) => entry.trim()))
    .pipe(z.array(z.enum(values)).max(values.length).refine((entries) => new Set(entries).size === entries.length));

const optionalRetentionHours = z.preprocess(
  (value) => value === "" ? undefined : value,
  z.string().regex(/^[1-9][0-9]{0,4}$/u).transform(Number).pipe(z.int().min(1).max(87600)).optional(),
);

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  DEPLOYMENT_MODE: z.enum(["local", "customer", "pilot"]).default("local"),
  AUTH_MODE: z.enum(["oidc", "development"]).default("oidc"),
  DATA_MODE: z.enum(["synthetic", "customer"]).default("customer"),
  CUSTOMER_ID: z.uuid(),
  PDAA_DATABASE_URL: z.string().min(1).optional(),
  PDAA_DB_HOST: z
    .string()
    .regex(/^[A-Za-z0-9.:-]+$/)
    .optional(),
  PDAA_DB_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  PDAA_DB_NAME: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/)
    .optional(),
  PDAA_DB_USER: z
    .string()
    .regex(/^[A-Za-z0-9_]+$/)
    .optional(),
  PDAA_DB_PASSWORD_FILE: z.string().min(1).optional(),
  PDAA_DB_CA_FILE: z.string().min(1).optional(),
  API_PORT: z.coerce.number().int().min(0).max(65535).default(3001),
  API_HOST: z.string().default("127.0.0.1"),
  APP_ORIGIN: z.url().default("http://localhost:5173"),
  ENCRYPTION_KEY: z.string().regex(/^[A-Za-z0-9+/]{43}=$/),
  CREDENTIAL_KEY_ID: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).default("primary"),
  CREDENTIAL_KEYRING_FILE: z.string().min(1).optional(),
  CONNECTOR_TASK_KEYS_FILE: z.string().min(1).optional(),
  PROJECT_UPDATE_TASK_KEYS_FILE: z.string().min(1).optional(),
  PROJECT_UPDATE_ZONES_FILE: z.string().min(1).optional(),
  PROJECT_UPDATE_CAPTURE_FILE: z.string().min(1).optional(),
  PROJECT_UPDATE_SMTP_FILE: z.string().min(1).optional(),
  PROJECT_UPDATE_SERVICE_SUBJECT: z.string().min(1).max(256).optional(),
  PROJECT_REPORT_SCHEDULE_FILE: z.string().min(1).optional(),
  PROJECT_REPORT_TASK_KEYS_FILE: z.string().min(1).optional(),
  PROJECT_REPORT_RETENTION_HOURS: optionalRetentionHours,
  FACT_STATEMENT_RETENTION_HOURS: optionalRetentionHours,
  AI_AUDIT_RETENTION_HOURS: optionalRetentionHours,
  IDENTITY_AUDIT_RETENTION_HOURS: optionalRetentionHours,
  INTERNAL_API_URL: z.url().optional(),
  JIRA_OAUTH_CLIENT_ID: z.string().min(1).optional(),
  JIRA_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
  JIRA_OAUTH_CLIENT_SECRET_FILE: z.string().min(1).optional(),
  SESSION_SECRET: z.string().min(43).optional(),
  SHADOW_MODE: z.enum(["true", "false"]).default("true"),
  PDAA_SHADOW_CONNECTORS: shadowList(outboundConnectors),
  PDAA_SHADOW_ACTIONS: shadowList(outboundActions),
  OIDC_ISSUER: z.url().optional(),
  OIDC_JWKS_URI: z.url().optional(),
  OIDC_AUDIENCE: z.string().min(1).optional(),
  OIDC_CLIENT_ID: z.string().min(1).optional(),
  OIDC_SCOPE: z
    .string()
    .regex(/^[A-Za-z0-9:._/-]+(?: [A-Za-z0-9:._/-]+)*$/)
    .default("openid profile"),
  OIDC_RESOURCE: z.url().optional(),
  OIDC_GROUP_ROLE_MAP: z.string().default("{}"),
  // The name of the token claim that lists the person's groups. Providers differ.
  OIDC_GROUPS_CLAIM: z.string().regex(/^[A-Za-z0-9:/._-]{1,128}$/).default("groups"),
  // Which immutable token claim identifies a person. Microsoft Entra's "oid" is the
  // user's object ID, which an administrator can look up before the person signs in.
  OIDC_SUBJECT_CLAIM: z.enum(["sub", "oid"]).default("sub"),
  // Pilot deployments only: roles for named people, for a sign-in service with no groups.
  PILOT_ROLE_MAP: z.string().min(1).max(16384).optional(),
  // Pilot deployments only: the people who can be sent an update request.
  PILOT_PEOPLE: z.string().min(1).max(65536).optional(),
});

export type DatabaseTransport = {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  options?: string;
  /** Bind password authentication to the TLS session when the server offers it. */
  enableChannelBinding?: true;
  ssl:
    | false
    | {
        rejectUnauthorized: true;
        ca?: string;
        checkServerIdentity?: typeof checkServerIdentity;
      };
};
export type Config = z.infer<typeof schema> & {
  PDAA_DATABASE_URL: string;
  database: DatabaseTransport;
  groupRoles: Record<string, Role[]>;
  pilotRoles: PilotRoles;
  pilotPeople: PilotPerson[];
  credentialKeys: { currentKeyId: string; keys: Record<string, string> };
  connectorTaskKeys: { currentKeyId: string; keys: Record<string, string> } | null;
  projectUpdateTaskKeys: { currentKeyId: string; keys: Record<string, string> } | null;
  projectUpdateServiceSubject: string | null;
  projectUpdateZones: ProjectUpdateZoneConfiguration | null;
  projectUpdateCapture: ProjectUpdateCaptureConfiguration | null;
  projectUpdateMail: ProjectUpdateMailConfiguration | null;
  projectReportSchedule: ProjectReportSchedule | null;
  projectReportTaskKeys: { currentKeyId: string; keys: Record<string, string> } | null;
};

/** Roles given to named people in a pilot deployment, by token subject or verified email. */
export type PilotRoles = { subjects: Map<string, Role[]>; emails: Map<string, Role[]> };

const pilotRoleMapSchema = z.record(
  z.string().regex(/^(?:sub|email):.{1,320}$/u),
  z.array(roleSchema).min(1).max(8),
);

function parsePilotRoles(value: string | undefined, pilot: boolean): PilotRoles {
  const roles: PilotRoles = { subjects: new Map(), emails: new Map() };
  if (value === undefined) return roles;
  if (!pilot) throw new Error("PILOT_ROLE_MAP is only read in a pilot deployment");
  let entries: Record<string, Role[]>;
  try {
    entries = pilotRoleMapSchema.parse(JSON.parse(value));
  } catch {
    throw new Error("Invalid pilot role mapping");
  }
  for (const [key, mapped] of Object.entries(entries)) {
    if (key.startsWith("sub:")) roles.subjects.set(key.slice(4), mapped);
    else roles.emails.set(key.slice(6).toLowerCase(), mapped);
  }
  return roles;
}

/**
 * A person who can be sent an update request in a pilot deployment: the email
 * address a tracker names them by, the account ID they sign in with (the token
 * subject), and the time zone their requests are timed in.
 */
export type PilotPerson = { email: string; subject: string; timeZone: string };

const pilotPeopleSchema = z.array(z.strictObject({
  email: z.email().max(200),
  subject: canonicalSubjectSchema,
  timeZone: projectUpdateNamedTimeZoneSchema,
})).max(200);

function parsePilotPeople(value: string | undefined, pilot: boolean): PilotPerson[] {
  if (value === undefined) return [];
  if (!pilot) throw new Error("PILOT_PEOPLE is only read in a pilot deployment");
  let people: PilotPerson[];
  try {
    people = pilotPeopleSchema.parse(JSON.parse(value))
      .map((person) => ({ ...person, email: person.email.toLowerCase() }));
  } catch {
    throw new Error("Invalid pilot people list");
  }
  // One mailbox per account and one account per mailbox, as the mail settings require.
  if (new Set(people.map((person) => person.email)).size !== people.length ||
      new Set(people.map((person) => person.subject)).size !== people.length)
    throw new Error("Invalid pilot people list");
  return people;
}

export function readSecretFile(path: string, key: string): string {
  try {
    const value = readFileSync(path, "utf8").replace(/\r?\n$/, "");
    if (!value || value.includes("\0")) throw new Error();
    return value;
  } catch {
    throw new Error(`Secret file unavailable: ${key}`);
  }
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  if (
    env.AUTH_MODE === "development" &&
    (env.NODE_ENV === "production" ||
      env.DATA_MODE !== "synthetic" ||
      (env.DEPLOYMENT_MODE && env.DEPLOYMENT_MODE !== "local"))
  )
    throw new Error(
      "Development identity requires non-production local synthetic data",
    );
  const values = { ...env };
  for (const key of ["ENCRYPTION_KEY", "SESSION_SECRET", "JIRA_OAUTH_CLIENT_SECRET"]) {
    if (env[key] !== undefined && env[`${key}_FILE`] !== undefined)
      throw new Error(`Conflicting secret configuration: ${key}`);
    if (env[`${key}_FILE`] !== undefined)
      values[key] = readSecretFile(env[`${key}_FILE`]!, key);
  }
  const parsed = schema.safeParse(values);
  if (!parsed.success)
    throw new Error(
      "Invalid configuration keys: " +
        [...new Set(parsed.error.issues.map((i) => i.path.join(".")))].join(
          ", ",
        ),
    );
  const c = parsed.data;
  // A pilot deployment is a hosted service for real data: production, OIDC
  // sign-in, verified TLS, with secrets and the database URL taken from the
  // host's environment instead of mounted files.
  const pilot = c.DEPLOYMENT_MODE === "pilot";
  if (
    pilot &&
    (c.NODE_ENV !== "production" ||
      c.DATA_MODE !== "customer" ||
      c.AUTH_MODE !== "oidc" ||
      env.SESSION_SECRET ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
  )
    throw new Error(
      "Pilot deployment requires production, customer data, OIDC sign-in and verified TLS",
    );
  // Pilot track: email may be switched on, but Jira write-back stays in shadow mode.
  if (pilot && c.SHADOW_MODE === "false" && !c.PDAA_SHADOW_CONNECTORS.includes("jira"))
    throw new Error("Pilot deployment requires PDAA_SHADOW_CONNECTORS=jira when SHADOW_MODE is false");
  if (
    c.NODE_ENV === "production" &&
    !pilot &&
    (c.DEPLOYMENT_MODE !== "customer" ||
      !env.ENCRYPTION_KEY_FILE ||
      c.PDAA_DATABASE_URL ||
      env.SESSION_SECRET ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
  )
    throw new Error(
      "Production requires customer deployment, separated file secrets and verified TLS",
    );
  if (
    c.NODE_ENV === "production" &&
    !pilot &&
    (c.JIRA_OAUTH_CLIENT_ID || c.JIRA_OAUTH_CLIENT_SECRET) &&
    !env.JIRA_OAUTH_CLIENT_SECRET_FILE
  )
    throw new Error(
      "Production Jira OAuth requires a mounted client secret file",
    );
  if (c.AUTH_MODE === "development" && !c.SESSION_SECRET)
    throw new Error("Development identity requires SESSION_SECRET");
  if (Buffer.from(c.ENCRYPTION_KEY, "base64").length !== 32)
    throw new Error("Invalid encryption key");

  const secretJson = (path: string, name: string, maxBytes = 16384) => {
    try {
      const text = readFileSync(path, "utf8").replace(/\r?\n$/, "");
      if (!text || Buffer.byteLength(text, "utf8") > maxBytes || text.includes("\0"))
        throw new Error();
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(`Secret file unavailable: ${name}`);
    }
  };
  const keyringSchema = z.object({
    currentKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    keys: z.record(z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), z.string().regex(/^[A-Za-z0-9+/]{43}=$/))
      .refine((keys) => Object.keys(keys).length >= 1 && Object.keys(keys).length <= 8),
  }).strict();
  const taskKeySchema = z.object({
    currentKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
    keys: z.record(z.string().regex(/^[A-Za-z0-9._-]{1,64}$/), z.string().regex(/^[A-Za-z0-9_-]{43}$/))
      .refine((keys) => Object.keys(keys).length >= 1 && Object.keys(keys).length <= 4),
  }).strict();
  const credentialKeyring = c.CREDENTIAL_KEYRING_FILE
    ? keyringSchema.safeParse(secretJson(c.CREDENTIAL_KEYRING_FILE, "CREDENTIAL_KEYRING"))
    : null;
  if (credentialKeyring && !credentialKeyring.success)
    throw new Error("Invalid credential keyring configuration");
  const credentialKeys = credentialKeyring?.success
    ? credentialKeyring.data
    : { currentKeyId: c.CREDENTIAL_KEY_ID, keys: { [c.CREDENTIAL_KEY_ID]: c.ENCRYPTION_KEY } };
  if (!credentialKeys.keys[credentialKeys.currentKeyId])
    throw new Error("Current credential encryption key is unavailable");
  for (const key of Object.values(credentialKeys.keys))
    if (Buffer.from(key, "base64").length !== 32)
      throw new Error("Invalid credential encryption key");
  const connectorKeyFile = c.CONNECTOR_TASK_KEYS_FILE
    ? taskKeySchema.safeParse(secretJson(c.CONNECTOR_TASK_KEYS_FILE, "CONNECTOR_TASK_KEYS"))
    : null;
  if (connectorKeyFile && !connectorKeyFile.success)
    throw new Error("Invalid connector task key configuration");
  const connectorTaskKeys = connectorKeyFile?.success ? connectorKeyFile.data : null;
  if (connectorTaskKeys) {
    if (!connectorTaskKeys.keys[connectorTaskKeys.currentKeyId])
      throw new Error("Current connector task key is unavailable");
    for (const key of Object.values(connectorTaskKeys.keys))
      if (Buffer.from(key, "base64url").length < 32)
        throw new Error("Invalid connector task key");
  }
  const projectUpdateKeyFile = c.PROJECT_UPDATE_TASK_KEYS_FILE
    ? taskKeySchema.safeParse(secretJson(c.PROJECT_UPDATE_TASK_KEYS_FILE, "PROJECT_UPDATE_TASK_KEYS"))
    : null;
  if (projectUpdateKeyFile && !projectUpdateKeyFile.success)
    throw new Error("Invalid project update task key configuration");
  const projectUpdateTaskKeys = projectUpdateKeyFile?.success
    ? projectUpdateKeyFile.data
    : null;
  if ((connectorTaskKeys && !c.INTERNAL_API_URL) ||
      (c.INTERNAL_API_URL && !connectorTaskKeys && !projectUpdateTaskKeys && !c.PROJECT_REPORT_TASK_KEYS_FILE))
    throw new Error("Connector task API URL and key file must be configured together");
  if (!!projectUpdateTaskKeys !== !!c.PROJECT_UPDATE_SERVICE_SUBJECT)
    throw new Error("Project update service subject and task key file must be configured together");
  if (projectUpdateTaskKeys) {
    if (!projectUpdateTaskKeys.keys[projectUpdateTaskKeys.currentKeyId])
      throw new Error("Current project update task key is unavailable");
    for (const key of Object.values(projectUpdateTaskKeys.keys))
      if (Buffer.from(key, "base64url").length < 32)
        throw new Error("Invalid project update task key");
  }
  if (projectUpdateTaskKeys && !c.INTERNAL_API_URL)
    throw new Error("Project update task authentication requires INTERNAL_API_URL");
  if (c.INTERNAL_API_URL) {
    const internal = new URL(c.INTERNAL_API_URL);
    if (internal.username || internal.password || internal.hash || internal.search || internal.pathname !== "/" ||
      (c.NODE_ENV === "production" && internal.protocol !== "https:" &&
        // In a pilot the worker may call the API over loopback on the same host.
        !(pilot && internal.protocol === "http:" && ["127.0.0.1", "localhost"].includes(internal.hostname))))
      throw new Error("Internal API endpoint must be credential-free and production HTTPS");
  }
  const reportSchedule = c.PROJECT_REPORT_SCHEDULE_FILE
    ? projectReportScheduleSchema.parse(secretJson(c.PROJECT_REPORT_SCHEDULE_FILE, "PROJECT_REPORT_SCHEDULE"))
    : null;
  const reportKeyFile = c.PROJECT_REPORT_TASK_KEYS_FILE
    ? taskKeySchema.parse(secretJson(c.PROJECT_REPORT_TASK_KEYS_FILE, "PROJECT_REPORT_TASK_KEYS"))
    : null;
  if (!!reportSchedule !== !!reportKeyFile || (reportSchedule &&
      (!c.INTERNAL_API_URL || reportSchedule.customerId !== c.CUSTOMER_ID)))
    throw new Error("Report schedule requires matching customer scope, task keys and internal API");
  if (reportKeyFile) {
    const otherTaskKeys = new Set([
      ...Object.values(connectorTaskKeys?.keys ?? {}), ...Object.values(projectUpdateTaskKeys?.keys ?? {}),
    ].map((key) => Buffer.from(key, "base64url").toString("base64url")));
    if (!reportKeyFile.keys[reportKeyFile.currentKeyId] || Object.values(reportKeyFile.keys).some(
      (key) => {
        const bytes = Buffer.from(key, "base64url");
        return bytes.length < 32 || otherTaskKeys.has(bytes.toString("base64url"));
      },
    )) throw new Error("Invalid report task key configuration");
  }
  const projectUpdateZoneFile = c.PROJECT_UPDATE_ZONES_FILE
    ? projectUpdateZoneConfigurationSchema.safeParse(secretJson(c.PROJECT_UPDATE_ZONES_FILE, "PROJECT_UPDATE_ZONES"))
    : null;
  if (projectUpdateZoneFile && (!projectUpdateZoneFile.success ||
      projectUpdateZoneFile.data.customerId !== c.CUSTOMER_ID))
    throw new Error("Invalid project update zone configuration");
  const projectUpdateZones = projectUpdateZoneFile?.success ? projectUpdateZoneFile.data : null;
  if (projectUpdateZones && (!projectUpdateTaskKeys || !c.PROJECT_UPDATE_SERVICE_SUBJECT))
    throw new Error("Engagement processing requires project update task authentication");
  const captureFile = c.PROJECT_UPDATE_CAPTURE_FILE
    ? projectUpdateCaptureConfigurationSchema.safeParse(secretJson(c.PROJECT_UPDATE_CAPTURE_FILE, "PROJECT_UPDATE_CAPTURE"))
    : null;
  if (captureFile && (!captureFile.success || captureFile.data.customerId !== c.CUSTOMER_ID))
    throw new Error("Invalid project update capture configuration");
  const projectUpdateCapture = captureFile?.success ? captureFile.data : null;
  if (projectUpdateCapture && (!projectUpdateZones || !projectUpdateTaskKeys || !c.PROJECT_UPDATE_SERVICE_SUBJECT))
    throw new Error("Capture requires customer zones and signed project update processing");
  const smtpFile = c.PROJECT_UPDATE_SMTP_FILE
    ? projectUpdateMailConfigurationSchema.safeParse(secretJson(c.PROJECT_UPDATE_SMTP_FILE, "PROJECT_UPDATE_SMTP", 131072))
    : null;
  if (smtpFile && (!smtpFile.success || smtpFile.data.customerId !== c.CUSTOMER_ID || !projectUpdateCapture))
    throw new Error("SMTP requires approved customer routing and the update invitation configuration");
  const projectUpdateMail = smtpFile?.success ? smtpFile.data : null;
  if (!!c.JIRA_OAUTH_CLIENT_SECRET !== !!c.JIRA_OAUTH_CLIENT_ID)
    throw new Error("Jira OAuth client id and secret must be configured together");
  if (c.JIRA_OAUTH_CLIENT_ID && (!connectorTaskKeys || !c.INTERNAL_API_URL || !c.CREDENTIAL_KEYRING_FILE))
    throw new Error("Jira OAuth runtime requires connector task authentication and a credential keyring");

  const { database, PDAA_DATABASE_URL } = loadDatabaseConfig(env);

  if (
    c.AUTH_MODE === "oidc" &&
    (!c.OIDC_ISSUER ||
      !c.OIDC_JWKS_URI ||
      !c.OIDC_AUDIENCE ||
      !c.OIDC_CLIENT_ID)
  )
    throw new Error("OIDC configuration is incomplete");
  for (const value of [c.OIDC_ISSUER, c.OIDC_JWKS_URI, c.OIDC_RESOURCE]) {
    if (!value) continue;
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash)
      throw new Error("OIDC endpoints require credential-free HTTPS");
  }
  if (!c.OIDC_SCOPE.split(" ").includes("openid"))
    throw new Error("OIDC_SCOPE requires openid");
  if (c.AUTH_MODE === "oidc" && c.OIDC_AUDIENCE === c.OIDC_CLIENT_ID)
    throw new Error("OIDC API audience must differ from the browser client");
  const origin = new URL(c.APP_ORIGIN);
  if (
    origin.origin !== c.APP_ORIGIN ||
    (c.NODE_ENV === "production" && origin.protocol !== "https:")
  )
    throw new Error("Invalid application origin; production requires HTTPS");
  let groupRoles: Record<string, Role[]>;
  try {
    groupRoles = z
      .record(z.string(), z.array(roleSchema))
      .parse(JSON.parse(c.OIDC_GROUP_ROLE_MAP));
  } catch {
    throw new Error("Invalid OIDC group-role mapping");
  }
  const pilotRoles = parsePilotRoles(c.PILOT_ROLE_MAP, pilot);
  const pilotPeople = parsePilotPeople(c.PILOT_PEOPLE, pilot);
  const retentionOptions = [
    c.FACT_STATEMENT_RETENTION_HOURS && `-c pdaa.fact_statement_retention_hours=${c.FACT_STATEMENT_RETENTION_HOURS}`,
    c.AI_AUDIT_RETENTION_HOURS && `-c pdaa.ai_audit_retention_hours=${c.AI_AUDIT_RETENTION_HOURS}`,
    c.IDENTITY_AUDIT_RETENTION_HOURS && `-c pdaa.identity_audit_retention_hours=${c.IDENTITY_AUDIT_RETENTION_HOURS}`,
  ].filter(Boolean).join(" ");
  return {
    ...c,
    PDAA_DATABASE_URL,
    database: retentionOptions ? { ...database, options: retentionOptions } : database,
    groupRoles,
    pilotRoles,
    pilotPeople,
    credentialKeys,
    connectorTaskKeys,
    projectUpdateTaskKeys,
    projectUpdateServiceSubject: c.PROJECT_UPDATE_SERVICE_SUBJECT ?? null,
    projectUpdateZones,
    projectUpdateCapture,
    projectUpdateMail,
    projectReportSchedule: reportSchedule,
    projectReportTaskKeys: reportKeyFile,
  };
}

const databaseSchema = schema.pick({
  NODE_ENV: true,
  DEPLOYMENT_MODE: true,
  DATA_MODE: true,
  PDAA_DATABASE_URL: true,
  PDAA_DB_HOST: true,
  PDAA_DB_PORT: true,
  PDAA_DB_NAME: true,
  PDAA_DB_USER: true,
  PDAA_DB_PASSWORD_FILE: true,
  PDAA_DB_CA_FILE: true,
});
export function loadDatabaseConfig(env: NodeJS.ProcessEnv) {
  const parsed = databaseSchema.safeParse(env);
  if (!parsed.success) throw new Error("Invalid database configuration keys");
  const c = parsed.data;
  if (
    c.NODE_ENV === "production" &&
    ((c.DEPLOYMENT_MODE !== "customer" && c.DEPLOYMENT_MODE !== "pilot") ||
      env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
  )
    throw new Error("Production database requires verified TLS");
  const readTrustFile = (path: string | undefined) => {
    if (!path) return undefined;
    let ca: string;
    try {
      ca = readFileSync(path, "utf8");
    } catch {
      throw new Error("Database trust file unavailable");
    }
    if (!ca.includes("-----BEGIN CERTIFICATE-----"))
      throw new Error("Invalid database trust file");
    return ca;
  };
  let database: DatabaseTransport;
  let connection: URL;
  if (c.DEPLOYMENT_MODE === "local") {
    if (!c.PDAA_DATABASE_URL) throw new Error("Missing PDAA_DATABASE_URL");
    if (c.PDAA_DB_HOST || c.PDAA_DB_PASSWORD_FILE || c.PDAA_DB_CA_FILE)
      throw new Error("Conflicting local database configuration");
    // This path is deliberately unchanged in scope: only the explicit loopback fixture.
    connection = assertSyntheticDatabaseUrl(c.PDAA_DATABASE_URL);
    if (c.DATA_MODE !== "synthetic")
      throw new Error("Local deployment requires synthetic data");
    database = {
      host: connection.hostname,
      port: Number(connection.port),
      database: connection.pathname.slice(1),
      user: decodeURIComponent(connection.username),
      password: decodeURIComponent(connection.password),
      ssl: false,
    };
  } else if (c.DEPLOYMENT_MODE === "pilot") {
    // A hosted database gives one connection URL. TLS is always on and always
    // verified; the URL cannot turn it off. Errors never repeat the URL.
    if (c.NODE_ENV !== "production" || c.DATA_MODE !== "customer")
      throw new Error("Pilot database requires production customer data");
    if (!c.PDAA_DATABASE_URL) throw new Error("Pilot database requires PDAA_DATABASE_URL");
    if (c.PDAA_DB_HOST || c.PDAA_DB_NAME || c.PDAA_DB_USER || c.PDAA_DB_PASSWORD_FILE)
      throw new Error("Conflicting pilot database configuration");
    let url: URL;
    try {
      url = new URL(c.PDAA_DATABASE_URL);
    } catch {
      throw new Error("Invalid pilot database URL");
    }
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const sslMode = url.searchParams.get("sslmode");
    // Some providers (Neon, for one) add channel_binding to the URL they hand out.
    const channelBinding = url.searchParams.get("channel_binding");
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !host ||
      !url.username ||
      !url.password ||
      url.pathname.length < 2 ||
      url.pathname.slice(1).includes("/") ||
      url.hash ||
      [...url.searchParams.keys()].some(
        (name) => name !== "sslmode" && name !== "channel_binding",
      ) ||
      (sslMode !== null && !["require", "verify-ca", "verify-full"].includes(sslMode)) ||
      (channelBinding !== null && !["require", "prefer", "disable"].includes(channelBinding))
    )
      throw new Error(
        "Invalid pilot database URL; only sslmode (require, verify-ca, verify-full) and channel_binding may follow it",
      );
    const ca = readTrustFile(c.PDAA_DB_CA_FILE);
    database = {
      host,
      port: Number(url.port || 5432),
      database: decodeURIComponent(url.pathname.slice(1)),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      ...(channelBinding === "require" || channelBinding === "prefer"
        ? { enableChannelBinding: true as const }
        : {}),
      ssl: {
        rejectUnauthorized: true,
        ...(ca ? { ca } : {}),
        checkServerIdentity: (_hostname, certificate) =>
          checkServerIdentity(host, certificate),
      },
    };
    connection = new URL(url.toString());
    connection.search = "";
  } else {
    if (c.PDAA_DATABASE_URL)
      throw new Error(
        "Customer database uses explicit fields, not URL overrides",
      );
    if (
      !c.PDAA_DB_HOST ||
      !c.PDAA_DB_NAME ||
      !c.PDAA_DB_USER ||
      !c.PDAA_DB_PASSWORD_FILE
    )
      throw new Error("Customer database configuration is incomplete");
    const password = readSecretFile(
      c.PDAA_DB_PASSWORD_FILE,
      "PDAA_DB_PASSWORD",
    );
    const ca = readTrustFile(c.PDAA_DB_CA_FILE);
    database = {
      host: c.PDAA_DB_HOST,
      port: c.PDAA_DB_PORT,
      database: c.PDAA_DB_NAME,
      user: c.PDAA_DB_USER,
      password,
      ssl: {
        rejectUnauthorized: true,
        ...(ca ? { ca } : {}),
        checkServerIdentity: (_hostname, certificate) =>
          checkServerIdentity(c.PDAA_DB_HOST!, certificate),
      },
    };
    if (
      !isIP(c.PDAA_DB_HOST) &&
      !/^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/.test(
        c.PDAA_DB_HOST,
      )
    )
      throw new Error("Invalid database host; configure the port separately");
    connection = new URL("postgresql://localhost");
    connection.hostname =
      isIP(c.PDAA_DB_HOST) === 6 ? `[${c.PDAA_DB_HOST}]` : c.PDAA_DB_HOST;
    connection.port = String(c.PDAA_DB_PORT);
    connection.pathname = c.PDAA_DB_NAME;
    connection.username = c.PDAA_DB_USER;
    connection.password = encodeURIComponent(password);
  }

  return { ...c, PDAA_DATABASE_URL: connection.toString(), database };
}

// Prisma's migration engine has its own TLS URL dialect; never pass this URL to pg.
export function migrationDatabaseUrl(
  config: ReturnType<typeof loadDatabaseConfig>,
): string {
  const url = new URL(config.PDAA_DATABASE_URL);
  if (config.DEPLOYMENT_MODE === "customer" || config.DEPLOYMENT_MODE === "pilot") {
    url.searchParams.set("sslmode", "require");
    url.searchParams.set("sslaccept", "strict");
    if (config.PDAA_DB_CA_FILE)
      url.searchParams.set("sslcert", config.PDAA_DB_CA_FILE);
  }
  return url.toString();
}
