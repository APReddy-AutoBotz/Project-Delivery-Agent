import type { Actor, Role } from "./actor.js";
import type { AccessOperation } from "./access-operation.js";
import type { ScheduledRetentionRuns } from "./retention-run.js";
export type { AccessOperation } from "./access-operation.js";
export * from "./access-operation-search.js";
export * from "./retention-run.js";
export { roles, roleSchema, type Role, type Actor } from "./actor.js";
export * from "./project-facts.js";
export * from "./evidence-responses.js";
export * from "./canonical-project.js";
export {
  resolveSourceAuthority,
  isBlockerOpenedAtFactType,
  sourceAuthorityPolicySchema,
  sourceAuthoritySnapshotSchema,
  type SourceAuthorityPolicy,
  type SourceAuthoritySnapshot,
} from "./source-authority.js";

export { assessFact, provenanceSchema, type Provenance } from "./fact-state.js";
export {
  authorityDefinitionSchema,
  authorityTargetSchema,
  authorityPolicyChangeSchema,
  assessmentCaptureSchema,
  assessmentReadSchema,
  type AuthorityDefinition,
  type AuthorityPolicyChange,
  type AuthorityTarget,
  type AssessmentCapture,
  type AssessmentRead,
  type AuthorityAssessment,
  type AuthorityPolicyEvent,
  type ActiveAuthorityPolicy,
  type AssessmentDelivery,
  type AuthorityRepository,
} from "./authority-persistence.js";
export {
  assessTemporalFactHistory,
  temporalFactSnapshotSchema,
  type TemporalFactSnapshot,
} from "./temporal-facts.js";

export interface Project {
  id: string;
  portfolioId: string;
  code: string;
  name: string;
  description: string;
  reportedStatus: string;
}
export class AccessAdministrationDenied extends Error {
  constructor() {
    super("Access administration denied");
  }
}
export interface Grant {
  subject: string;
  scopeType: "project" | "portfolio";
  scopeId: string;
  role: Role;
}
export function canReadProject(
  actor: Actor,
  project: Project,
  grants: Grant[],
): boolean {
  return grants.some(
    (g) =>
      g.subject === actor.subject &&
      (g.scopeType === "project"
        ? g.scopeId === project.id
        : g.scopeId === project.portfolioId),
  );
}

export interface ProjectRepository {
  listProjects(actor: Actor): Promise<Project[]>;
  getProject(actor: Actor, id: string): Promise<Project | null>;
  recordSignIn(
    actor: Pick<Actor, "customerId" | "subject">,
    mode: "oidc" | "development",
    correlationId: string,
  ): Promise<void>;
  recordSignOut(actor: Pick<Actor, "customerId" | "subject">, correlationId: string): Promise<void>;
  setGrant(actor: Actor, grant: Grant, correlationId: string): Promise<void>;
  revokeGrant(
    actor: Actor,
    grant: Omit<Grant, "role">,
    correlationId: string,
  ): Promise<void>;
  listAudit(
    actor: Actor,
  ): Promise<{ id: string; event: string; actor: string; occurredAt: Date }[]>;
  listAccessOperations(actor: Actor): Promise<AccessOperation[]>;
  listScheduledRetentionRuns(actor: Actor): Promise<ScheduledRetentionRuns>;
  ready(): Promise<boolean>;
  heartbeat(): Promise<Date | null>;
}

// TR-STACK-005: tasks receive a narrow persistence port, never an ORM client.
export interface WorkerHeartbeatRepository {
  recordHeartbeat(occurredAt: Date): Promise<void>;
}
export * from "./milestone-consistency.js";
export * from "./milestone-persistence.js";
export * from "./milestone-reconciliation.js";
export * from "./scalar-reconciliation-identity.js";
export * from "./scalar-reconciliation.js";
export * from "./connector.js";
export * from "./connector-comment.js";
export * from "./spreadsheet-preview.js";
export * from "./unranked-milestone.js";
export * from "./ingestion-persistence.js";
export * from "./ingestion-persistence-error.js";
export * from "./overdue-signals.js";
export * from "./freshness-signals.js";
export * from "./completeness-signals.js";
export * from "./blocker-age-signals.js";
export * from "./delivery-health.js";
export * from "./health-assessment.js";
export * from "./delivery-concern.js";
export * from "./project-update-schedule.js";
export * from "./project-updates.js";
export * from "./project-update-engagement.js";

export * from "./project-update-capture.js";
export * from "./project-leadership-answer.js";
export * from "./project-management-draft.js";
export * from "./project-workflow-audit.js";
export * from "./project-report-schedule.js";
export * from "./atlas-update-approval.js";
export * from "./delivery-advice.js";
export * from "./update-advice.js";
export * from "./pm-action-queue.js";
export * from "./blocker-age-advice.js";
export type { ProjectUpdateRepository } from "./project-update-repository.js";
export * from "./jira-comment-review.js";
export { ingestionReassessmentRetrySchema, ingestionReassessmentItemSchema, ingestionReassessmentPageSchema, ingestionReassessmentPageRequestSchema } from "./ingestion-reassessment.js";
export type { IngestionReassessmentRetry, IngestionReassessmentItem, IngestionReassessmentPage } from "./ingestion-reassessment.js";
export * from "./milestone-conflict-observation.js";
export * from "./milestone-request-observation.js";
export * from "./scalar-conflict-observation.js";
export * from "./milestone-state-disagreement.js";
export * from "./csv-comparison-state.js";
export * from "./csv-comparison-overlay.js";
export * from "./xlsx-comparison-state.js";
export * from "./outbound-shadow.js";
