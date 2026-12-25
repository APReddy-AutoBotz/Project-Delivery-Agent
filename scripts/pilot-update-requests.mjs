// Update requests in a pilot deployment: the email that asks a project's owner
// for an update, and the AI reader that proposes facts from the reply.
//
// The service reads these settings from JSON files (see
// packages/platform/src/config.ts). A hosting service only offers environment
// settings, so `pnpm pilot:start` writes the files into a private temporary
// folder from the settings below, and `pnpm pilot:setup` opens the database
// gate that lets requests be issued.
//
//   PILOT_MAIL_HOST, PILOT_MAIL_PORT, PILOT_MAIL_ENCRYPTION (STARTTLS or TLS),
//   PILOT_MAIL_USERNAME, PILOT_MAIL_PASSWORD, PILOT_MAIL_FROM
//   PILOT_PEOPLE    [{"email":"pm@example.com","subject":"<account ID>","timeZone":"Asia/Kolkata"}]
//   PILOT_TIME_ZONE the company's time zone, such as Asia/Kolkata
//   PILOT_AI_ENDPOINT, PILOT_AI_MODEL, PILOT_AI_KEY   (optional: the reply reader)
//   PILOT_AI_REASONING_EFFORT (optional: none, low, medium or high; "none" suits a
//                             model that would otherwise reason before answering)
//   PILOT_AI_STATUS_VALUES   (optional: status words that may be sent to the reader)
//
// Nothing is sent while SHADOW_MODE is "true".
import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAIL_KEYS = [
  "PILOT_MAIL_HOST",
  "PILOT_MAIL_PORT",
  "PILOT_MAIL_USERNAME",
  "PILOT_MAIL_PASSWORD",
  "PILOT_MAIL_FROM",
];
const AI_KEYS = ["PILOT_AI_ENDPOINT", "PILOT_AI_MODEL", "PILOT_AI_KEY"];
/** Settings that hold a secret. They are passed on in files, not in the environment. */
export const UPDATE_REQUEST_SECRET_KEYS = ["PILOT_MAIL_PASSWORD", "PILOT_AI_KEY"];
/** The account that the scheduled update-request work is recorded under. */
export const UPDATE_REQUEST_SERVICE_SUBJECT = "service:update-requests";

// Status words a reply may use that are passed to the reader. Anything else in
// a reply stays inside the service and is reviewed by a person.
const DEFAULT_STATUS_VALUES = [
  "Green", "Amber", "Red", "green", "amber", "red", "GREEN", "AMBER", "RED",
  "On track", "At risk", "Off track", "on track", "at risk", "off track",
  "Delayed", "delayed", "Blocked", "blocked", "On hold", "on hold",
  "Complete", "complete", "Completed", "completed",
];

/** A problem with the settings. Its message names a setting and never a value. */
export class UpdateRequestSettingsError extends Error {}

const has = (env, key) => typeof env[key] === "string" && env[key].trim() !== "";

/**
 * Reads the update-request settings. Returns null when none of the mail
 * settings is present (update requests stay off). Throws a message that names
 * the setting, and never its value, when the settings are incomplete.
 */
export function readUpdateRequestSettings(env, config) {
  const mailSet = MAIL_KEYS.filter((key) => has(env, key));
  if (!mailSet.length) {
    if (AI_KEYS.some((key) => has(env, key)))
      throw new UpdateRequestSettingsError("The reply reader needs the mail settings (PILOT_MAIL_HOST and the rest) too");
    return null;
  }
  const missing = MAIL_KEYS.filter((key) => !has(env, key));
  if (missing.length) throw new UpdateRequestSettingsError("Missing mail settings: " + missing.join(", "));
  if (!has(env, "PILOT_TIME_ZONE")) throw new UpdateRequestSettingsError("Missing PILOT_TIME_ZONE");
  if (!config.pilotPeople.length)
    throw new UpdateRequestSettingsError("PILOT_PEOPLE must list at least one person to send update requests to");
  const port = Number(env.PILOT_MAIL_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UpdateRequestSettingsError("Invalid PILOT_MAIL_PORT");
  const encryption = env.PILOT_MAIL_ENCRYPTION?.trim() || (port === 465 ? "TLS" : "STARTTLS");
  if (encryption !== "TLS" && encryption !== "STARTTLS")
    throw new UpdateRequestSettingsError("PILOT_MAIL_ENCRYPTION must be STARTTLS or TLS");
  const aiSet = AI_KEYS.filter((key) => has(env, key));
  if (aiSet.length && aiSet.length !== AI_KEYS.length)
    throw new UpdateRequestSettingsError("Missing reply reader settings: " + AI_KEYS.filter((key) => !has(env, key)).join(", "));
  let statusValues = DEFAULT_STATUS_VALUES;
  if (has(env, "PILOT_AI_STATUS_VALUES")) {
    statusValues = env.PILOT_AI_STATUS_VALUES.split(",").map((value) => value.trim()).filter(Boolean);
    if (!statusValues.length || statusValues.length > 32 || new Set(statusValues).size !== statusValues.length)
      throw new UpdateRequestSettingsError("PILOT_AI_STATUS_VALUES must be 1 to 32 different comma-separated values");
  }
  const reasoningEffort = env.PILOT_AI_REASONING_EFFORT?.trim() || null;
  if (reasoningEffort && !aiSet.length)
    throw new UpdateRequestSettingsError("PILOT_AI_REASONING_EFFORT needs the reply reader settings");
  if (reasoningEffort && !["none", "low", "medium", "high"].includes(reasoningEffort))
    throw new UpdateRequestSettingsError("PILOT_AI_REASONING_EFFORT must be none, low, medium or high");
  return {
    timeZone: env.PILOT_TIME_ZONE.trim(),
    mail: {
      host: env.PILOT_MAIL_HOST.trim(),
      port,
      encryption,
      from: env.PILOT_MAIL_FROM.trim(),
      username: env.PILOT_MAIL_USERNAME.trim(),
      password: env.PILOT_MAIL_PASSWORD,
    },
    ai: aiSet.length
      ? {
          endpoint: env.PILOT_AI_ENDPOINT.trim(),
          model: env.PILOT_AI_MODEL.trim(),
          key: env.PILOT_AI_KEY.trim(),
          reasoningEffort,
          statusValues,
        }
      : null,
  };
}

/**
 * Opens the gate that lets update requests be issued, with an audit record.
 * Returns true when this call opened it and false when it was already open.
 */
export async function enableUpdateIssuance(db, customerId) {
  return db.$transaction(async (tx) => {
    const [gate] = await tx.$queryRaw`
      SELECT "issuanceEnabled" AS enabled, revision FROM public."ProjectUpdateIssuanceGate"
      WHERE "customerId"=${customerId}::uuid FOR UPDATE`;
    if (!gate) throw new UpdateRequestSettingsError("The update-request gate is missing; run pnpm pilot:setup");
    if (gate.enabled) return false;
    const auditId = randomUUID();
    await tx.$executeRaw`
      INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail)
      VALUES (${auditId}::uuid,${customerId}::uuid,'operator:pilot-setup','project_update.issuance.changed',
        ${randomUUID()},${JSON.stringify({ enabled: true, revision: gate.revision + 1 })}::jsonb)`;
    await tx.$executeRaw`
      UPDATE public."ProjectUpdateIssuanceGate" SET "issuanceEnabled"=true, revision=revision+1,
        "changedAt"=date_trunc('milliseconds',clock_timestamp()), "auditEventId"=${auditId}::uuid
      WHERE "customerId"=${customerId}::uuid AND revision=${gate.revision}`;
    return true;
  });
}

/**
 * Writes the settings files and returns { env, summary, remove }. `env` holds
 * the settings the API and the worker read; `remove` deletes the files.
 */
export async function prepareUpdateRequests(env, config, db) {
  const settings = readUpdateRequestSettings(env, config);
  if (!settings) return null;
  const customerId = config.CUSTOMER_ID;
  const [gate] = await db.$queryRaw`
    SELECT "issuanceEnabled" AS enabled, "issuanceEpoch" AS epoch FROM public."ProjectUpdateIssuanceGate"
    WHERE "customerId"=${customerId}::uuid`;
  if (!gate?.enabled)
    throw new UpdateRequestSettingsError("Update requests are not enabled in the database; run pnpm pilot:setup first");
  // A reply can be reviewed by the PMO administrators of every portfolio.
  const reviewers = (
    await db.$queryRaw`
      SELECT g.subject FROM public."AccessGrant" g
      WHERE g."customerId"=${customerId}::uuid AND g.role='pmo_admin' AND g."scopeType"='portfolio'
      GROUP BY g.subject
      HAVING count(DISTINCT g."scopeId")=(SELECT count(*) FROM public."Portfolio" WHERE "customerId"=${customerId}::uuid)
      ORDER BY g.subject LIMIT 32`
  ).map((row) => row.subject);

  const folder = mkdtempSync(join(tmpdir(), "pdaa-pilot-"));
  const write = (name, value) => {
    const path = join(folder, name);
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value), { mode: 0o600 });
    return path;
  };
  // The worker signs its calls to the API with a key both derive from ENCRYPTION_KEY.
  const taskKey = createHmac("sha256", Buffer.from(config.ENCRYPTION_KEY, "base64"))
    .update("pdaa pilot update-request task key v1")
    .digest("base64url");
  const files = {
    PROJECT_UPDATE_TASK_KEYS_FILE: write("task-keys.json", { currentKeyId: "pilot", keys: { pilot: taskKey } }),
    PROJECT_UPDATE_ZONES_FILE: write("zones.json", {
      customerId,
      customerTimeZone: settings.timeZone,
      recipientTimeZones: config.pilotPeople.map(({ subject, timeZone }) => ({ subject, timeZone })),
    }),
    PROJECT_UPDATE_CAPTURE_FILE: write("capture.json", {
      customerId,
      mode: "CAPTURE",
      invitationLifetimeSeconds: 7 * 24 * 3600,
      contentRetentionSeconds: 90 * 24 * 3600,
      issuanceEpoch: gate.epoch,
      responseReviewerSubjects: reviewers,
    }),
    PROJECT_UPDATE_SMTP_FILE: write("smtp.json", {
      customerId,
      host: settings.mail.host,
      port: settings.mail.port,
      encryption: settings.mail.encryption,
      from: settings.mail.from,
      authentication: { username: settings.mail.username, password: settings.mail.password },
      recipients: config.pilotPeople.map(({ subject, email }) => ({ subject, address: email })),
    }),
  };
  if (settings.ai) {
    const provider = write("reply-reader.json", {
      dataClass: "CONFIDENTIAL",
      endpoint: settings.ai.endpoint,
      model: settings.ai.model,
      bearerFile: write("reply-reader.key", settings.ai.key),
      ...(settings.ai.reasoningEffort ? { reasoningEffort: settings.ai.reasoningEffort } : {}),
      allowForecastDates: true,
      allowedStatusValues: settings.ai.statusValues,
    });
    files.PDAA_REPLY_PROVIDER_CATALOG_FILE = write("reply-readers.json", {
      profiles: [{ id: "reply-reader", file: provider }],
    });
  }
  return {
    env: {
      ...files,
      PROJECT_UPDATE_SERVICE_SUBJECT: UPDATE_REQUEST_SERVICE_SUBJECT,
      INTERNAL_API_URL: `http://127.0.0.1:${config.API_PORT}`,
    },
    summary:
      `Update requests: ${config.pilotPeople.length} mailbox(es), ${reviewers.length} reply reviewer(s), ` +
      `reply reader ${settings.ai ? "configured" : "not configured"}, ` +
      (config.SHADOW_MODE === "false" ? "email on." : "shadow mode on, so no email is sent."),
    remove: () => rmSync(folder, { recursive: true, force: true }),
  };
}
