import { z } from "zod";
import { canonicalSubjectSchema } from "./canonical-project.js";
import { projectUpdateEngagementChangeSchema } from "./project-update-engagement.js";
import { projectAuditFilters, projectReportAuditPageSize, validProjectAuditWindow } from "./project-management-draft.js";
import { jiraCommentDecisionChoiceSchema, jiraCommentDecisionEvent, jiraCommentDecisionReasonSchema } from "./jira-comment-review.js";

export const projectDispatchAuditEvents = [
  "project_update.stage.claimed",
  "project_update.stage.released",
  "project_update.stage.deferred",
  "project_update.stage.suppressed",
  "project_update.stage.captured",
  "project_update.stage.handed_off",
  "project_update.stage.sent",
  "project_update.stage.handoff_unverified",
  "project_update.stage.retry_scheduled",
] as const;

export const scheduledReassessmentAuditEvents = [
  "ingestion.reassessment.claimed",
  "ingestion.reassessment.completed",
  "ingestion.reassessment.blocked",
  "ingestion.reassessment.failed",
  "ingestion.reassessment.contention",
] as const;

export const scheduledReportAuditEvents = {
  frozen: "project_report.scheduled_draft.frozen",
  rendered: "project_report.scheduled_draft.rendered",
} as const;

export const connectorJobOutcomeAuditEvent = "ingestion.connector_job.outcome";
export const projectUpdateEngagementControlEvent = "project_update.engagement.controlled";
export const projectUpdateCadenceRequestEvent = "project_update.recipient_cadence.requested";

export const replyInterpretationAuditEvents = {
  started: "project_update.response.interpretation_started",
  finished: "project_update.response.interpreted",
  blocked: "project_update.response.interpretation_dispatch_blocked",
  withheld: "project_update.response.interpretation_result_withheld",
} as const;

export const projectWorkflowAuditEvents = [
  "project_update.policy.changed",
  "project_update.assessed",
  projectUpdateEngagementControlEvent,
  projectUpdateCadenceRequestEvent,
  "outbound.project_shadow.changed",
  "project_update.response.recorded",
  "project_update.response.status_confirmed",
  "project_update.response.forecast_confirmed",
  jiraCommentDecisionEvent,
  ...Object.values(replyInterpretationAuditEvents),
  "leadership.draft.started",
  "leadership.draft.finished",
  "project_delay.clarification_requested",
  "project_delay.cause_confirmed",
  "ingestion.reassessment.queued",
  ...scheduledReassessmentAuditEvents,
  "ingestion.reassessment.retried",
  connectorJobOutcomeAuditEvent,
  ...projectDispatchAuditEvents,
  ...Object.values(scheduledReportAuditEvents),
] as const;

const workflowEvent = z.enum(projectWorkflowAuditEvents);
export const workflowJobIdSchema = z.string().regex(/^[1-9][0-9]{0,18}$/);
export const projectUpdateTaskCommandSchema = z.strictObject({
  jobId: workflowJobIdSchema.optional(),
});
export const projectWorkflowAuditSearchSchema = z.strictObject({
  ...projectAuditFilters,
  actor: canonicalSubjectSchema.optional(),
  event: workflowEvent.optional(),
  workerJobId: workflowJobIdSchema.optional(),
  connectorJobId: z.uuid().optional(),
}).refine(validProjectAuditWindow);
export type ProjectWorkflowAuditSearch = z.infer<typeof projectWorkflowAuditSearchSchema>;

export const projectWorkflowAuditPageSchema = z.strictObject({
  projectId: z.uuid(),
  next: z.uuid().nullable(),
  entries: z.array(z.strictObject({
    id: z.uuid(), actor: canonicalSubjectSchema, event: workflowEvent,
    occurredAt: z.iso.datetime({ precision: 3 }), correlationId: z.uuid(),
    workerJobId: workflowJobIdSchema.optional(),
    actorKind: z.enum(["human", "service", "worker"]).optional(),
    aiAssisted: z.literal(true).optional(),
    engagementChange: projectUpdateEngagementChangeSchema.optional(),
    jiraDecision: z.strictObject({
      choice: jiraCommentDecisionChoiceSchema,
      reason: jiraCommentDecisionReasonSchema.optional(),
    }).optional(),
    connectorJob: z.strictObject({
      id: z.uuid(),
      outcome: z.enum(["PAGE_COMMITTED", "CURSOR_RESET"]),
    }).optional(),
    emailHandoff: z.strictObject({
      outboxId: z.uuid(),
      outcome: z.enum(["ACCEPTED", "REJECTED", "RETRYABLE", "UNKNOWN", "BLOCKED"]),
      retryAt: z.iso.datetime({ precision: 3 }).optional(),
    }).optional(),
  })).max(projectReportAuditPageSize),
});
export type ProjectWorkflowAuditPage = z.infer<typeof projectWorkflowAuditPageSchema>;
