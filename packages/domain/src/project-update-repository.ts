// TR-API-001: application port depends on contracts without schema cycles.
import type { Actor } from "./actor.js";
import type { AtlasApprovalView, AtlasCommentAuditPage, AtlasCommentAuditSearch, AtlasCommentReceipt,
  AtlasDelayAssessment, AtlasDelayClarification, AtlasLeadershipAnswer, AtlasManagementSnapshot,
  AtlasReportDistributionReceipt } from "./atlas-update-approval.js";
import type { IngestionReassessmentRetry, IngestionReassessmentItem, IngestionReassessmentPage } from "./ingestion-reassessment.js";
import type { ProjectUpdateEngagementControl, ProjectUpdateEngagementStatus, ProjectUpdateEngagementView } from "./project-update-engagement.js";
import type { ProjectUpdateCaptureHistory, ProjectUpdateCadenceRequestReceipt, ProjectUpdateRecipientRequestView, ProjectUpdateResponseReceipt,
  CapturedReplyInterpretation, ProjectUpdateClarificationReceipt, ProjectUpdateFactConfirmationReceipt, ProjectUpdateStatusConfirmationReceipt } from "./project-update-capture.js";
import type { PortfolioUpdateFreshnessPage, ProjectUpdatePolicyView, ProjectUpdatePolicyChange, ProjectUpdateAssessmentView } from "./project-updates.js";
import type { ProjectUpdateSchedulePreview } from "./project-update-schedule.js";
import type { LeadershipDraftAuditInput, LeadershipDraftAuditOutcome, ProjectDelayCauseConfirmation, ProjectDelayClarification, ProjectDelayClarificationReview,
  ProjectLeadershipAnswer } from "./project-leadership-answer.js";
import type { ProjectManagementDraft, ProjectManagementSnapshot, ProjectReportAuditPage, ProjectReportAuditSearch,
  ProjectReportDecision, ProjectReportVersion } from "./project-management-draft.js";
import type { UpdateAdviceSnapshot } from "./update-advice.js";
import type { ProjectWorkflowAuditPage, ProjectWorkflowAuditSearch } from "./project-workflow-audit.js";
import type { JiraCommentReview } from "./jira-comment-review.js";

export interface ProjectUpdateRepository {
  updateSuggestions(actor: Actor, projectId: string): Promise<UpdateAdviceSnapshot>;
  portfolioFreshness(actor: Actor, after: string | null): Promise<PortfolioUpdateFreshnessPage>;
  policy(actor: Actor, projectId: string): Promise<ProjectUpdatePolicyView | null>;
  setPolicy(actor: Actor, projectId: string, change: ProjectUpdatePolicyChange, correlationId: string): Promise<ProjectUpdatePolicyView>;
  assess(actor: Actor, projectId: string, correlationId: string): Promise<ProjectUpdateAssessmentView>;
  latest(actor: Actor, projectId: string): Promise<ProjectUpdateAssessmentView | null>;
  schedulePreview(actor: Actor, projectId: string): Promise<ProjectUpdateSchedulePreview>;
  scanScheduledProjects(limit: number, correlationId?: string, workerJobId?: string): Promise<number>;
  reassessments(actor: Actor, projectId: string, cursor?: string | null): Promise<IngestionReassessmentPage>;
  retryReassessment(actor: Actor, projectId: string, change: IngestionReassessmentRetry, correlationId: string): Promise<IngestionReassessmentItem>;
  activateEngagement(actor: Actor, projectId: string, expectedPolicyRevision: number, correlationId: string): Promise<ProjectUpdateEngagementView | null>;
  controlEngagement(actor: Actor, projectId: string, command: ProjectUpdateEngagementControl, correlationId: string): Promise<ProjectUpdateEngagementStatus>;
  processShadowEngagements(limit: number): Promise<number>;
  processEngagements(limit: number, correlationId?: string, workerJobId?: string): Promise<number>;
  invitation(actor: Actor, locator: string): Promise<ProjectUpdateRecipientRequestView>;
  submitResponse(actor: Actor, locator: string, submission: unknown, correlationId: string): Promise<ProjectUpdateResponseReceipt>;
  submitCadenceRequest(actor: Actor, locator: string, submission: unknown, correlationId: string): Promise<ProjectUpdateCadenceRequestReceipt>;
  requestCapturedStatusClarification(actor: Actor, projectId: string, request: unknown, correlationId: string): Promise<ProjectUpdateClarificationReceipt>;
  confirmCapturedStatus(actor: Actor, projectId: string, confirmation: unknown, correlationId: string): Promise<ProjectUpdateStatusConfirmationReceipt>;
  confirmCapturedFacts(actor: Actor, projectId: string, confirmation: unknown, correlationId: string): Promise<ProjectUpdateFactConfirmationReceipt>;
  jiraCommentReview(actor: Actor, projectId: string, target: unknown): Promise<JiraCommentReview | null>;
  decideJiraCommentReview(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<JiraCommentReview>;
  interpretCapturedReply(actor: Actor, projectId: string, request: unknown, correlationId: string): Promise<CapturedReplyInterpretation>;
  confirmAtlasReply(actor: Actor, locator: string, confirmation: unknown, correlationId: string): Promise<{ approvalId: string }>;
  atlasApproval(actor: Actor, projectId: string): Promise<AtlasApprovalView | null>;
  decideAtlasApproval(actor: Actor, projectId: string, decision: unknown, correlationId: string): Promise<AtlasApprovalView>;
  recordAtlasComment(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<AtlasCommentReceipt>;
  confirmAtlasDelay(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<AtlasDelayAssessment>;
  atlasDelayClarification(actor: Actor, projectId: string): Promise<AtlasDelayClarification | null>;
  requestAtlasDelayClarification(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<AtlasDelayClarification>;
  atlasLeadershipAnswer(actor: Actor, projectId: string, priorSnapshotId?: string): Promise<AtlasLeadershipAnswer>;
  projectLeadershipAnswer(actor: Actor, projectId: string, question: unknown): Promise<ProjectLeadershipAnswer>;
  startLeadershipDraft(actor: Actor, projectId: string, input: LeadershipDraftAuditInput, correlationId: string): Promise<string>;
  finishLeadershipDraft(actor: Actor, projectId: string, runId: string, result: LeadershipDraftAuditOutcome, correlationId: string): Promise<void>;
  projectDelayClarification(actor: Actor, projectId: string): Promise<ProjectDelayClarificationReview | null>;
  requestProjectDelayClarification(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<ProjectDelayClarification>;
  confirmProjectDelayCause(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<ProjectDelayCauseConfirmation>;
  projectManagementDraft(actor: Actor, projectId: string): Promise<ProjectManagementDraft>;
  projectManagementSnapshot(actor: Actor, projectId: string, snapshotId: string): Promise<ProjectManagementSnapshot>;
  saveProjectManagementSnapshot(actor: Actor, projectId: string, expected: ProjectManagementDraft, correlationId: string): Promise<ProjectManagementSnapshot>;
  requestProjectReportApproval(actor: Actor, projectId: string, snapshotId: string, correlationId: string): Promise<ProjectManagementSnapshot>;
  projectReportForManager(actor: Actor, projectId: string, snapshotId?: string): Promise<ProjectManagementSnapshot | null>;
  decideProjectReportApproval(actor: Actor, projectId: string, decision: ProjectReportDecision, correlationId: string): Promise<ProjectManagementSnapshot>;
  deliverProjectReport(actor: Actor, projectId: string, version: ProjectReportVersion, correlationId: string): Promise<ProjectManagementSnapshot>;
  projectReportAudit(actor: Actor, projectId: string, search: ProjectReportAuditSearch): Promise<ProjectReportAuditPage>;
  projectWorkflowAudit(actor: Actor, projectId: string, search: ProjectWorkflowAuditSearch): Promise<ProjectWorkflowAuditPage>;
  atlasCommentAudit(actor: Actor, projectId: string, search: AtlasCommentAuditSearch): Promise<AtlasCommentAuditPage>;
  atlasManagementSnapshot(actor: Actor, projectId: string, snapshotId?: string): Promise<AtlasManagementSnapshot | null>;
  createAtlasManagementSnapshot(actor: Actor, projectId: string, correlationId: string): Promise<AtlasManagementSnapshot>;
  requestAtlasReportApproval(actor: Actor, projectId: string, request: unknown, correlationId: string): Promise<AtlasManagementSnapshot>;
  atlasReportApproval(actor: Actor, projectId: string): Promise<{ snapshot: AtlasManagementSnapshot; distribution: AtlasReportDistributionReceipt | null } | null>;
  decideAtlasReportApproval(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<AtlasManagementSnapshot>;
  distributeAtlasReport(actor: Actor, projectId: string, command: unknown, correlationId: string): Promise<AtlasReportDistributionReceipt>;
  atlasDistributedReport(actor: Actor, projectId: string): Promise<{ snapshot: AtlasManagementSnapshot; distribution: AtlasReportDistributionReceipt } | null>;
  captureHistory(actor: Actor, projectId: string, cursor?: string | null): Promise<ProjectUpdateCaptureHistory>;
  purgeCaptureContent(correlationId?: string, workerJobId?: string): Promise<number>;
  beginCaptureGeneration(actor: Actor, projectId: string, change: unknown, correlationId: string): Promise<ProjectUpdateEngagementView>;
}
