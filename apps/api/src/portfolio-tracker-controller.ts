import { randomUUID } from "node:crypto";
import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IdentityService, outboundShadowed, type Config } from "@pdaa/platform";
import {
  CanonicalProjectError,
  PORTFOLIO_BLOCKER_AGE_DAYS,
  PORTFOLIO_BLOCKER_KEY,
  PORTFOLIO_CSV_MAX_ROWS,
  PORTFOLIO_STALE_UPDATE_DAYS,
  PORTFOLIO_STATUS_UPDATE_FACT,
  PortfolioCsvError,
  buildPortfolioProjectSignal,
  parsePortfolioCsv,
  portfolioCsvSample,
  portfolioImportPreviewRequestSchema,
  portfolioImportRowRequestSchema,
  portfolioSignalWeight,
  portfolioUpdateRequestSchema,
  ProjectUpdateError,
  projectFactIdSchema,
  type Actor,
  type AuthorityRepository,
  type CanonicalProjectRepository,
  type PortfolioCsvPlan,
  type PortfolioImportPreview,
  type PortfolioImportRowResult,
  type PortfolioSignals,
  type PortfolioUpdateRequestResult,
  type ProjectFactRepository,
  type ProjectRepository,
  type ProjectUpdateRepository,
  type ScheduleAdviceHealthRepository,
} from "@pdaa/domain";
import { CANONICAL_REPOSITORY } from "./canonical-controller.js";
import { AUTHORITY_REPOSITORY, FACT_REPOSITORY } from "./evidence-controller.js";
import { HEALTH_ASSESSMENT_REPOSITORY } from "./health-assessment-controller.js";
import { askForProjectUpdate, type UpdateRequestSettings } from "./portfolio-update-request.js";
import { PROJECT_UPDATE_REPOSITORY } from "./project-update-controller.js";

// Pilot track, day 4: a portfolio tracker CSV becomes projects, and the
// portfolio view shows which of them are stale, overdue or contradicting.
// Nothing here stores data of its own. Every write goes through the existing
// project, fact, authority and health-assessment repositories, so their
// permission checks and audit records apply unchanged.

// Same tokens app.ts registers the project repository and the settings under.
const PROJECT_REPOSITORY = "PROJECT_REPOSITORY";
const CONFIG = "APP_CONFIG";
type Request = {
  headers: Record<string, string | undefined>;
  correlationId: string;
};
export type PortfolioTrackerDependencies = {
  projects: Pick<ProjectRepository, "listProjects">;
  canonical: Pick<CanonicalProjectRepository, "setup" | "createProject" | "detail">;
  facts: Pick<ProjectFactRepository, "appendHumanStatement" | "getHistory">;
  authority: Pick<AuthorityRepository, "appendPolicy">;
  health: Pick<
    ScheduleAdviceHealthRepository,
    | "create"
    | "latest"
    | "retention"
    | "setRetention"
    | "blockerAgeThresholdPolicy"
    | "setBlockerAgeThresholdPolicy"
  >;
};

const today = () => new Date().toISOString().slice(0, 10);
const midnight = (date: string) => date + "T00:00:00.000Z";
const hour = 3_600_000;
// A CSV import states the open blockers as of that day. The statement is
// trusted for five weeks, after which a new import or statement is needed.
const BLOCKER_STATEMENT_VALIDITY_MS = 35 * 24 * hour;
const POLICY_EFFECTIVE_AT = "2000-01-01T00:00:00.000Z";

async function ensureAssessmentPolicies(
  health: PortfolioTrackerDependencies["health"],
  actor: Actor,
  correlationId: string,
) {
  if (!(await health.retention(actor)))
    await health.setRetention(
      actor,
      {
        contentRetentionHours: 90 * 24,
        auditRetentionHours: 365 * 24,
        idempotencyRetentionHours: 365 * 24,
      },
      correlationId,
    );
  if (!(await health.blockerAgeThresholdPolicy(actor)))
    await health.setBlockerAgeThresholdPolicy(
      actor,
      {
        expectedRevision: 0,
        minimumBlockerAgeDays: PORTFOLIO_BLOCKER_AGE_DAYS,
        auditRetentionHours: 365 * 24,
      },
      correlationId,
    );
}

/**
 * Import one ready row. Every step replays safely, so importing the same row
 * again finishes whatever an interrupted attempt left undone.
 */
export async function importPortfolioRow(
  deps: PortfolioTrackerDependencies,
  actor: Actor,
  row: { line: number; plan: PortfolioCsvPlan },
  correlationId: string,
): Promise<PortfolioImportRowResult> {
  const { plan, line } = row;
  const code = plan.project.code;
  let projectId: string;
  try {
    projectId = (await deps.canonical.createProject(actor, plan.project, correlationId)).id;
  } catch (error) {
    // The code is already used by a project this row did not create, or the
    // row changed since it was first imported. Existing projects are not changed.
    if (error instanceof CanonicalProjectError && error.code === "CONFLICT")
      return { line, code, outcome: "EXISTS", projectId: null, warnings: [] };
    throw error;
  }
  const context = { correlationId };
  const warnings: string[] = [];
  const attempt = async (warning: string, step: () => Promise<unknown>) => {
    try {
      await step();
    } catch {
      warnings.push(warning);
    }
  };
  const state = (factType: string, key: string, value: { type: "text"; value: string } | { type: "date"; value: string } | { type: "boolean"; value: boolean }, effectiveAt: string) =>
    deps.facts.appendHumanStatement(
      actor,
      {
        projectId,
        factType,
        expectedRevision: 0,
        idempotencyKey: key,
        value,
        effectiveAt,
        validUntil: null,
        originalStatement: plan.statement,
      },
      context,
    );
  const trust = (factType: string, key: string, validity: { mode: "UNTIL_SUPERSEDED" } | { basis: "observedAt"; durationMs: number }) =>
    deps.authority.appendPolicy(
      actor,
      {
        projectId,
        factType,
        expectedRevision: 0,
        idempotencyKey: key,
        effectiveAt: POLICY_EFFECTIVE_AT,
        definition: {
          tiers: [
            {
              selectors: [
                {
                  sourceType: "human_statement",
                  instanceId: null,
                  requiredApproval: "NOT_REQUIRED",
                  validity,
                },
              ],
            },
          ],
          conflictBehavior: "RETAIN_CONFLICT",
        },
      },
      context,
    );
  const finite = { basis: "observedAt" as const, durationMs: BLOCKER_STATEMENT_VALIDITY_MS };

  if (plan.lastUpdate) {
    const { on, note } = plan.lastUpdate;
    await attempt("The last update date could not be saved.", () =>
      state(PORTFOLIO_STATUS_UPDATE_FACT, "pcsv-status", { type: "text", value: note || "Update recorded in the tracker." }, midnight(on)),
    );
  }
  await attempt("The blocker details could not be saved.", async () => {
    // The file is taken as the full list of open blockers for the project.
    const inventory = "project.open_blocker_inventory_complete";
    await trust(inventory, "pcsv-policy-inventory", finite);
    await state(inventory, "pcsv-inventory", { type: "boolean", value: true }, midnight(today()));
    if (!plan.project.raidItems.length) return;
    const detail = await deps.canonical.detail(actor, projectId);
    const blocker = detail.raidItems.find((item) => item.key === PORTFOLIO_BLOCKER_KEY);
    if (!blocker) throw new Error("Imported blocker is missing");
    const prefix = "raid_item." + blocker.id.toLowerCase();
    await trust(prefix + ".blocks_delivery", "pcsv-policy-blocks", finite);
    await state(prefix + ".blocks_delivery", "pcsv-blocks", { type: "boolean", value: true }, midnight(today()));
    if (plan.blockerRaisedOn) {
      await trust(prefix + ".opened_at", "pcsv-policy-opened", { mode: "UNTIL_SUPERSEDED" });
      await state(prefix + ".opened_at", "pcsv-opened", { type: "date", value: plan.blockerRaisedOn }, midnight(plan.blockerRaisedOn));
    }
  });
  await attempt("The delivery check could not be run. Use Check again on the portfolio view.", async () => {
    await ensureAssessmentPolicies(deps.health, actor, correlationId);
    await deps.health.create(actor, projectId, "pcsv-import", correlationId);
  });
  return { line, code, outcome: "IMPORTED", projectId, warnings };
}

async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>) {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size)
    results.push(...(await Promise.all(items.slice(start, start + size).map(work))));
  return results;
}

export async function readPortfolioSignals(
  deps: PortfolioTrackerDependencies,
  actor: Actor,
  portfolioId: string,
  reassess: { correlationId: string } | null,
): Promise<PortfolioSignals> {
  const all = (await deps.projects.listProjects(actor)).filter(
    (project) => project.portfolioId === portfolioId,
  );
  const listed = all.slice(0, PORTFOLIO_CSV_MAX_ROWS);
  const asOf = today();
  if (reassess && listed.length)
    await ensureAssessmentPolicies(deps.health, actor, reassess.correlationId).catch(() => undefined);
  const commandKey = "pcsv-check-" + randomUUID().replaceAll("-", "");
  const projects = await inBatches(listed, 4, async (project) => {
    const quiet = async <T>(read: () => Promise<T>) => {
      try {
        return await read();
      } catch {
        return null;
      }
    };
    if (reassess)
      await quiet(() => deps.health.create(actor, project.id, commandKey, reassess.correlationId));
    const [detail, assessment, history] = await Promise.all([
      quiet(() => deps.canonical.detail(actor, project.id)),
      quiet(() => deps.health.latest(actor, project.id)),
      quiet(async () => {
        let afterRevision = 0;
        let latest: { on: string; note: string | null } | null = null;
        for (let page = 0; page < 10; page += 1) {
          const result = await deps.facts.getHistory(actor, {
            projectId: project.id,
            factType: PORTFOLIO_STATUS_UPDATE_FACT,
            afterRevision,
            limit: 100,
          });
          for (const entry of result?.entries ?? [])
            if (entry.visibility === "available")
              latest = {
                on: entry.content.effectiveAt.slice(0, 10),
                note: entry.content.value.type === "text" ? entry.content.value.value : null,
              };
          if (!result?.next) break;
          afterRevision = result.next.afterRevision;
        }
        return latest;
      }),
    ]);
    const manager =
      detail?.responsibilities.find((item) => item.role === "PROJECT_MANAGER")?.displayName ?? null;
    const status = ["GREEN", "AMBER", "RED"].includes(project.reportedStatus)
      ? (project.reportedStatus as "GREEN" | "AMBER" | "RED")
      : "UNKNOWN";
    return buildPortfolioProjectSignal({
      today: asOf,
      project: {
        id: project.id,
        code: project.code.slice(0, 48),
        name: project.name.slice(0, 160),
        reportedStatus: status,
        manager: manager ? manager.slice(0, 160) : null,
        milestones: detail?.milestones ?? [],
        workItems: detail?.workItems ?? [],
        raidItems: detail?.raidItems ?? [],
      },
      assessment: assessment?.result ?? null,
      lastUpdate: history,
    });
  });
  projects.sort(
    (left, right) =>
      portfolioSignalWeight(right) - portfolioSignalWeight(left) ||
      left.code.localeCompare(right.code),
  );
  return {
    today: asOf,
    staleAfterDays: PORTFOLIO_STALE_UPDATE_DAYS,
    truncated: all.length > listed.length,
    projects,
  };
}

@ApiTags("Portfolio tracker")
@ApiBearerAuth()
@Controller("api/portfolios/:id")
export class PortfolioTrackerController {
  private readonly deps: PortfolioTrackerDependencies;
  constructor(
    @Inject(PROJECT_REPOSITORY) projects: ProjectRepository,
    @Inject(CANONICAL_REPOSITORY) canonical: CanonicalProjectRepository,
    @Inject(FACT_REPOSITORY) facts: ProjectFactRepository,
    @Inject(AUTHORITY_REPOSITORY) authority: AuthorityRepository,
    @Inject(HEALTH_ASSESSMENT_REPOSITORY) health: ScheduleAdviceHealthRepository,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(PROJECT_UPDATE_REPOSITORY) private readonly updates: ProjectUpdateRepository,
    @Inject(CONFIG) config: Config,
  ) {
    this.deps = { projects, canonical, facts, authority, health };
    // A listed person's project manager email is stored as their account ID.
    this.people = new Map(config.pilotPeople.map((person) => [person.email, person.subject]));
    const mailboxes = new Set(config.projectUpdateMail?.recipients.map((item) => item.subject));
    this.updateRequests = {
      configured: Boolean(
        config.projectUpdateMail && config.projectUpdateCapture && config.projectUpdateZones,
      ),
      shadowed: outboundShadowed(config, "update-notification"),
      timeZone: config.projectUpdateZones?.customerTimeZone ?? null,
      hasMailbox: (subject) => mailboxes.has(subject),
    };
  }
  private readonly people: ReadonlyMap<string, string>;
  private readonly updateRequests: UpdateRequestSettings;

  private async actor(req: Request, id: string, roles: string[]): Promise<Actor> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 16384)
      throw new HttpException("", 401);
    let actor: Actor;
    try {
      actor = await this.identity.authenticate(header.slice(7));
    } catch {
      throw new HttpException("", 401);
    }
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    if (!actor.roles.some((role) => roles.includes(role))) throw new HttpException("", 404);
    return actor;
  }

  /** The portfolio must be one the actor may create projects in. */
  private async portfolio(actor: Actor, id: string) {
    let setup;
    try {
      setup = await this.deps.canonical.setup(actor);
    } catch {
      throw new HttpException("", 503);
    }
    if (!setup.portfolios.some((portfolio) => portfolio.id === id))
      throw new HttpException("", 404);
  }

  /** The template with sample projects dated around today. */
  @Get("project-import-template")
  async template(@Req() req: Request, @Param("id") id: string): Promise<{ csv: string }> {
    await this.actor(req, id, ["pmo_admin"]);
    return { csv: portfolioCsvSample(today()) };
  }

  @Post("project-import-previews")
  @HttpCode(200)
  async preview(@Req() req: Request, @Param("id") id: string, @Body() body: unknown): Promise<PortfolioImportPreview> {
    const actor = await this.actor(req, id, ["pmo_admin"]);
    const input = portfolioImportPreviewRequestSchema.safeParse(body);
    if (!input.success) throw new HttpException("", 400);
    await this.portfolio(actor, id);
    let parsed;
    try {
      parsed = parsePortfolioCsv(input.data.csv, { portfolioId: id, today: today(), people: this.people });
    } catch (error) {
      // File-level messages are written for the person uploading and quote no cell values.
      if (error instanceof PortfolioCsvError)
        return { today: today(), fileError: error.message.slice(0, 400), ignoredColumns: [], rows: [] };
      throw error;
    }
    let existing: Set<string>;
    try {
      existing = new Set(
        (await this.deps.projects.listProjects(actor)).map((project) => project.code.toLowerCase()),
      );
    } catch {
      throw new HttpException("", 503);
    }
    return {
      today: today(),
      fileError: null,
      ignoredColumns: parsed.ignoredColumns,
      rows: parsed.rows.map(({ line, code, name, state, messages }) =>
        state === "READY" && existing.has(code.toLowerCase())
          ? { line, code, name, state: "EXISTS" as const, messages: ["A project with this code is already in the workspace. It will not be changed."] }
          : { line, code, name, state, messages },
      ),
    };
  }

  @Post("project-imports")
  @HttpCode(201)
  async importRow(@Req() req: Request, @Param("id") id: string, @Body() body: unknown): Promise<PortfolioImportRowResult> {
    const actor = await this.actor(req, id, ["pmo_admin"]);
    const input = portfolioImportRowRequestSchema.safeParse(body);
    if (!input.success) throw new HttpException("", 400);
    await this.portfolio(actor, id);
    let rows;
    try {
      rows = parsePortfolioCsv(input.data.csv, { portfolioId: id, today: today(), people: this.people }).rows;
    } catch (error) {
      if (error instanceof PortfolioCsvError) throw new HttpException("", 400);
      throw error;
    }
    const row = rows.find((candidate) => candidate.line === input.data.line);
    if (!row || row.state !== "READY" || !row.plan) throw new HttpException("", 400);
    try {
      return await importPortfolioRow(this.deps, actor, { line: row.line, plan: row.plan }, req.correlationId);
    } catch (error) {
      if (error instanceof CanonicalProjectError)
        throw new HttpException("", { INVALID_REQUEST: 400, DENIED: 404, CONFLICT: 409, UNAVAILABLE: 503 }[error.code]);
      throw new HttpException("", 503);
    }
  }

  /** Ask a project's owner for an update now. The email goes out through the update-request path. */
  @Post("update-requests")
  @HttpCode(200)
  async askForUpdate(@Req() req: Request, @Param("id") id: string, @Body() body: unknown): Promise<PortfolioUpdateRequestResult> {
    const actor = await this.actor(req, id, ["pmo_admin"]);
    const input = portfolioUpdateRequestSchema.safeParse(body);
    if (!input.success) throw new HttpException("", 400);
    await this.portfolio(actor, id);
    let inPortfolio: boolean;
    try {
      inPortfolio = (await this.deps.projects.listProjects(actor)).some(
        (project) => project.id === input.data.projectId && project.portfolioId === id,
      );
    } catch {
      throw new HttpException("", 503);
    }
    if (!inPortfolio) throw new HttpException("", 404);
    try {
      return await askForProjectUpdate(
        { canonical: this.deps.canonical, authority: this.deps.authority, updates: this.updates },
        this.updateRequests,
        actor,
        input.data.projectId,
        req.correlationId,
      );
    } catch (error) {
      if (error instanceof ProjectUpdateError && error.code === "CONFLICT")
        throw new HttpException("", 409);
      if (error instanceof CanonicalProjectError && error.code === "DENIED")
        throw new HttpException("", 404);
      throw new HttpException("", 503);
    }
  }

  @Get("signals")
  async signals(@Req() req: Request, @Param("id") id: string): Promise<PortfolioSignals> {
    const actor = await this.actor(req, id, ["pmo_admin", "portfolio_manager"]);
    try {
      return await readPortfolioSignals(this.deps, actor, id, null);
    } catch {
      throw new HttpException("", 503);
    }
  }

  @Post("signal-checks")
  @HttpCode(200)
  async check(@Req() req: Request, @Param("id") id: string): Promise<PortfolioSignals> {
    const actor = await this.actor(req, id, ["pmo_admin", "portfolio_manager"]);
    try {
      return await readPortfolioSignals(this.deps, actor, id, { correlationId: req.correlationId });
    } catch {
      throw new HttpException("", 503);
    }
  }
}
