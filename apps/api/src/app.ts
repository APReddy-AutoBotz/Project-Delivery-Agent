import "reflect-metadata";
import { MilestoneStateDisagreementController, MILESTONE_STATE_DISAGREEMENT_REPOSITORY, unavailableMilestoneStateDisagreementRepository } from "./milestone-state-disagreement-controller.js";
import { MilestoneConflictObservationController, MILESTONE_CONFLICT_OBSERVATION_REPOSITORY, unavailableMilestoneConflictObservationRepository } from "./milestone-conflict-observation-controller.js";
import { MilestoneRequestObservationController, MILESTONE_REQUEST_OBSERVATION_REPOSITORY, unavailableMilestoneRequestObservationRepository } from "./milestone-request-observation-controller.js";
import { ScalarConflictObservationController, SCALAR_CONFLICT_OBSERVATION_REPOSITORY, unavailableScalarConflictObservationRepository } from "./scalar-conflict-observation-controller.js";
import { ProjectUpdateInvitationController } from "./project-update-invitation-controller.js";
import { PmActionQueueController, PM_ACTION_QUEUE_REPOSITORY, unavailablePmActionQueueRepository } from "./pm-action-queue-controller.js";
import { BlockerAgeAdviceController, BLOCKER_AGE_ADVICE_REPOSITORY, unavailableBlockerAgeAdviceRepository } from "./blocker-age-advice-controller.js";
import { installProjectUpdateInvitationBoundary, isProjectUpdateInvitationPath } from "./project-update-invitation-boundary.js";
import {
  ScalarReconciliationController,
  SCALAR_RECONCILIATION_REPOSITORY,
  unavailableScalarReconciliationRepository,
} from "./scalar-reconciliation-controller.js";
import {
  MilestoneController,
  RECONCILIATION_REPOSITORY,
  unavailableReconciliationRepository,
} from "./milestone-controller.js";
import {
  EvidenceController,
  FACT_REPOSITORY,
  AUTHORITY_REPOSITORY,
  unavailableFactRepository,
  unavailableAuthorityRepository,
} from "./evidence-controller.js";
import {
  HealthAssessmentController,
  HEALTH_ASSESSMENT_REPOSITORY,
  unavailableHealthAssessmentRepository,
} from "./health-assessment-controller.js";
import {
  ProjectUpdateController,
  PortfolioUpdateFreshnessController,
  PROJECT_UPDATE_REPOSITORY,
  LEADERSHIP_DRAFT,
  unavailableProjectUpdateRepository,
} from "./project-update-controller.js";
import type { LeadershipDraft } from "@pdaa/domain";
import {
  CanonicalController,
  CANONICAL_REPOSITORY,
  unavailableCanonicalRepository,
} from "./canonical-controller.js";
import { PortfolioTrackerController } from "./portfolio-tracker-controller.js";
import {
  IngestionController,
  IngestionIdentityGuard,
  INGESTION_REPOSITORY,
  unavailableIngestionRepository,
} from "./ingestion-controller.js";
import {
  completeContract,
  errorMessages,
  grantSchema,
  replyProviderCheckRequest,
  revokeSchema,
  developmentSchema,
  accessOperationWireSchema,
} from "./contract.js";
import { ResponseContractInterceptor } from "./response-contract.js";
import { AccessOperationSearch } from "./access-operation-search.js";
import { installXlsxIngestionBoundary } from "./xlsx-ingestion-boundary.js";
import {
  XLSX_APPLICATION_REPOSITORY, XlsxIngestionController, type XlsxApplicationRepository,
} from "./xlsx-ingestion-controller.js";
import { ExceptionContractFilter } from "./exception-contract.js";
import { randomUUID } from "node:crypto";
import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  Query,
  Req,
  Inject,
  Module,
  UnauthorizedException,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
  HttpCode,
  HttpException,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter, type NestExpressApplication } from "@nestjs/platform-express";
import {
  SwaggerModule,
  DocumentBuilder,
  ApiBearerAuth,
  ApiOperation,
  ApiTags,
} from "@nestjs/swagger";
import { z } from "zod";
import {
  AccessAdministrationDenied,
  readGroundedReplySuggestions,
  replyProviderSelectionCommandSchema,
  outboundShadowCommandSchema,
  scheduledRetentionRunsSchema,
  type Actor,
  type CapturedReplyInterpreter,
  type ReplyProviderSelectionCommand,
  type ReplyProviderSelectionView,
  type OutboundShadowCommand,
  type OutboundShadowPolicy,
  type ProjectRepository,
  type CanonicalProjectRepository,
  type ProjectFactRepository,
  type AuthorityRepository,
  type MilestoneReconciliationRepository,
  type ScalarReconciliationRepository,
  type IngestionRepository,
  type ScheduleAdviceHealthRepository,
  type ProjectUpdateRepository,
  type PmActionQueueRepository,
  type BlockerAgeAdviceRepository,
  type MilestoneConflictObservationRepository,
} from "@pdaa/domain";
import { customerReplyRuntime, IdentityService, operationalLog, syntheticReplyRuntime, type Config } from "@pdaa/platform";

type Request = {
  headers: Record<string, string | undefined>;
  actor?: Actor;
  correlationId: string;
  method: string;
};
const REPOSITORY = "PROJECT_REPOSITORY";
const CONFIG = "APP_CONFIG";
const REPLY_INTERPRETER = "REPLY_INTERPRETER";
const REPLY_PROVIDER_SELECTION = "REPLY_PROVIDER_SELECTION";
const OUTBOUND_SHADOW = "OUTBOUND_SHADOW";
type ProjectShadow = { policy: OutboundShadowPolicy; installation: OutboundShadowPolicy };
type OutboundShadow = {
  read(): Promise<OutboundShadowPolicy>;
  save(actor: Actor, input: OutboundShadowCommand, correlationId: string): Promise<
    { state: "SAVED"; policy: OutboundShadowPolicy } | { state: "DENIED" | "STALE" }
  >;
  readProject(actor: Actor, projectId: string): Promise<ProjectShadow | null>;
  saveProject(actor: Actor, projectId: string, input: OutboundShadowCommand, correlationId: string): Promise<
    ({ state: "SAVED" } & ProjectShadow) | { state: "DENIED" | "STALE" }
  >;
};
type ReplyProviderSelection = {
  read(): Promise<ReplyProviderSelectionView>;
  resolve(customerId: string): Promise<
    { providerId: string | null; revision: number; interpreter: CapturedReplyInterpreter | undefined } | undefined
  >;
  choose(actor: Actor, command: ReplyProviderSelectionCommand, correlationId: string): Promise<
    { state: "SELECTED"; selection: ReplyProviderSelectionView } |
    { state: "DENIED" | "UNAPPROVED" | "STALE" }
  >;
  recordCheck(actor: Actor, selection: { providerId: string; revision: number },
    outcome: "STARTED" | "AVAILABLE" | "UNAVAILABLE", correlationId: string): Promise<void>;
};

// NFR-SEC-001: body-parser 2.4 adds zstd. Preserve the prior encodings on
// requests that would be consumed by these parsers, including their error shape.
type ParserRequest = {
  url?: string;
  method: string;
  headers: Record<string, string | string[] | undefined>;
  is(type: string): string | false | null;
};
type ParserResponse = { status(code: number): ParserResponse; json(value: unknown): void };
function rejectZstdForParser(
  matches: (request: ParserRequest) => boolean,
) {
  return (request: ParserRequest, response: ParserResponse, next: () => void) => {
    const encoding = request.headers["content-encoding"];
    const hasBody = request.headers["transfer-encoding"] !== undefined ||
      request.headers["content-length"] !== undefined;
    if (hasBody && typeof encoding === "string" && encoding.toLowerCase() === "zstd" && matches(request)) {
      response.status(415).json({ statusCode: 415, message: errorMessages[415] });
      return;
    }
    next();
  };
}
function isInternalTextRequest(request: { url?: string; method?: string }) {
  const pathname = request.url?.split("?", 1)[0] ?? "";
  return request.method === "POST" &&
    (pathname.startsWith("/internal/connectors/") ||
      pathname.startsWith("/internal/project-updates/") ||
      pathname.startsWith("/internal/project-reports/") ||
      pathname.startsWith("/webhooks/jira/"));
}

@ApiTags("Foundation")
@ApiBearerAuth()
@Controller("api")
class FoundationController {
  constructor(
    @Inject(REPOSITORY) private readonly repository: ProjectRepository,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(REPLY_INTERPRETER) private readonly replyInterpreter: CapturedReplyInterpreter | null,
    @Inject(REPLY_PROVIDER_SELECTION) private readonly replyProviderSelection: ReplyProviderSelection | null,
    @Inject(OUTBOUND_SHADOW) private readonly outboundShadow: OutboundShadow | null,
    @Inject(AccessOperationSearch) private readonly operationSearch: AccessOperationSearch | null,
  ) {}
  private async actor(request: Request): Promise<Actor> {
    const header = request.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 16384)
      throw new UnauthorizedException("Sign-in required");
    try {
      return await this.identity.authenticate(header.slice(7));
    } catch {
      throw new UnauthorizedException("Session unavailable");
    }
  }
  private async admin(request: Request): Promise<Actor> {
    const actor = await this.actor(request);
    if (!actor.roles.some((r) => r === "system_admin" || r === "pmo_admin"))
      throw new ForbiddenException("Administrator access required");
    return actor;
  }
  @Get("health/live") live() {
    return { status: "ok" };
  }
  @Get("health/ready") async ready() {
    if (!(await this.repository.ready()))
      throw new HttpException("Database unavailable", 503);
    return { status: "ok" };
  }
  @Get("auth/config") authConfig() {
    return {
      mode: this.config.AUTH_MODE,
      dataMode: this.config.DATA_MODE,
      issuer: this.config.OIDC_ISSUER,
      clientId: this.config.OIDC_CLIENT_ID,
      audience: this.config.OIDC_AUDIENCE,
      scope: this.config.OIDC_SCOPE,
      resource: this.config.OIDC_RESOURCE,
    };
  }
  @Post("auth/development")
  @HttpCode(200)
  async development(@Body() body: unknown, @Req() req: Request) {
    if (this.config.AUTH_MODE !== "development") throw new NotFoundException();
    const input = developmentSchema.safeParse(body);
    if (!input.success) throw new BadRequestException("Invalid persona");
    const subject = input.data.persona;
    const token = await this.identity.developmentToken(subject);
    await this.recordSignIn({ subject, customerId: this.config.CUSTOMER_ID }, "development", req.correlationId);
    return { token };
  }
  @Post("auth/session")
  @HttpCode(204)
  async verifySession(@Req() req: Request) {
    if (this.config.AUTH_MODE !== "oidc") throw new NotFoundException();
    const actor = await this.actor(req).catch((error: unknown) => {
      operationalLog("auth.oidc.rejected", { correlationId: req.correlationId });
      throw error;
    });
    await this.recordSignIn(actor, "oidc", req.correlationId);
  }
  @Post("auth/sign-out")
  @HttpCode(204)
  async recordSignOut(@Req() req: Request) {
    const actor = await this.actor(req);
    await this.repository.recordSignOut(actor, req.correlationId).catch(() => {
      operationalLog("auth.application.sign_out_audit_unavailable", { correlationId: req.correlationId });
      throw new HttpException("Sign-out audit unavailable", 503);
    });
  }
  private async recordSignIn(
    actor: Pick<Actor, "customerId" | "subject">,
    mode: "oidc" | "development",
    correlationId: string,
  ) {
    await this.repository.recordSignIn(actor, mode, correlationId).catch(() => {
      throw new HttpException("Sign-in unavailable", 503);
    });
  }
  @Get("me") async me(@Req() req: Request) {
    return this.actor(req);
  }
  @Get("projects") async projects(@Req() req: Request) {
    return this.repository.listProjects(await this.actor(req));
  }
  @Get("projects/:id") async project(
    @Req() req: Request,
    @Param("id") id: string,
  ) {
    const actor = await this.actor(req);
    if (!z.uuid().safeParse(id).success)
      throw new NotFoundException("Project unavailable");
    const project = await this.repository.getProject(actor, id);
    if (!project) throw new NotFoundException("Project unavailable");
    return project;
  }
  @Get("platform") async platform(@Req() req: Request) {
    const actor = await this.admin(req);
    const heartbeat = await this.repository.heartbeat();
    const selection = this.managedReplyProvider();
    const replyProvider = selection && actor.roles.includes("system_admin") &&
      actor.customerId.toLowerCase() === this.config.CUSTOMER_ID.toLowerCase() &&
      await selection.read().catch(() => undefined);
    const policy = this.outboundShadow &&
      actor.customerId.toLowerCase() === this.config.CUSTOMER_ID.toLowerCase()
      ? await this.outboundShadow.read().catch(() => null) : undefined;
    const operator = this.operatorShadow();
    return {
      database: (await this.repository.ready()) ? "connected" : "unavailable",
      worker:
        heartbeat && Date.now() - heartbeat.getTime() < 90000
          ? "running"
          : "unavailable",
      heartbeat: heartbeat?.toISOString() ?? null,
      shadowMode: operator.global || policy === null || policy?.global === true,
      identityMode: this.config.AUTH_MODE,
      dataMode: this.config.DATA_MODE,
      ...(replyProvider ? { replyProvider } : {}),
      ...(policy && this.mayManageOutboundShadow(actor) ? { outboundShadow: { ...policy, operator } } : {}),
    };
  }
  private mayManageOutboundShadow(actor: Actor) {
    return actor.customerId.toLowerCase() === this.config.CUSTOMER_ID.toLowerCase() &&
      actor.roles.includes("system_admin");
  }
  private operatorShadow(installation?: OutboundShadowPolicy) {
    return {
      global: this.config.SHADOW_MODE === "true" || installation?.global === true,
      connectors: [...new Set([...(this.config.PDAA_SHADOW_CONNECTORS ?? []), ...(installation?.connectors ?? [])])],
      actions: [...new Set([...(this.config.PDAA_SHADOW_ACTIONS ?? []), ...(installation?.actions ?? [])])],
    };
  }
  @Post("platform/outbound-shadow")
  @HttpCode(200)
  async saveOutboundShadow(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.admin(req);
    if (!this.mayManageOutboundShadow(actor)) throw new ForbiddenException("Administrator access required");
    const parsed = outboundShadowCommandSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid request");
    if (!this.outboundShadow) throw new ServiceUnavailableException("Shadow controls unavailable");
    const result = await this.outboundShadow.save(actor, parsed.data, req.correlationId).catch(() => {
      throw new ServiceUnavailableException("Shadow controls unavailable");
    });
    if (result.state === "SAVED") return { ...result.policy, operator: this.operatorShadow() };
    if (result.state === "STALE") throw new ConflictException("Shadow settings changed");
    throw new ForbiddenException("Administrator access required");
  }
  private async projectShadowActor(req: Request, id: string) {
    const actor = await this.actor(req);
    if (!z.uuid().safeParse(id).success || !actor.roles.includes("pmo_admin"))
      throw new NotFoundException("Project unavailable");
    if (!this.outboundShadow) throw new ServiceUnavailableException("Shadow controls unavailable");
    return { actor, shadow: this.outboundShadow };
  }
  @Get("projects/:id/outbound-shadow")
  async readProjectShadow(@Req() req: Request, @Param("id") id: string) {
    const { actor, shadow } = await this.projectShadowActor(req, id);
    const result = await shadow.readProject(actor, id).catch(() => {
      throw new ServiceUnavailableException("Shadow controls unavailable");
    });
    if (!result) throw new NotFoundException("Project unavailable");
    return { ...result.policy, operator: this.operatorShadow(result.installation) };
  }
  @Post("projects/:id/outbound-shadow")
  @HttpCode(200)
  async saveProjectShadow(@Req() req: Request, @Param("id") id: string, @Body() body: unknown) {
    const { actor, shadow } = await this.projectShadowActor(req, id);
    const parsed = outboundShadowCommandSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid request");
    const result = await shadow.saveProject(actor, id, parsed.data, req.correlationId).catch(() => {
      throw new ServiceUnavailableException("Shadow controls unavailable");
    });
    if (result.state === "SAVED") return { ...result.policy, operator: this.operatorShadow(result.installation) };
    if (result.state === "STALE") throw new ConflictException("Shadow settings changed");
    throw new NotFoundException("Project unavailable");
  }
  private managedReplyProvider() {
    return syntheticReplyRuntime(this.config) || customerReplyRuntime(this.config) ? this.replyProviderSelection : null;
  }
  @Post("platform/reply-provider/selection")
  @HttpCode(200)
  async selectReplyProvider(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.admin(req);
    if (!actor.roles.includes("system_admin")) throw new ForbiddenException("Administrator access required");
    const parsed = replyProviderSelectionCommandSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid request");
    const selection = this.managedReplyProvider();
    if (!selection)
      throw new NotFoundException("Reply provider selection unavailable");
    const result = await selection.choose(actor, parsed.data, req.correlationId).catch(() => {
      throw new ServiceUnavailableException("Reply provider selection unavailable");
    });
    if (result.state === "SELECTED") return result.selection;
    if (result.state === "STALE") throw new ConflictException("Reply provider selection changed");
    if (result.state === "UNAPPROVED") throw new BadRequestException("Invalid request");
    throw new ForbiddenException("Administrator access required");
  }
  @Post("platform/reply-provider/check")
  @HttpCode(200)
  async checkReplyProvider(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.admin(req);
    const parsed = replyProviderCheckRequest.safeParse(body);
    if (!parsed.success) throw new BadRequestException("Invalid request");
    const managed = this.managedReplyProvider();
    const synthetic = syntheticReplyRuntime(this.config);
    if (!synthetic && (!managed || !actor.roles.includes("system_admin")))
      return { state: "NOT_CONFIGURED" } as const;
    const { expectedRevision } = parsed.data;
    const requiresRevision = managed !== null && actor.roles.includes("system_admin");
    if (requiresRevision !== (expectedRevision !== undefined))
      throw new BadRequestException("Invalid request");
    const binding = managed ? await managed.resolve(actor.customerId).catch(() => null) : undefined;
    if (binding !== null && expectedRevision !== undefined && binding?.revision !== expectedRevision)
      throw new ConflictException("Reply provider selection changed");
    const interpreter = managed ? binding?.interpreter : this.replyInterpreter;
    if (binding !== null && !interpreter) return { state: "NOT_CONFIGURED" } as const;
    const checkAudit = requiresRevision && binding?.providerId
      ? { store: managed, profile: { providerId: binding.providerId, revision: binding.revision } }
      : null;
    const sample = "Status: Synthetic integration checks are on track.";
    const allowed = ["project.status"] as const;
    let state: "AVAILABLE" | "UNAVAILABLE" = "UNAVAILABLE";
    try {
      if (checkAudit)
        await checkAudit.store.recordCheck(actor, checkAudit.profile, "STARTED", req.correlationId);
      try {
        if (interpreter?.check) {
          if (await interpreter.check()) state = "AVAILABLE";
        } else if (interpreter && synthetic) {
          const output = await interpreter.interpret(sample, allowed);
          if (readGroundedReplySuggestions(sample, allowed, output).length === 1) state = "AVAILABLE";
        }
      } catch { /* Provider failures stay inside the configured boundary. */ }
      if (checkAudit)
        await checkAudit.store.recordCheck(actor, checkAudit.profile, state, req.correlationId);
    } catch {
      state = "UNAVAILABLE";
    }
    operationalLog(state === "AVAILABLE" ? "ai.reply_provider_check.available" : "ai.reply_provider_check.unavailable",
      { correlationId: req.correlationId });
    return { state };
  }
  @ApiOperation({ deprecated: true, description: "Deprecated system-administrator access-operation view. Other audit events and PMO-only access are unavailable." })
  @Get("audit") async audit(@Req() req: Request) {
    // Deprecated alias for the scoped operational view; the old generic feed
    // was not project-scoped and must not disclose other audit event types.
    return this.accessOperations(req, {});
  }
  @Get("access-operations") async accessOperations(@Req() req: Request, @Query() query: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("system_admin"))
      throw new ForbiddenException("Administrator access required");
    if (!z.strictObject({}).safeParse(query).success)
      throw new BadRequestException("Invalid request");
    try {
      const rows = await this.repository.listAccessOperations(actor);
      const wire = rows.map((row) => ({ ...row, occurredAt: row.occurredAt.toISOString() }));
      if (!accessOperationWireSchema.safeParse(wire).success)
        throw new Error("Invalid access operation history");
      return wire;
    } catch {
      throw new HttpException("Access operation history unavailable", 503);
    }
  }
  @ApiOperation({ description: "Search recorded grant and revoke operations by actor, action and recorded wall time." })
  @Post("access-operations/search")
  @HttpCode(200)
  async searchAccessOperations(@Req() req: Request, @Query() query: unknown, @Body() body: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("system_admin")) throw new ForbiddenException("Administrator access required");
    if (!z.strictObject({}).safeParse(query).success) throw new BadRequestException("Invalid request");
    if (!this.operationSearch) throw new ServiceUnavailableException("Access operation search unavailable");
    return this.operationSearch.page(actor, body, req.correlationId);
  }
  @Get("platform/retention-runs")
  async scheduledRetentionRuns(@Req() req: Request, @Query() query: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("system_admin"))
      throw new ForbiddenException("Administrator access required");
    if (!z.strictObject({}).safeParse(query).success)
      throw new BadRequestException("Invalid request");
    try {
      return scheduledRetentionRunsSchema.parse(await this.repository.listScheduledRetentionRuns(actor));
    } catch {
      throw new HttpException("Scheduled retention history unavailable", 503);
    }
  }
  @Post("access-grants")
  @HttpCode(204)
  async grant(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.admin(req);
    const input = grantSchema.safeParse(body);
    if (!input.success) throw new BadRequestException("Invalid access grant");
    try {
      await this.repository.setGrant(actor, input.data, req.correlationId);
    } catch (error) {
      if (error instanceof AccessAdministrationDenied)
        throw new ForbiddenException("Access denied");
      if (error instanceof Error && error.message === "Scope unavailable")
        throw new NotFoundException("Scope unavailable");
      throw error;
    }
  }
  @Delete("access-grants")
  @HttpCode(204)
  async revoke(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.admin(req);
    const input = revokeSchema.safeParse(body);
    if (!input.success) throw new BadRequestException("Invalid access grant");
    try {
      await this.repository.revokeGrant(actor, input.data, req.correlationId);
    } catch (error) {
      if (error instanceof AccessAdministrationDenied)
        throw new ForbiddenException("Access denied");
      throw error;
    }
  }
}

export async function createApp(
  config: Config,
  repository: ProjectRepository,
  identity = new IdentityService(config),
  canonical: CanonicalProjectRepository = unavailableCanonicalRepository,
  facts: ProjectFactRepository = unavailableFactRepository,
  authority: AuthorityRepository = unavailableAuthorityRepository,
  reconciliation: MilestoneReconciliationRepository = unavailableReconciliationRepository,
  scalarReconciliation: ScalarReconciliationRepository = unavailableScalarReconciliationRepository,
  preJsonBodyParser?: (app: NestExpressApplication) => void,
  ingestion: IngestionRepository = unavailableIngestionRepository,
  healthAssessment: ScheduleAdviceHealthRepository = unavailableHealthAssessmentRepository,
  projectUpdates: ProjectUpdateRepository = unavailableProjectUpdateRepository,
  pmActionQueue: PmActionQueueRepository = unavailablePmActionQueueRepository,
  blockerAgeAdvice: BlockerAgeAdviceRepository = unavailableBlockerAgeAdviceRepository,
  milestoneConflictObservation: MilestoneConflictObservationRepository = unavailableMilestoneConflictObservationRepository,
  scalarConflictObservation: import("@pdaa/domain").ScalarConflictObservationRepository = unavailableScalarConflictObservationRepository,
  milestoneStateDisagreement: import("@pdaa/domain").MilestoneStateDisagreementRepository = unavailableMilestoneStateDisagreementRepository,
  milestoneRequestObservation: import("@pdaa/domain").MilestoneRequestObservationRepository = unavailableMilestoneRequestObservationRepository,
  xlsxRepository: XlsxApplicationRepository | null = null,
  leadershipDraft: LeadershipDraft | null = null,
  replyInterpreter: CapturedReplyInterpreter | null = null,
  replyProviderSelection: ReplyProviderSelection | null = null,
  outboundShadow: OutboundShadow | null = null,
  accessOperationSearch: AccessOperationSearch | null = null,
) {
  @Module({
    controllers: [
      FoundationController,
      CanonicalController,
      PortfolioTrackerController,
      EvidenceController,
      MilestoneController,
      ScalarReconciliationController,
      IngestionController,
      XlsxIngestionController,
      HealthAssessmentController,
      ProjectUpdateController,
      PortfolioUpdateFreshnessController,
      ProjectUpdateInvitationController,
      PmActionQueueController,
      BlockerAgeAdviceController,
      MilestoneConflictObservationController,
      MilestoneRequestObservationController,
      ScalarConflictObservationController,
      MilestoneStateDisagreementController,
    ],
    providers: [
      { provide: CONFIG, useValue: config },
      { provide: REPOSITORY, useValue: repository },
      { provide: CANONICAL_REPOSITORY, useValue: canonical },
      { provide: FACT_REPOSITORY, useValue: facts },
      { provide: AUTHORITY_REPOSITORY, useValue: authority },
      { provide: RECONCILIATION_REPOSITORY, useValue: reconciliation },
      {
        provide: SCALAR_RECONCILIATION_REPOSITORY,
        useValue: scalarReconciliation,
      },
      { provide: IdentityService, useValue: identity },
      { provide: INGESTION_REPOSITORY, useValue: ingestion },
      { provide: XLSX_APPLICATION_REPOSITORY, useValue: xlsxRepository },
      { provide: HEALTH_ASSESSMENT_REPOSITORY, useValue: healthAssessment },
      { provide: PROJECT_UPDATE_REPOSITORY, useValue: projectUpdates },
      { provide: LEADERSHIP_DRAFT, useValue: leadershipDraft },
      { provide: REPLY_INTERPRETER, useValue: replyInterpreter },
      { provide: REPLY_PROVIDER_SELECTION, useValue: replyProviderSelection },
      { provide: OUTBOUND_SHADOW, useValue: outboundShadow },
      { provide: AccessOperationSearch, useValue: accessOperationSearch },
      { provide: PM_ACTION_QUEUE_REPOSITORY, useValue: pmActionQueue },
      { provide: BLOCKER_AGE_ADVICE_REPOSITORY, useValue: blockerAgeAdvice },
      { provide: MILESTONE_CONFLICT_OBSERVATION_REPOSITORY, useValue: milestoneConflictObservation },
      { provide: MILESTONE_REQUEST_OBSERVATION_REPOSITORY, useValue: milestoneRequestObservation },
      { provide: SCALAR_CONFLICT_OBSERVATION_REPOSITORY, useValue: scalarConflictObservation },
      { provide: MILESTONE_STATE_DISAGREEMENT_REPOSITORY, useValue: milestoneStateDisagreement },
      IngestionIdentityGuard,
    ],
  })
  class AppModule {}
  const app = await NestFactory.create<NestExpressApplication>(AppModule, new ExpressAdapter(), {
    logger: false,
    rawBody: true,
    bodyParser: false,
  });
  app.useGlobalInterceptors(new ResponseContractInterceptor());
  app.useGlobalFilters(new ExceptionContractFilter(app.getHttpAdapter()));
  app.enableCors({
    origin: config.APP_ORIGIN,
    methods: ["GET", "POST", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
  });
  app.use(
    (
      req: Request,
      res: {
        setHeader: (k: string, v: string) => void;
        on: (event: string, fn: () => void) => void;
        statusCode: number;
      },
      next: () => void,
    ) => {
      const start = performance.now();
      req.correlationId = randomUUID();
      res.setHeader("X-Request-Id", req.correlationId);
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Referrer-Policy", "no-referrer");
      res.on("finish", () =>
        operationalLog("http.request", {
          correlationId: req.correlationId,
          method: req.method,
          status: res.statusCode,
          durationMs: Math.round(performance.now() - start),
        }),
      );
      next();
    },
  );
  installXlsxIngestionBoundary(app, identity, xlsxRepository !== null);
  app.use(rejectZstdForParser(isInternalTextRequest));
  app.useBodyParser("text", {
    limit: "1mb",
    type: (request) => {
      return isInternalTextRequest(request);
    },
  });
  preJsonBodyParser?.(app);
  installProjectUpdateInvitationBoundary(app, identity, config.APP_ORIGIN);
  app.use(rejectZstdForParser((request) => Boolean(request.is("application/json"))));
  app.useBodyParser("json", { limit: "64kb", inflate: false,
    type: (request) => request.method === "POST" && isProjectUpdateInvitationPath(request.url) });
  app.useBodyParser("json", { limit: "100kb" });
  const spec = SwaggerModule.createDocument(
    app,
    new DocumentBuilder()
      .setTitle("Delivery Assurance Foundation")
      .setVersion("0.1.0")
      .addBearerAuth()
      .build(),
  );
  // Generate the contract locally; interactive endpoint is limited to synthetic development.
  completeContract(spec);
  if (config.NODE_ENV !== "production" && config.DATA_MODE === "synthetic")
    SwaggerModule.setup("api/docs", app, spec);
  return { app, spec };
}
