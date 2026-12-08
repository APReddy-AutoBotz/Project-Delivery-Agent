import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  Inject,
  HttpCode,
  HttpException,
  Header,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IdentityService } from "@pdaa/platform";
import {
  HealthAssessmentError,
  healthAssessmentCommandSchema,
  healthAssessmentRetentionChangeSchema,
  blockerAgeThresholdPolicyChangeSchema,
  scheduleHealthPolicyChangeSchema,
  projectFactIdSchema,
  type Actor,
  type ScheduleAdviceHealthRepository,
} from "@pdaa/domain";

type Request = {
  headers: Record<string, string | undefined>;
  correlationId: string;
};
export const HEALTH_ASSESSMENT_REPOSITORY = "HEALTH_ASSESSMENT_REPOSITORY";
export const unavailableHealthAssessmentRepository: ScheduleAdviceHealthRepository = {
  async scheduleSuggestions() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async create() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async latest() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async scheduleHealthPolicy() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async setScheduleHealthPolicy() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async retention() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async setRetention() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async blockerAgeThresholdPolicy() { throw new HealthAssessmentError("UNAVAILABLE"); },
  async setBlockerAgeThresholdPolicy() { throw new HealthAssessmentError("UNAVAILABLE"); },
};
@ApiTags("Health assessments")
@ApiBearerAuth()
@Controller("api")
export class HealthAssessmentController {
  constructor(
    @Inject(HEALTH_ASSESSMENT_REPOSITORY)
    private readonly repository: ScheduleAdviceHealthRepository,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}
  private async actor(req: Request): Promise<Actor> {
    const header = req.headers.authorization;
    if (!header?.startsWith("Bearer ") || header.length > 16384)
      throw new HttpException("", 401);
    try { return await this.identity.authenticate(header.slice(7)); }
    catch { throw new HttpException("", 401); }
  }
  private async pmoAdmin(req: Request) {
    const actor = await this.actor(req);
    if (!actor.roles.includes("pmo_admin")) throw new HttpException("", 403);
    return actor;
  }
  private async run<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof HealthAssessmentError) {
        const status = {
          INVALID_REQUEST: 400,
          DENIED: 404,
          FORBIDDEN: 403,
          CONFLICT: 409,
          IDEMPOTENCY_RESULT_EXPIRED: 409,
          RETENTION_REQUIRED: 503,
          UNAVAILABLE: 503,
        }[error.code];
        throw new HttpException("", status);
      }
      throw error;
    }
  }
  @Post("projects/:id/health-assessments")
  @HttpCode(201)
  async create(@Req() req: Request, @Param("id") id: string, @Body() body: unknown) {
    const actor = await this.actor(req);
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    const command = healthAssessmentCommandSchema.safeParse(body);
    if (!command.success) throw new HttpException("", 400);
    return this.run(() =>
      this.repository.create(actor, id, command.data.commandKey, req.correlationId),
    );
  }
  @Get("projects/:id/health-assessments/latest")
  async latest(@Req() req: Request, @Param("id") id: string) {
    const actor = await this.actor(req);
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    return this.run(() => this.repository.latest(actor, id));
  }
  @Get("projects/:id/delivery-suggestions")
  async scheduleSuggestions(@Req() req: Request, @Param("id") id: string) {
    const actor = await this.actor(req);
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    return this.run(() => this.repository.scheduleSuggestions(actor, id));
  }
  @Get("projects/:id/schedule-health-policy")
  async scheduleHealthPolicy(@Req() req: Request, @Param("id") id: string) {
    const actor = await this.actor(req);
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    return this.run(() => this.repository.scheduleHealthPolicy(actor, id));
  }
  @Post("projects/:id/schedule-health-policy")
  @HttpCode(200)
  async setScheduleHealthPolicy(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.actor(req);
    if (!projectFactIdSchema.safeParse(id).success) throw new HttpException("", 404);
    const policy = scheduleHealthPolicyChangeSchema.safeParse(body);
    if (!policy.success) throw new HttpException("", 400);
    return this.run(() =>
      this.repository.setScheduleHealthPolicy(
        actor,
        id,
        policy.data,
        req.correlationId,
      ),
    );
  }
  @Get("admin/health-assessment-retention")
  @Header("Cache-Control", "no-store")
  async retention(@Req() req: Request) {
    const actor = await this.pmoAdmin(req);
    return this.run(() => this.repository.retention(actor));
  }
  @Post("admin/health-assessment-retention")
  @HttpCode(200)
  @Header("Cache-Control", "no-store")
  async setRetention(@Req() req: Request, @Body() body: unknown) {
    const actor = await this.pmoAdmin(req);
    const change = healthAssessmentRetentionChangeSchema.safeParse(body);
    if (!change.success) throw new HttpException("", 400);
    const { expectedRevision, ...policy } = change.data;
    return this.run(() =>
      this.repository.setRetention(actor, policy, req.correlationId, expectedRevision),
    );
  }
  @Get("admin/blocker-age-threshold-policy")
  async blockerAgeThresholdPolicy(@Req() req: Request) {
    const actor = await this.pmoAdmin(req);
    return this.run(() => this.repository.blockerAgeThresholdPolicy(actor));
  }
  @Post("admin/blocker-age-threshold-policy")
  @HttpCode(200)
  async setBlockerAgeThresholdPolicy(
    @Req() req: Request,
    @Body() body: unknown,
  ) {
    const actor = await this.pmoAdmin(req);
    const policy = blockerAgeThresholdPolicyChangeSchema.safeParse(body);
    if (!policy.success) throw new HttpException("", 400);
    return this.run(() =>
      this.repository.setBlockerAgeThresholdPolicy(
        actor,
        policy.data,
        req.correlationId,
      ),
    );
  }
}
