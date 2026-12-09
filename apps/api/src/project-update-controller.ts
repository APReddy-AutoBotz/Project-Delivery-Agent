import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IdentityService } from "@pdaa/platform";
import { z } from "zod";
import { atlasManagementPreview, renderAtlasManagementSnapshot, renderProjectManagementDraft } from "./atlas-management-snapshot.js";
import { leadershipClaims, validateLeadershipDraft, wantsLeadershipStream, type LeadershipAnswer,
  type LeadershipView } from "./leadership-stream.js";
import {
  atlasLeadershipAnswerSchema,
  atlasCommentAuditSearchSchema,
  atlasManagementOutputSchema,
  atlasReportDecisionSchema,
  projectFactIdSchema,
  projectLeadershipAnswerSchema,
  projectUpdatePolicyChangeSchema,
  projectUpdateEngagementActivationSchema,
  projectUpdateEngagementControlSchema,
  projectUpdateCaptureGenerationSchema,
  projectUpdateClarificationRequestSchema,
  projectUpdateFactConfirmationSchema,
  capturedReplyInterpretationRequestSchema,
  projectUpdateStatusConfirmationSchema,
  projectUpdateAssessmentRequestSchema,
  projectManagementDraftSchema,
  projectManagementDraftOutputSchema,
  projectManagementSnapshotSelectorSchema,
  projectReportApprovalRequestSchema,
  projectReportAuditSearchSchema,
  projectWorkflowAuditSearchSchema,
  projectReportDecisionSchema,
  projectReportVersionSchema,
  ingestionReassessmentRetrySchema,
  ingestionReassessmentPageRequestSchema,
  ProjectUpdateError,
  type Actor,
  type LeadershipDraft,
  type LeadershipDraftAuditOutcome,
  type ProjectManagementDraft,
  type ProjectManagementSnapshot,
  type ProjectReportApproval,
  type ProjectReportDelivery,
  type ProjectUpdateRepository,
} from "@pdaa/domain";

type Request = {
  headers: Record<string, string | undefined>;
  correlationId: string;
  method: string;
  leadershipOrder?: string[];
};
export const LEADERSHIP_DRAFT = "LEADERSHIP_DRAFT";
export const PROJECT_UPDATE_REPOSITORY = "PROJECT_UPDATE_REPOSITORY";
export const unavailableProjectUpdateRepository: ProjectUpdateRepository = {
  async updateSuggestions() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async portfolioFreshness() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async policy() { return null; },
  async setPolicy() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async assess() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async latest() { return null; },
  async schedulePreview() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async scanScheduledProjects() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async reassessments() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async retryReassessment() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async activateEngagement() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async controlEngagement() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async processShadowEngagements() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async processEngagements() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async invitation() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async submitResponse() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async submitCadenceRequest() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async requestCapturedStatusClarification() { throw new ProjectUpdateError("DENIED"); },
  async confirmCapturedStatus() { throw new ProjectUpdateError("DENIED"); },
  async confirmCapturedFacts() { throw new ProjectUpdateError("DENIED"); },
  async jiraCommentReview() { throw new ProjectUpdateError("DENIED"); },
  async decideJiraCommentReview() { throw new ProjectUpdateError("DENIED"); },
  async interpretCapturedReply() { throw new ProjectUpdateError("DENIED"); },
  async confirmAtlasReply() { throw new ProjectUpdateError("DENIED"); },
  async atlasApproval() { throw new ProjectUpdateError("DENIED"); },
  async decideAtlasApproval() { throw new ProjectUpdateError("DENIED"); },
  async recordAtlasComment() { throw new ProjectUpdateError("DENIED"); },
  async confirmAtlasDelay() { throw new ProjectUpdateError("DENIED"); },
  async atlasDelayClarification() { throw new ProjectUpdateError("DENIED"); },
  async requestAtlasDelayClarification() { throw new ProjectUpdateError("DENIED"); },
  async atlasLeadershipAnswer() { throw new ProjectUpdateError("DENIED"); },
  async projectLeadershipAnswer() { throw new ProjectUpdateError("DENIED"); },
  async startLeadershipDraft() { throw new ProjectUpdateError("DENIED"); },
  async finishLeadershipDraft() { throw new ProjectUpdateError("DENIED"); },
  async projectDelayClarification() { throw new ProjectUpdateError("DENIED"); },
  async requestProjectDelayClarification() { throw new ProjectUpdateError("DENIED"); },
  async confirmProjectDelayCause() { throw new ProjectUpdateError("DENIED"); },
  async projectManagementDraft() { throw new ProjectUpdateError("DENIED"); },
  async projectManagementSnapshot() { throw new ProjectUpdateError("DENIED"); },
  async saveProjectManagementSnapshot() { throw new ProjectUpdateError("DENIED"); },
  async requestProjectReportApproval() { throw new ProjectUpdateError("DENIED"); },
  async projectReportForManager() { throw new ProjectUpdateError("DENIED"); },
  async decideProjectReportApproval() { throw new ProjectUpdateError("DENIED"); },
  async deliverProjectReport() { throw new ProjectUpdateError("DENIED"); },
  async projectReportAudit() { throw new ProjectUpdateError("DENIED"); },
  async projectWorkflowAudit() { throw new ProjectUpdateError("DENIED"); },
  async atlasCommentAudit() { throw new ProjectUpdateError("DENIED"); },
  async atlasManagementSnapshot() { throw new ProjectUpdateError("DENIED"); },
  async createAtlasManagementSnapshot() { throw new ProjectUpdateError("DENIED"); },
  async requestAtlasReportApproval() { throw new ProjectUpdateError("DENIED"); },
  async atlasReportApproval() { throw new ProjectUpdateError("DENIED"); },
  async decideAtlasReportApproval() { throw new ProjectUpdateError("DENIED"); },
  async distributeAtlasReport() { throw new ProjectUpdateError("DENIED"); },
  async atlasDistributedReport() { throw new ProjectUpdateError("DENIED"); },
  async captureHistory() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async purgeCaptureContent() { throw new ProjectUpdateError("UNAVAILABLE"); },
  async beginCaptureGeneration() { throw new ProjectUpdateError("UNAVAILABLE"); },
};

@ApiTags("Project updates")
@ApiBearerAuth()
@Controller("api/pmo")
export class PortfolioUpdateFreshnessController {
  constructor(
    @Inject(PROJECT_UPDATE_REPOSITORY) private readonly repository: ProjectUpdateRepository,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  @Get("portfolio-update-freshness")
  async read(@Req() req: Request, @Query() query: unknown) {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 16384)
      throw new HttpException("", 401);
    let actor: Actor;
    try { actor = await this.identity.authenticate(header.slice(7)); }
    catch { throw new HttpException("", 401); }
    if (!actor.roles.some((role) => role === "pmo_admin" || role === "portfolio_manager"))
      throw new HttpException("", 404);
    const parsed = z.strictObject({ after: projectFactIdSchema.optional() }).safeParse(query);
    if (!parsed.success) throw new HttpException("", 400);
    try { return await this.repository.portfolioFreshness(actor, parsed.data.after ?? null); }
    catch (error) {
      if (error instanceof ProjectUpdateError)
        throw new HttpException("", error.code === "DENIED" ? 404 : error.code === "INVALID_REQUEST" ? 400 : 503);
      throw error;
    }
  }
}

@ApiTags("Project updates")
@ApiBearerAuth()
@Controller("api/projects/:id")
export class ProjectUpdateController {
  constructor(
    @Inject(PROJECT_UPDATE_REPOSITORY)
    private readonly repository: ProjectUpdateRepository,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(LEADERSHIP_DRAFT) private readonly draft: LeadershipDraft | null,
  ) {}

  private async actor(req: Request): Promise<Actor> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 16384)
      throw new HttpException("", 401);
    try { return await this.identity.authenticate(header.slice(7)); }
    catch { throw new HttpException("", 401); }
  }

  private projectId(id: string) {
    if (!projectFactIdSchema.safeParse(id).success)
      throw new HttpException("", 404);
    return id;
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof ProjectUpdateError) {
        const status = {
          INVALID_REQUEST: 400,
          DENIED: 404,
          FORBIDDEN: 403,
          CONFLICT: 409,
          UNAVAILABLE: 503,
        }[error.code];
        throw new HttpException("", status);
      }
      throw error;
    }
  }

  private async leadershipAnswer<T extends LeadershipAnswer>(req: Request, projectId: string, view: LeadershipView,
    schema: z.ZodType<T>, read: (actor: Actor) => Promise<T>) {
    const load = () => this.run(async () => {
      const actor = await this.actor(req);
      const answer = await read(actor);
      if (wantsLeadershipStream(req.headers.accept) && "projectId" in answer &&
          answer.projectId !== projectId.toLowerCase()) throw new HttpException("", 500);
      return { actor, answer };
    });
    const { actor, answer } = await load();
    const draft = this.draft;
    if (!draft || req.method === "HEAD" || !wantsLeadershipStream(req.headers.accept)) return answer;
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new HttpException("", 500);
    const inputs = leadershipClaims(view, parsed.data).map(({ slot, claim }) => ({ slot, evidenceIds: claim.evidenceIds }));
    const slots = inputs.map(({ slot }) => slot);
    if (slots.length < 2) return answer;
    try {
      const runId = await this.repository.startLeadershipDraft(actor, projectId, { view, metadata: draft.metadata, inputs }, req.correlationId);
      let outcome: LeadershipDraftAuditOutcome = { outcome: "UNAVAILABLE" };
      try {
        const order = validateLeadershipDraft(await draft(slots.slice()), slots);
        outcome = order ? { outcome: "ORDERED", order } : { outcome: "INVALID_ORDER" };
      } catch { /* Record the bounded outcome without provider diagnostics. */ }
      await this.repository.finishLeadershipDraft(actor, projectId, runId, outcome, req.correlationId);
      if (outcome.outcome === "ORDERED") req.leadershipOrder = outcome.order;
    } catch { /* Use the deterministic order when audit or drafting is unavailable. */ }
    // The model may have been waiting while the viewer's grants or sources changed.
    return (await load()).answer;
  }

  @Get("project-update-policy")
  async policy(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    return this.run(() => this.repository.policy(actor, id));
  }

  @Get("jira-comment-review")
  async jiraCommentReview(@Req() req: Request, @Param("id") rawId: string, @Query() target: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.jiraCommentReview(actor, this.projectId(rawId), target));
  }

  @Post("jira-comment-review")
  @HttpCode(200)
  async decideJiraCommentReview(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.decideJiraCommentReview(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Get("atlas-approval")
  async atlasApproval(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.atlasApproval(actor, this.projectId(rawId)));
  }

  @Post("atlas-approval")
  @HttpCode(200)
  async decideAtlasApproval(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.decideAtlasApproval(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Post("atlas-comment-receipt")
  @HttpCode(200)
  async recordAtlasComment(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.recordAtlasComment(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Post("atlas-delay-confirmation")
  @HttpCode(200)
  async confirmAtlasDelay(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.confirmAtlasDelay(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Get("atlas-leadership-answer")
  async atlasLeadershipAnswer(@Req() req: Request, @Param("id") rawId: string, @Query("priorSnapshotId") priorSnapshotId?: string) {
    return this.leadershipAnswer(req, rawId, "atlas", atlasLeadershipAnswerSchema, actor => {
      if (!z.uuid().optional().safeParse(priorSnapshotId).success) throw new HttpException("", 400);
      return this.repository.atlasLeadershipAnswer(actor, this.projectId(rawId), priorSnapshotId);
    });
  }

  @Post("leadership-answer")
  @HttpCode(200)
  async projectLeadershipAnswer(@Req() req: Request, @Param("id") rawId: string, @Body() question: unknown) {
    return this.leadershipAnswer(req, rawId, "project", projectLeadershipAnswerSchema,
      actor => this.repository.projectLeadershipAnswer(actor, this.projectId(rawId), question));
  }

  @Get("delay-clarification")
  async projectDelayClarification(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.projectDelayClarification(actor, this.projectId(rawId)));
  }

  @Post("delay-clarification")
  @HttpCode(200)
  async requestProjectDelayClarification(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.requestProjectDelayClarification(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Post("delay-clarification/confirmation")
  @HttpCode(200)
  async confirmProjectDelayCause(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.confirmProjectDelayCause(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Get("management-draft")
  async projectManagementDraft(@Req() req: Request, @Param("id") rawId: string, @Query("snapshotId") rawSnapshot?: string) {
    const actor = await this.actor(req);
    const projectId = this.projectId(rawId);
    const snapshot = projectManagementSnapshotSelectorSchema.optional().safeParse(rawSnapshot);
    if (!snapshot.success) throw new HttpException("", 400);
    const snapshotId = snapshot.data;
    if (snapshotId) {
      const saved = await this.run(() => this.repository.projectManagementSnapshot(actor, projectId, snapshotId));
      return this.renderSavedManagementReport(saved, snapshotId !== "scheduled");
    }
    return this.renderManagementDraft(await this.run(() => this.repository.projectManagementDraft(actor, projectId)));
  }

  @Post("management-draft")
  @HttpCode(200)
  async saveManagementDraft(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const expected = projectManagementDraftSchema.safeParse(body);
    if (!expected.success) throw new HttpException("", 400);
    const saved = await this.run(() => this.repository.saveProjectManagementSnapshot(
      actor, this.projectId(rawId), expected.data, req.correlationId));
    return this.renderSavedManagementReport(saved);
  }

  @Post("management-draft/approval-request")
  @HttpCode(200)
  async requestProjectReportApproval(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const command = projectReportApprovalRequestSchema.safeParse(body);
    if (!command.success) throw new HttpException("", 400);
    const saved = await this.run(() => this.repository.requestProjectReportApproval(
      actor, this.projectId(rawId), command.data.snapshotId, req.correlationId));
    return this.renderSavedManagementReport(saved);
  }

  @Get("management-report-approval")
  async projectReportForManager(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const saved = await this.run(() => this.repository.projectReportForManager(actor, this.projectId(rawId)));
    return saved ? this.renderSavedManagementReport(saved) : null;
  }

  @Post("management-report-approval")
  @HttpCode(200)
  async decideProjectReportApproval(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const projectId = this.projectId(rawId);
    const command = projectReportDecisionSchema.safeParse(body);
    if (!command.success) throw new HttpException("", 400);
    if (command.data.decision === "APPROVED") {
      const review = await this.run(() => this.repository.projectReportForManager(actor, projectId, command.data.snapshotId));
      const approval = review?.approval;
      if (!review || approval?.requestId !== command.data.requestId) throw new HttpException("", 409);
      if (approval.state === "PENDING")
        await this.renderManagementDraft(review.draft, review.snapshotId,
          { ...approval, state: "APPROVED", decidedAt: approval.requestedAt });
    }
    const saved = await this.run(() => this.repository.decideProjectReportApproval(actor, projectId, command.data, req.correlationId));
    return this.renderSavedManagementReport(saved);
  }

  @Post("management-report-approval/delivery")
  @HttpCode(200)
  async deliverProjectReport(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const command = projectReportVersionSchema.safeParse(body);
    if (!command.success) throw new HttpException("", 400);
    const saved = await this.run(() => this.repository.deliverProjectReport(actor, this.projectId(rawId), command.data, req.correlationId));
    return this.renderSavedManagementReport(saved);
  }

  @Get("management-report-audit")
  async projectReportAudit(@Req() req: Request, @Param("id") rawId: string, @Query() query: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("pmo_admin")) throw new HttpException("", 404);
    const search = projectReportAuditSearchSchema.safeParse(query);
    if (!search.success) throw new HttpException("", 400);
    return this.run(() => this.repository.projectReportAudit(actor, this.projectId(rawId), search.data));
  }

  @Get("workflow-audit")
  async projectWorkflowAudit(@Req() req: Request, @Param("id") rawId: string, @Query() query: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("pmo_admin")) throw new HttpException("", 404);
    const search = projectWorkflowAuditSearchSchema.safeParse(query);
    if (!search.success) throw new HttpException("", 400);
    return this.run(() => this.repository.projectWorkflowAudit(actor, this.projectId(rawId), search.data));
  }

  @Get("atlas-comment-audit")
  async atlasCommentAudit(@Req() req: Request, @Param("id") rawId: string, @Query() query: unknown) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("pmo_admin")) throw new HttpException("", 404);
    const search = atlasCommentAuditSearchSchema.safeParse(query);
    if (!search.success) throw new HttpException("", 400);
    return this.run(() => this.repository.atlasCommentAudit(actor, this.projectId(rawId), search.data));
  }

  private async renderSavedManagementReport(saved: ProjectManagementSnapshot, identify = true) {
    const report = await this.renderManagementDraft(saved.draft, identify ? saved.snapshotId : undefined, saved.approval, saved.delivery);
    if (!saved.contentExpiresAt) return report;
    if (Date.parse(saved.contentExpiresAt) <= Date.now()) throw new HttpException("", 404);
    return projectManagementDraftOutputSchema.parse({ ...report, contentExpiresAt: saved.contentExpiresAt });
  }

  private async renderManagementDraft(draft: ProjectManagementDraft, snapshotId?: string,
    approval?: ProjectReportApproval, delivery?: ProjectReportDelivery) {
    try { return projectManagementDraftOutputSchema.parse(await renderProjectManagementDraft(draft, snapshotId, approval, delivery)); }
    catch { throw new HttpException("", 503); }
  }

  @Get("atlas-delay-clarification")
  async atlasDelayClarification(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.atlasDelayClarification(actor, this.projectId(rawId)));
  }

  @Post("atlas-delay-clarification")
  @HttpCode(200)
  async requestAtlasDelayClarification(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.requestAtlasDelayClarification(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Get("atlas-management-snapshot")
  async atlasManagementSnapshot(@Req() req: Request, @Param("id") rawId: string, @Query("snapshotId") snapshotId?: string) {
    const actor = await this.actor(req);
    if (!z.uuid().optional().safeParse(snapshotId).success) throw new HttpException("", 400);
    const snapshot = await this.run(() => this.repository.atlasManagementSnapshot(actor, this.projectId(rawId), snapshotId));
    return snapshot ? renderAtlasManagementSnapshot(snapshot) : null;
  }

  @Post("atlas-management-snapshot")
  @HttpCode(200)
  async createAtlasManagementSnapshot(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    if (!z.strictObject({}).safeParse(body).success) throw new HttpException("", 400);
    const snapshot = await this.run(() => this.repository.createAtlasManagementSnapshot(actor, this.projectId(rawId), req.correlationId));
    return renderAtlasManagementSnapshot(snapshot);
  }

  @Post("atlas-management-snapshot/approval-request")
  @HttpCode(200)
  async requestAtlasReportApproval(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const snapshot = await this.run(() => this.repository.requestAtlasReportApproval(actor, this.projectId(rawId), body, req.correlationId));
    return atlasManagementPreview(snapshot);
  }

  @Get("atlas-report-approval")
  async atlasReportApproval(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const review = await this.run(() => this.repository.atlasReportApproval(actor, this.projectId(rawId)));
    return review ? { ...atlasManagementPreview(review.snapshot), distribution: review.distribution } : null;
  }

  @Post("atlas-report-approval")
  @HttpCode(200)
  async decideAtlasReportApproval(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    const command = atlasReportDecisionSchema.safeParse(body);
    if (!command.success) throw new HttpException("", 400);
    if (command.data.decision === "APPROVED") {
      const review = await this.run(() => this.repository.atlasReportApproval(actor, id));
      const report = review?.snapshot;
      if (report?.id !== command.data.snapshotId || report.approval?.requestId !== command.data.requestId)
        throw new HttpException("", 409);
      if (report.approvalState === "PENDING") {
        try {
          const output = await renderAtlasManagementSnapshot({ ...report, approvalState: "APPROVED" });
          atlasManagementOutputSchema.parse(output);
        }
        catch { throw new HttpException("", 503); }
      }
    }
    // The write rechecks the request and authorization after rendering outside the project lock.
    const snapshot = await this.run(() => this.repository.decideAtlasReportApproval(actor, id, command.data, req.correlationId));
    return atlasManagementPreview(snapshot);
  }

  @Post("atlas-report-distribution")
  @HttpCode(200)
  async distributeAtlasReport(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    return this.run(() => this.repository.distributeAtlasReport(actor, this.projectId(rawId), body, req.correlationId));
  }

  @Get("atlas-report-distribution")
  async atlasDistributedReport(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const delivered = await this.run(() => this.repository.atlasDistributedReport(actor, this.projectId(rawId)));
    return delivered ? { ...await renderAtlasManagementSnapshot(delivered.snapshot), distribution: delivered.distribution } : null;
  }

  @Get("update-suggestions")
  async updateSuggestions(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    return this.run(() => this.repository.updateSuggestions(actor, id));
  }

  @Post("project-update-policy")
  @HttpCode(200)
  async setPolicy(
    @Req() req: Request,
    @Param("id") rawId: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    const parsed = projectUpdatePolicyChangeSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() =>
      this.repository.setPolicy(actor, id, parsed.data, req.correlationId),
    );
  }

  @Post("project-update-assessments")
  @HttpCode(201)
  async assess(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    if (!projectUpdateAssessmentRequestSchema.safeParse(body).success)
      throw new HttpException("", 400);
    return this.run(() =>
      this.repository.assess(actor, id, req.correlationId),
    );
  }

  @Get("project-update-assessments/latest")
  async latest(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    return this.run(() => this.repository.latest(actor, id));
  }

  @Post("project-update-engagements")
  @HttpCode(200)
  async activateEngagement(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    const parsed = projectUpdateEngagementActivationSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.activateEngagement(
      actor, id, parsed.data.expectedPolicyRevision, req.correlationId,
    ));
  }

  @Post("project-update-engagement-control")
  @HttpCode(200)
  async controlEngagement(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    const parsed = projectUpdateEngagementControlSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.controlEngagement(actor, id, parsed.data, req.correlationId));
  }

  @Get("project-update-schedule-preview")
  async schedulePreview(@Req() req: Request, @Param("id") rawId: string) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    return this.run(() => this.repository.schedulePreview(actor, id));
  }

  @Get("ingestion-reassessments")
  async reassessments(@Req() req: Request, @Param("id") rawId: string, @Query() query: Record<string, unknown>) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    if (Object.keys(query).some((key) => key !== "cursor") ||
        (query.cursor !== undefined && !projectFactIdSchema.safeParse(query.cursor).success))
      throw new HttpException("", 400);
    return this.run(() => this.repository.reassessments(actor, id, query.cursor as string | undefined));
  }

  // Read-only page: the cursor is a position, not a source-access grant.
  @Post("ingestion-reassessment-pages")
  @HttpCode(200)
  async reassessmentPage(@Req() req: Request, @Param("id") rawId: string,
    @Query() query: Record<string, unknown>, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) throw new HttpException("", 415);
    const parsed = ingestionReassessmentPageRequestSchema.safeParse(body);
    if (Object.keys(query).length !== 0 || !parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.reassessments(actor, id, parsed.data.cursor));
  }

  @Post("ingestion-reassessment-retries")
  @HttpCode(200)
  async retryReassessment(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = ingestionReassessmentRetrySchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.retryReassessment(actor, id, parsed.data, req.correlationId));
  }

  @Get("project-update-capture-history")
  async captureHistory(@Req() req: Request, @Param("id") rawId: string, @Query() query: Record<string, unknown>) {
    const actor = await this.actor(req);
    const id = this.projectId(rawId);
    if (Object.keys(query).some((key) => key !== "cursor") ||
        (query.cursor !== undefined && !projectFactIdSchema.safeParse(query.cursor).success))
      throw new HttpException("", 400);
    return this.run(() => this.repository.captureHistory(actor, id, query.cursor as string | undefined));
  }

  @Post("project-update-capture-generations")
  @HttpCode(201)
  async beginCaptureGeneration(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = projectUpdateCaptureGenerationSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.beginCaptureGeneration(actor, id, parsed.data, req.correlationId));
  }

  @Post("project-update-status-confirmations")
  @HttpCode(200)
  async confirmCapturedStatus(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = projectUpdateStatusConfirmationSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.confirmCapturedStatus(actor, id, parsed.data, req.correlationId));
  }

  @Post("project-update-fact-confirmations")
  @HttpCode(200)
  async confirmCapturedFacts(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = projectUpdateFactConfirmationSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.confirmCapturedFacts(actor, id, parsed.data, req.correlationId));
  }

  @Post("project-update-reply-interpretations")
  @HttpCode(200)
  async interpretCapturedReply(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = capturedReplyInterpretationRequestSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.interpretCapturedReply(actor, id, parsed.data, req.correlationId));
  }

  @Post("project-update-status-clarifications")
  @HttpCode(200)
  async requestCapturedStatusClarification(@Req() req: Request, @Param("id") rawId: string, @Body() body: unknown) {
    const actor = await this.actor(req), id = this.projectId(rawId);
    const parsed = projectUpdateClarificationRequestSchema.safeParse(body);
    if (!parsed.success) throw new HttpException("", 400);
    return this.run(() => this.repository.requestCapturedStatusClarification(actor, id, parsed.data, req.correlationId));
  }
}
