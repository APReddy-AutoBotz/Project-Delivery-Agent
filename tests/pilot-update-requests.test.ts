import { afterAll, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  PORTFOLIO_CSV_COLUMNS,
  ProjectUpdateError,
  parsePortfolioCsv,
  portfolioUpdateRequestResultSchema,
  type Actor,
  type ProjectUpdatePolicyChange,
  type ProjectUpdatePolicyView,
} from "../packages/domain/dist/index.js";
import { customerReplyRuntime, loadConfig, loadReplyProviderCatalog } from "../packages/platform/src/index.js";
import {
  askForProjectUpdate,
  UPDATE_REQUEST_WINDOW_SECONDS,
  type UpdateRequestDependencies,
  type UpdateRequestSettings,
} from "../apps/api/src/portfolio-update-request.js";
import {
  prepareUpdateRequests,
  readUpdateRequestSettings,
  UPDATE_REQUEST_SERVICE_SUBJECT,
} from "../scripts/pilot-update-requests.mjs";

// Pilot track, day 5: update requests by email and the reply reader.
const customerId = "10000000-0000-4000-8000-000000000001";
const projectId = "30000000-0000-4000-8000-000000000001";
const meera = "4f8a1c7e-0000-4000-8000-00000000a001";
const asha = "4f8a1c7e-0000-4000-8000-00000000a002";
const people = [
  { email: "Meera.Iyer@example.test", subject: meera, timeZone: "Europe/Paris" },
  { email: "asha@example.test", subject: asha, timeZone: "Europe/London" },
];
const mailPassword = "Pw-" + randomBytes(12).toString("hex");
const aiKey = "key-" + randomBytes(12).toString("hex");
const fixture = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "production",
  DEPLOYMENT_MODE: "pilot",
  AUTH_MODE: "oidc",
  DATA_MODE: "customer",
  CUSTOMER_ID: customerId,
  APP_ORIGIN: "https://pilot.example.test",
  PDAA_DATABASE_URL: "postgresql://app:secret@db.example.test:5432/pdaa?sslmode=require",
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  OIDC_ISSUER: "https://identity.example.test/",
  OIDC_JWKS_URI: "https://identity.example.test/keys",
  OIDC_CLIENT_ID: "pdaa-web",
  OIDC_AUDIENCE: "https://pilot.example.test/api",
  PILOT_PEOPLE: JSON.stringify(people),
  ...extra,
});
const mailSettings = {
  PILOT_MAIL_HOST: "smtp.example.test",
  PILOT_MAIL_PORT: "587",
  PILOT_MAIL_USERNAME: "pilot-mail",
  PILOT_MAIL_PASSWORD: mailPassword,
  PILOT_MAIL_FROM: "DoNotReply@mail.example.test",
  PILOT_TIME_ZONE: "Europe/Paris",
};
const aiSettings = {
  PILOT_AI_ENDPOINT: "https://ai.example.test/v1/chat/completions",
  PILOT_AI_MODEL: "reader-1",
  PILOT_AI_KEY: aiKey,
};

describe("pilot people list", () => {
  it("reads who can be sent a request, by lower-case email", () => {
    expect(loadConfig(fixture()).pilotPeople).toEqual([
      { email: "meera.iyer@example.test", subject: meera, timeZone: "Europe/Paris" },
      { email: "asha@example.test", subject: asha, timeZone: "Europe/London" },
    ]);
    expect(loadConfig(fixture({ PILOT_PEOPLE: undefined })).pilotPeople).toEqual([]);
  });

  it("rejects a list it cannot use, without repeating it", () => {
    const bad = [
      "not json",
      JSON.stringify([{ ...people[0], timeZone: "+05:30" }]),
      JSON.stringify([{ ...people[0], email: "meera" }]),
      JSON.stringify([people[0], { ...people[1], email: "MEERA.IYER@example.test" }]),
      JSON.stringify([people[0], { ...people[1], subject: meera }]),
      JSON.stringify([{ ...people[0], password: "x" }]),
    ];
    for (const value of bad)
      expect(() => loadConfig(fixture({ PILOT_PEOPLE: value }))).toThrow(/^Invalid pilot people list$/u);
    expect(() => loadConfig({ ...fixture(), DEPLOYMENT_MODE: "customer" })).toThrow();
  });

  it("stores a listed project manager by account ID when a tracker is imported", () => {
    const header = PORTFOLIO_CSV_COLUMNS.join(",");
    const row = (email: string) => header + "\n" + PORTFOLIO_CSV_COLUMNS.map((column) => ({
      "Project code": "CRM-01", "Project name": "CRM rollout", "Reported status": "Green",
      "Project manager": "Meera Iyer", "Project manager email": email,
    } as Record<string, string>)[column] ?? "").join(",") + "\n";
    const options = {
      portfolioId: "20000000-0000-4000-8000-000000000001",
      today: "2026-12-24",
      people: new Map(loadConfig(fixture()).pilotPeople.map((person) => [person.email, person.subject])),
    };
    const owner = (email: string) => parsePortfolioCsv(row(email), options).rows[0]!.plan!.project.responsibilities
      .map((item) => [item.role, item.subject, item.displayName]);
    expect(owner("MEERA.Iyer@Example.test")).toEqual([
      ["PROJECT_MANAGER", meera, "Meera Iyer"],
      ["RESPONSIBLE_OWNER", meera, "Meera Iyer"],
    ]);
    // Someone who is not listed is stored by the email in the file, as before.
    expect(owner("someone@example.test")[1]).toEqual(["RESPONSIBLE_OWNER", "someone@example.test", "Meera Iyer"]);
  });
});

describe("pilot outbound settings", () => {
  it("keeps Jira in shadow mode when email is switched on", () => {
    expect(() => loadConfig(fixture({ SHADOW_MODE: "false" }))).toThrow(/PDAA_SHADOW_CONNECTORS=jira/u);
    expect(() => loadConfig(fixture({ SHADOW_MODE: "false", PDAA_SHADOW_ACTIONS: "jira-comment" }))).toThrow();
    expect(loadConfig(fixture({ SHADOW_MODE: "false", PDAA_SHADOW_CONNECTORS: "jira" })).SHADOW_MODE).toBe("false");
    expect(loadConfig(fixture()).SHADOW_MODE).toBe("true");
  });

  it("routes replies through the approved-provider catalogue in a pilot", () => {
    const runtime = { DATA_MODE: "customer", NODE_ENV: "production", AUTH_MODE: "oidc" } as const;
    expect(customerReplyRuntime({ ...runtime, DEPLOYMENT_MODE: "pilot" })).toBe(true);
    expect(customerReplyRuntime({ ...runtime, DEPLOYMENT_MODE: "customer" })).toBe(true);
    expect(customerReplyRuntime({ ...runtime, DEPLOYMENT_MODE: "local" })).toBe(false);
    expect(customerReplyRuntime({ ...runtime, DEPLOYMENT_MODE: "pilot", AUTH_MODE: "development" })).toBe(false);
  });
});

describe("update-request settings", () => {
  const epoch = "50000000-0000-4000-8000-000000000001";
  const database = (gate: unknown, reviewers: string[]) => ({
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) =>
      sql.join("").includes("ProjectUpdateIssuanceGate") ? (gate ? [gate] : []) : reviewers.map((subject) => ({ subject }))),
  });
  const removals: Array<() => void> = [];
  afterAll(() => removals.forEach((remove) => remove()));

  it("stays off when no mail setting is present", async () => {
    const env = fixture();
    expect(readUpdateRequestSettings(env, loadConfig(env))).toBeNull();
    expect(await prepareUpdateRequests(env, loadConfig(env), database(null, []))).toBeNull();
  });

  it("names what is missing and never repeats a value", () => {
    const failure = (extra: NodeJS.ProcessEnv) => {
      const env = fixture(extra);
      try {
        readUpdateRequestSettings(env, loadConfig(env));
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    };
    expect(failure({ PILOT_MAIL_HOST: "smtp.example.test", PILOT_MAIL_PASSWORD: mailPassword }))
      .toBe("Missing mail settings: PILOT_MAIL_PORT, PILOT_MAIL_USERNAME, PILOT_MAIL_FROM");
    expect(failure({ ...mailSettings, PILOT_TIME_ZONE: "" })).toBe("Missing PILOT_TIME_ZONE");
    expect(failure({ ...mailSettings, PILOT_PEOPLE: undefined })).toMatch(/^PILOT_PEOPLE must list/u);
    expect(failure({ ...mailSettings, PILOT_MAIL_PORT: "smtp" })).toBe("Invalid PILOT_MAIL_PORT");
    expect(failure({ ...mailSettings, PILOT_AI_KEY: aiKey })).toBe("Missing reply reader settings: PILOT_AI_ENDPOINT, PILOT_AI_MODEL");
    expect(failure(aiSettings)).toMatch(/^The reply reader needs the mail settings/u);
    expect(failure({ ...mailSettings, PILOT_AI_REASONING_EFFORT: "none" })).toBe("PILOT_AI_REASONING_EFFORT needs the reply reader settings");
    expect(failure({ ...mailSettings, ...aiSettings, PILOT_AI_REASONING_EFFORT: "off" })).toBe("PILOT_AI_REASONING_EFFORT must be none, low, medium or high");
    for (const message of [failure({ ...mailSettings, PILOT_MAIL_PORT: "x" }), failure({ ...mailSettings, PILOT_AI_KEY: aiKey })])
      expect(message.includes(mailPassword) || message.includes(aiKey)).toBe(false);
  });

  it("refuses to start before the database gate is open", async () => {
    const env = fixture(mailSettings);
    await expect(prepareUpdateRequests(env, loadConfig(env), database({ enabled: false, epoch }, [])))
      .rejects.toThrow(/run pnpm pilot:setup first/u);
  });

  it("writes private files that the service configuration accepts", async () => {
    const env = fixture({ ...mailSettings, ...aiSettings, PILOT_AI_REASONING_EFFORT: "none",
      SHADOW_MODE: "false", PDAA_SHADOW_CONNECTORS: "jira", API_PORT: "10000" });
    const prepared = (await prepareUpdateRequests(env, loadConfig(env), database({ enabled: true, epoch }, [asha])))!;
    removals.push(prepared.remove);
    expect(prepared.summary).toBe("Update requests: 2 mailbox(es), 1 reply reviewer(s), reply reader configured, email on.");
    expect(prepared.env.INTERNAL_API_URL).toBe("http://127.0.0.1:10000");
    expect(prepared.env.PROJECT_UPDATE_SERVICE_SUBJECT).toBe(UPDATE_REQUEST_SERVICE_SUBJECT);
    for (const key of Object.keys(prepared.env).filter((name) => name.endsWith("_FILE")))
      if (process.platform !== "win32") expect(statSync(prepared.env[key]!).mode & 0o077).toBe(0);

    // The API and the worker read exactly these settings, without the two secrets.
    const service = { ...env, ...prepared.env, PILOT_MAIL_PASSWORD: undefined, PILOT_AI_KEY: undefined };
    const config = loadConfig(service);
    expect(config.projectUpdateTaskKeys?.currentKeyId).toBe("pilot");
    expect(config.projectUpdateZones).toEqual({
      customerId,
      customerTimeZone: "Europe/Paris",
      recipientTimeZones: [{ subject: meera, timeZone: "Europe/Paris" }, { subject: asha, timeZone: "Europe/London" }],
    });
    expect(config.projectUpdateCapture).toMatchObject({ mode: "CAPTURE", issuanceEpoch: epoch, responseReviewerSubjects: [asha] });
    expect(config.projectUpdateMail).toMatchObject({
      host: "smtp.example.test", port: 587, encryption: "STARTTLS", from: "DoNotReply@mail.example.test",
      authentication: { username: "pilot-mail", password: mailPassword },
      recipients: [{ subject: meera, address: "meera.iyer@example.test" }, { subject: asha, address: "asha@example.test" }],
    });
    // The same key is derived again on the next start, so a restart keeps working.
    const again = (await prepareUpdateRequests(env, loadConfig(env), database({ enabled: true, epoch }, [asha])))!;
    removals.push(again.remove);
    expect(readFileSync(again.env.PROJECT_UPDATE_TASK_KEYS_FILE!, "utf8"))
      .toBe(readFileSync(prepared.env.PROJECT_UPDATE_TASK_KEYS_FILE!, "utf8"));

    // The reply reader sends the model only an allowed status word and a forecast date.
    const sent: unknown[] = [];
    const request = vi.fn(async (_url: unknown, init: { body: string; headers: Record<string, string> }) => {
      const body = JSON.parse(init.body);
      sent.push(JSON.parse(body.messages[1].content));
      expect(init.headers.authorization).toBe("Bearer " + aiKey);
      // The model is told not to reason first, so the short answer allowance is enough.
      expect([body.model, body.reasoning_effort, body.max_completion_tokens]).toEqual(["reader-1", "none", 400]);
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant",
        content: JSON.stringify({ suggestions: [{ factType: "project.status", value: "Amber" }] }) } }] }));
    });
    const reader = loadReplyProviderCatalog(prepared.env.PDAA_REPLY_PROVIDER_CATALOG_FILE, config, request as never)!.get("reply-reader")!;
    expect(await reader.interpret("Status: Amber\nThe supplier, Northwind, is late.", ["project.status", "project.forecast"]))
      .toEqual({ suggestions: [{ factType: "project.status", value: "Amber" }] });
    expect(sent).toEqual([{ allowedFactTypes: ["project.status"], reply: "Status: Amber" }]);
    expect(await reader.interpret("Status: waiting on Northwind's lawyers", ["project.status"])).toEqual({ suggestions: [] });
    expect(sent).toHaveLength(1);

    // Without the setting, nothing extra is sent, for a model that has no such option.
    const plainEnv = fixture({ ...mailSettings, ...aiSettings });
    const plain = (await prepareUpdateRequests(plainEnv, loadConfig(plainEnv), database({ enabled: true, epoch }, [asha])))!;
    removals.push(plain.remove);
    const plainRequest = vi.fn(async (_url: unknown, init: { body: string }) => {
      expect("reasoning_effort" in JSON.parse(init.body)).toBe(false);
      return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant",
        content: JSON.stringify({ suggestions: [] }) } }] }));
    });
    await loadReplyProviderCatalog(plain.env.PDAA_REPLY_PROVIDER_CATALOG_FILE, loadConfig({ ...plainEnv, ...plain.env }), plainRequest as never)!
      .get("reply-reader")!.interpret("Status: Amber", ["project.status"]);
    expect(plainRequest).toHaveBeenCalledTimes(1);

    prepared.remove();
    expect(existsSync(prepared.env.PROJECT_UPDATE_SMTP_FILE!)).toBe(false);
  });
});

describe("asking a project's owner for an update", () => {
  const actor: Actor = { customerId, subject: asha, roles: ["pmo_admin"] };
  const settings = (extra: Partial<UpdateRequestSettings> = {}): UpdateRequestSettings => ({
    configured: true, shadowed: false, timeZone: "Asia/Kolkata", hasMailbox: (subject) => subject === meera, ...extra,
  });
  function world(options: {
    owner?: string | null;
    policy?: Partial<ProjectUpdatePolicyView> | null;
    ageSeconds?: number;
    activate?: () => unknown;
  } = {}) {
    let policy = options.policy === undefined || options.policy === null ? null : {
      projectId, key: "project-update", revision: 1, freshnessWindowSeconds: UPDATE_REQUEST_WINDOW_SECONDS,
      timeZone: "Europe/London", requiredFacts: [{ factType: "project.status", label: "Current status" },
        { factType: "project.forecast", label: "Forecast finish date" }],
      responsibleSubject: meera, scheduledScanEnabled: true, changedBy: asha, changedAt: "2026-12-24T10:00:00.000Z",
      reminderBusinessDayOffsets: [], escalationAfterBusinessDays: 0, escalationRecipientSubject: null,
      quietHoursStartLocal: null, quietHoursEndLocal: null, emailStages: ["REQUEST"], ...options.policy,
    } as ProjectUpdatePolicyView;
    const changes: ProjectUpdatePolicyChange[] = [];
    const ageSeconds = options.ageSeconds ?? 3 * 24 * 3600;
    const owner = options.owner === undefined ? meera : options.owner;
    const deps = {
      canonical: { detail: vi.fn(async () => ({
        responsibilities: owner === null ? [] : [{ role: "RESPONSIBLE_OWNER", subject: owner, displayName: "Meera Iyer" }],
      })) },
      authority: { appendPolicy: vi.fn(async () => ({})) },
      updates: {
        policy: vi.fn(async () => policy),
        setPolicy: vi.fn(async (_actor: Actor, _id: string, change: ProjectUpdatePolicyChange) => {
          changes.push(change);
          policy = { ...(policy ?? ({} as ProjectUpdatePolicyView)), ...change, projectId, key: "project-update",
            revision: change.expectedRevision + 1, changedBy: asha, changedAt: "2026-12-24T10:00:00.000Z" } as ProjectUpdatePolicyView;
          return policy;
        }),
        assess: vi.fn(async () => ({ freshness: {
          state: ageSeconds > policy!.freshnessWindowSeconds ? "STALE" : "CURRENT", ageMilliseconds: ageSeconds * 1000,
        } })),
        activateEngagement: vi.fn(async () => (options.activate ? options.activate() : { mode: "CAPTURE" })),
      },
    };
    return { deps: deps as unknown as UpdateRequestDependencies, spies: deps, changes };
  }
  const ask = (state: ReturnType<typeof world>, with_ = settings()) =>
    askForProjectUpdate(state.deps, with_, actor, projectId, "40000000-0000-4000-8000-000000000001");

  it("says why nothing was asked, and changes nothing", async () => {
    const cases = [
      [world(), settings({ configured: false }), "SWITCHED_OFF"],
      [world({ owner: null }), settings(), "NO_OWNER"],
      [world({ owner: "someone@example.test" }), settings(), "OWNER_HAS_NO_MAILBOX"],
    ] as const;
    for (const [state, with_, outcome] of cases) {
      const result = await ask(state, with_);
      expect(result.outcome).toBe(outcome);
      expect(portfolioUpdateRequestResultSchema.safeParse(result).success).toBe(true);
      expect(state.spies.updates.setPolicy).not.toHaveBeenCalled();
      expect(state.spies.updates.activateEngagement).not.toHaveBeenCalled();
    }
  });

  it("gives a new project a reporting policy and asks by email", async () => {
    const state = world({ policy: null, ageSeconds: 8 * 24 * 3600 });
    const result = await ask(state);
    expect(result).toEqual({ projectId, outcome: "REQUESTED",
      message: "Meera Iyer has been asked for an update. The email goes out within a few minutes, on a working day." });
    expect(state.changes).toHaveLength(1);
    expect(state.changes[0]).toMatchObject({
      expectedRevision: 0, freshnessWindowSeconds: UPDATE_REQUEST_WINDOW_SECONDS, timeZone: "Asia/Kolkata",
      responsibleSubject: meera, scheduledScanEnabled: true, emailStages: ["REQUEST"],
      requiredFacts: [{ factType: "project.status", label: "Current status" }, { factType: "project.forecast", label: "Forecast finish date" }],
    });
    expect(state.spies.updates.activateEngagement).toHaveBeenCalledWith(actor, projectId, 1, expect.any(String));
    // A confirmed reply is trusted for the two facts a reply is read for.
    expect(state.spies.authority.appendPolicy.mock.calls.map(([, request]) => (request as { factType: string }).factType))
      .toEqual(["project.status", "project.forecast"]);
  });

  it("makes an update due now when the reporting window has not passed", async () => {
    const state = world({ policy: {}, ageSeconds: 3600 });
    expect((await ask(state)).outcome).toBe("REQUESTED");
    expect(state.changes.map((change) => [change.expectedRevision, change.freshnessWindowSeconds, change.timeZone]))
      .toEqual([[1, 3599, "Europe/London"]]);
    expect(state.spies.updates.activateEngagement).toHaveBeenCalledWith(actor, projectId, 2, expect.any(String));
  });

  it("leaves a fitting policy alone when an update is already due", async () => {
    const state = world({ policy: {}, ageSeconds: 8 * 24 * 3600 });
    expect((await ask(state)).outcome).toBe("REQUESTED");
    expect(state.changes).toEqual([]);
  });

  it("replaces a policy that names another owner or sends no email", async () => {
    for (const policy of [{ responsibleSubject: asha }, { emailStages: [] }, { scheduledScanEnabled: false }]) {
      const state = world({ policy });
      await ask(state);
      expect(state.changes[0]).toMatchObject({ expectedRevision: 1, responsibleSubject: meera, emailStages: ["REQUEST"], scheduledScanEnabled: true });
    }
  });

  it("does not ask within a minute of an import or an update", async () => {
    const state = world({ policy: {}, ageSeconds: 40 });
    expect((await ask(state)).outcome).toBe("TOO_SOON");
    expect(state.changes).toEqual([]);
    expect(state.spies.updates.activateEngagement).not.toHaveBeenCalled();
  });

  it("reports shadow mode, an owner without access, and an update that is not needed", async () => {
    expect((await ask(world({ policy: {} }), settings({ shadowed: true }))).outcome).toBe("SHADOW");
    expect((await ask(world({ policy: {}, activate: () => ({ mode: "SHADOW" }) }))).outcome).toBe("SHADOW");
    expect((await ask(world({ policy: {}, activate: () => null }))).outcome).toBe("TOO_SOON");
    const denied = await ask(world({ policy: {}, activate: () => { throw new ProjectUpdateError("DENIED"); } }));
    expect(denied.outcome).toBe("OWNER_HAS_NO_ACCESS");
    expect(denied.message).not.toContain(meera);
    await expect(ask(world({ policy: {}, activate: () => { throw new ProjectUpdateError("CONFLICT"); } })))
      .rejects.toMatchObject({ code: "CONFLICT" });
  });
});
