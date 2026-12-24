// TR-API-001 / CI-FND-001: one runtime schema source for every controller operation.
import type {
  OpenAPIObject,
  SchemaObject,
  OperationObject,
} from "@nestjs/swagger";
import { z } from "zod";
import { xlsxContractPath } from "./xlsx-ingestion-routes.js";
import {
  replyProviderSelectionCommandSchema,
  replyProviderSelectionSchema,
  replyProviderSelectionViewSchema,
  outboundShadowCommandSchema,
  outboundShadowViewSchema,
  scheduledRetentionRunsSchema,
  accessOperationSearchRequestSchema,
  accessOperationSearchPageSchema,
  roleSchema,
  canonicalSetupSchema,
  canonicalProgrammeSchema,
  canonicalProgrammeCreateSchema,
  canonicalProjectCreateSchema,
  portfolioImportPreviewRequestSchema,
  portfolioImportPreviewSchema,
  portfolioImportRowRequestSchema,
  portfolioImportRowResultSchema,
  portfolioImportTemplateSchema,
  portfolioSignalsSchema,
  portfolioUpdateRequestResultSchema,
  portfolioUpdateRequestSchema,
  canonicalProjectDetailSchema,
  canonicalRaidReopenRequestSchema,
  canonicalRaidReopenResultSchema,
  factCatalogueSchema,
  humanStatementSchema,
  factHistoryPageSchema,
  humanStatementResultSchema,
  sourceAccessViewSchema,
  sourceAccessChangeSchema,
  activeAuthorityPolicySchema,
  authorityPolicyChangeSchema,
  policyChangeResultSchema,
  assessmentCaptureSchema,
  assessmentDeliverySchema,
  stateBindingCreateSchema,
  stateBindingViewSchema,
  reconciliationContextSchema,
  milestoneConsistencyCaptureSchema,
  reconciliationCheckResultSchema,
  reconciliationPageSchema,
  reconciliationDeliverySchema,
  reconciliationAssignmentRefreshSchema,
  reconciliationAssignmentResultSchema,
  scalarReconciliationCheckBodySchema,
  scalarReconciliationCheckResultSchema,
  scalarReconciliationPageSchema,
  scalarReconciliationDeliverySchema,
  scalarReconciliationAssignmentBodySchema,
  scalarReconciliationAssignmentResultSchema,
  ingestionConfigurationResultSchema,
  ingestionRetentionChangeSchema,
  ingestionRetentionPolicySchema,
  ingestionCsvPreviewResultSchema,
  ingestionReviewedImportResultSchema,
  ingestionProposalSchema,
  ingestionSafeErrorSchema,
  ingestionRowOperationSchema,
  ingestionRowStateSchema,
  xlsxCataloguePageSchema,
  xlsxPreviewPageSchema,
  xlsxPreviewReviewDetailsSchema,
  xlsxReviewedImportRequestSchema,
  healthAssessmentCommandSchema,
  healthAssessmentRetentionChangeSchema,
  healthAssessmentRetentionViewSchema,
  blockerAgeThresholdPolicyChangeSchema,
  blockerAgeThresholdPolicyViewSchema,
  scheduleHealthPolicyChangeSchema,
  scheduleHealthPolicyViewSchema,
  healthAssessmentViewSchema,
  scheduleAdviceSnapshotSchema,
  updateAdviceSnapshotSchema,
  pmActionQueueSchema,
  leadershipBlockerAgeAdviceSchema,
  scrumMasterBlockerAgeAdviceSchema,
  milestoneConflictObservationSchema,
  milestoneRequestObservationSchema,
  milestoneStateDisagreementSchema,
  scalarConflictObservationSchema,
  projectUpdatePolicyChangeSchema,
  projectUpdateEngagementActivationSchema,
  projectUpdateEngagementControlSchema,
  projectUpdateEngagementStatusSchema,
  projectUpdateEngagementViewSchema,
  projectUpdatePolicyViewSchema,
  projectUpdateAssessmentRequestSchema,
  projectUpdateAssessmentViewSchema,
  portfolioUpdateFreshnessPageSchema,
  projectUpdateSchedulePreviewSchema,
  projectUpdateRecipientRequestViewSchema,
  projectUpdateResponseSubmissionSchema,
  projectUpdateResponseReceiptSchema,
  projectUpdateCadenceRequestSubmissionSchema,
  projectUpdateCadenceRequestReceiptSchema,
  atlasReplyConfirmationSchema,
  atlasApprovalDecisionSchema,
  atlasApprovalViewSchema,
  jiraCommentReviewCommandSchema,
  jiraCommentReviewSchema,
  jiraCommentReviewTargetSchema,
  atlasCommentCommandSchema,
  atlasCommentReceiptSchema,
  atlasLeadershipAnswerSchema,
  projectLeadershipQuestionSchema,
  projectLeadershipAnswerSchema,
  projectDelayClarificationCommandSchema,
  projectDelayClarificationSchema,
  projectDelayClarificationReviewSchema,
  projectDelayCauseCommandSchema,
  projectDelayCauseConfirmationSchema,
  projectManagementDraftOutputSchema,
  projectManagementDraftSchema,
  projectManagementSnapshotSelectorSchema,
  projectReportApprovalRequestSchema,
  projectReportAuditPageSchema,
  projectReportAuditSearchSchema,
  projectWorkflowAuditPageSchema,
  projectWorkflowAuditSearchSchema,
  atlasCommentAuditPageSchema,
  atlasCommentAuditSearchSchema,
  projectReportDecisionSchema,
  projectReportVersionSchema,
  atlasDelayCommandSchema,
  atlasDelayAssessmentSchema,
  atlasDelayClarificationCommandSchema,
  atlasDelayClarificationSchema,
  atlasManagementOutputSchema,
  atlasManagementPreviewSchema,
  atlasReportApprovalRequestSchema,
  atlasReportDecisionSchema,
  atlasReportVersionSchema,
  atlasReportDistributionReceiptSchema,
  atlasReportReviewSchema,
  atlasDistributedReportSchema,
  projectUpdateCaptureHistorySchema,
  capturedReplyInterpretationRequestSchema,
  capturedReplyInterpretationSchema,
  projectUpdateCaptureGenerationSchema,
  projectUpdateClarificationRequestSchema,
  projectUpdateClarificationReceiptSchema,
  projectUpdateFactConfirmationSchema,
  projectUpdateFactConfirmationReceiptSchema,
  projectUpdateStatusConfirmationSchema,
  projectUpdateStatusConfirmationReceiptSchema,
  ingestionReassessmentRetrySchema,
  ingestionReassessmentItemSchema,
  ingestionReassessmentPageSchema,
  ingestionReassessmentPageRequestSchema,
} from "@pdaa/domain";
import {
  catalogueQuerySchema,
  historyQuerySchema,
} from "./evidence-controller.js";
import { reconciliationQuerySchema } from "./milestone-controller.js";
import { scalarConflictQuerySchema } from "./scalar-conflict-observation-controller.js";

// The wire pattern preserves the existing 1..200 limit after trimming. A raw
// maxLength would incorrectly reject a valid subject padded with whitespace.
const subjectSchema = z
  .string()
  .regex(/^\s*(?:\S|\S[\s\S]{0,198}\S)\s*$/)
  .describe(
    "Account subject, 1 to 200 characters after trimming surrounding whitespace",
  )
  .transform((value) => value.trim());
export const grantSchema = z.strictObject({
  subject: subjectSchema,
  scopeType: z.enum(["project", "portfolio"]),
  scopeId: z.uuid(),
  role: roleSchema,
});
export const revokeSchema = grantSchema.omit({ role: true });
export const accessOperationWireSchema = z.array(z.strictObject({
  id: z.uuid(),
  event: z.enum(["access.granted", "access.revoked"]),
  actor: z.string().min(1).max(512),
  occurredAt: z.iso.datetime().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
})).max(30);
export const developmentSchema = z.strictObject({
  persona: z.enum(["pm-atlas", "leader-atlas", "operator", "pmo-portfolio", "owner-atlas", "scrum-atlas"]),
});
const project = z.strictObject({
  id: z.uuid(),
  portfolioId: z.uuid(),
  code: z.string(),
  name: z.string(),
  description: z.string(),
  reportedStatus: z.string(),
});
const modes = z.enum(["oidc", "development"]);
export const replyProviderCheckRequest = z.strictObject({
  expectedRevision: replyProviderSelectionSchema.shape.revision.optional(),
});
const dataModes = z.enum(["synthetic", "customer"]);
// OpenAPI describes the same bounded wire shapes as the runtime domain
// schemas. The domain's pre-parse array guards use z.custom so oversized input
// is rejected before item parsing; those guards are intentionally not weakened
// just to make the JSON Schema exporter accept them.
const ingestionTextWire = (max: number) => z.string().min(1).max(max);
const ingestionConfigurationWireSchema = z.strictObject({
  binding: z.strictObject({
    customerId: z.uuid(),
    sourceId: z.uuid(),
    sourceType: ingestionTextWire(96),
    origin: ingestionTextWire(2048),
  }),
  projects: z.array(z.strictObject({
    projectId: z.uuid(),
    readers: z.array(ingestionTextWire(256)).max(100),
  })).min(1).max(100),
  mapping: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("CSV"),
      sheet: ingestionTextWire(256),
      identityColumn: ingestionTextWire(256),
      projectColumn: ingestionTextWire(256),
      fields: z.array(z.strictObject({
        column: ingestionTextWire(256),
        factType: z.string().min(1).max(96).regex(/^[a-z][a-z0-9_.-]*$/),
        type: z.enum(["text", "date", "number", "boolean"]),
        required: z.boolean(),
      })).min(1).max(32),
    }),
    z.strictObject({
      kind: z.literal("CONNECTOR"),
      factTypes: z.array(z.string().min(1).max(96).regex(/^[a-z][a-z0-9_.-]*$/)).max(32),
      adapterConfiguration: z.string().max(30_000).optional(),
    }),
  ]),
});
const ingestionSourceSummaryWireSchema = z.strictObject({
  sourceId: z.uuid(),
  sourceType: ingestionTextWire(96),
  origin: ingestionTextWire(2048),
  configuration: ingestionConfigurationWireSchema,
  configRevision: z.number().int().min(1),
  mappingRevision: z.number().int().min(1),
  healthState: z.enum(["UNKNOWN", "HEALTHY", "DEGRADED", "FAILED"]),
  healthCode: z.enum(["NONE", "INVALID_CREDENTIALS", "EXPIRED_CREDENTIALS", "PERMISSION_DENIED", "RATE_LIMITED", "TEMPORARILY_UNAVAILABLE", "INVALID_RESPONSE", "NOT_FOUND", "UNKNOWN_OUTCOME", "INTEGRITY_CONFLICT", "CURSOR_CONFLICT"]),
  healthCheckedAt: z.iso.datetime().nullable(),
});
const receiptOrdinalWire = z.number().int().min(1).max(1000);
const ingestionReceiptReadResultWireSchema = z.strictObject({
  receipt: z.strictObject({
    id: z.uuid(),
    sourceId: z.uuid(),
    actor: ingestionTextWire(256),
    kind: z.enum(["CONNECTOR_PAGE", "CONNECTOR_EVENT", "CSV_PREVIEW", "CSV_REVIEWED_IMPORT", "SYNC_RESET"]),
    eventId: ingestionTextWire(256).nullable(),
    configRevision: z.number().int().min(1),
    mappingRevision: z.number().int().min(1),
    cursorRevisionBefore: z.number().int().min(0).nullable(),
    cursorRevisionAfter: z.number().int().min(0).nullable(),
    generationBefore: z.number().int().min(1).nullable(),
    generationAfter: z.number().int().min(1).nullable(),
    rowCount: z.number().int().min(0).max(1000),
    createdAt: z.iso.datetime(),
    parentPreviewReceiptId: z.uuid().nullable(),
  }),
  outcomes: z.array(z.strictObject({
    ordinal: receiptOrdinalWire,
    parentOrdinal: receiptOrdinalWire.nullable(),
    state: ingestionRowStateSchema,
    operation: ingestionRowOperationSchema,
    errorCodes: z.array(ingestionSafeErrorSchema).max(16),
    projectId: z.uuid().nullable(),
    identity: z.tuple([ingestionTextWire(268), ingestionTextWire(256)]).nullable(),
    contentAvailable: z.boolean(),
    proposals: z.array(ingestionProposalSchema).max(32).nullable(),
  })).max(1000),
});
const ingestionReviewedImportBodyWireSchema = z.strictObject({
  previewReceiptId: z.uuid(),
  rowOrdinals: z.array(receiptOrdinalWire).min(1).max(1000).refine(
    (ordinals) => ordinals.every((ordinal, index) => index === 0 || ordinals[index - 1]! < ordinal),
  ),
  commandKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
});
export type RouteContract = {
  status: number;
  response?: z.ZodType;
  request?: z.ZodType;
  public?: boolean;
  errors?: number[];
  parameters?: Record<string, z.ZodType>;
  query?: Record<string, z.ZodType>;
  requestContent?: Record<string, { schema: SchemaObject }>;
  leadershipStream?: "project" | "atlas";
};
export const contracts: Record<string, RouteContract> = {
  "post /api/projects/{id}/project-update-capture-generations": {
    status: 201, request: projectUpdateCaptureGenerationSchema,
    response: projectUpdateEngagementViewSchema, parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "get /api/project-update-invitations/{locator}": {
    status: 200, response: projectUpdateRecipientRequestViewSchema,
    parameters: { locator: z.uuid() }, errors: [400, 403, 404, 429, 503],
  },
  "post /api/project-update-invitations/{locator}/responses": {
    status: 201, request: projectUpdateResponseSubmissionSchema,
    response: projectUpdateResponseReceiptSchema, parameters: { locator: z.uuid() },
    errors: [400, 403, 404, 409, 413, 415, 429, 503],
  },
  "post /api/project-update-invitations/{locator}/cadence-requests": {
    status: 201, request: projectUpdateCadenceRequestSubmissionSchema,
    response: projectUpdateCadenceRequestReceiptSchema, parameters: { locator: z.uuid() },
    errors: [400, 403, 404, 409, 413, 415, 429, 503],
  },
  "post /api/project-update-invitations/{locator}/atlas-confirmation": {
    status: 200, request: atlasReplyConfirmationSchema, response: z.strictObject({ approvalId: z.uuid() }),
    parameters: { locator: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 429, 503],
  },
  "get /api/projects/{id}/jira-comment-review": {
    status: 200, response: jiraCommentReviewSchema.nullable(),
    parameters: { id: z.uuid() }, query: jiraCommentReviewTargetSchema.shape, errors: [400, 403, 404, 409, 503],
  },
  "post /api/projects/{id}/jira-comment-review": {
    status: 200, request: jiraCommentReviewCommandSchema, response: jiraCommentReviewSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-approval": {
    status: 200, response: atlasApprovalViewSchema.nullable(), parameters: { id: z.uuid() },
    errors: [403, 404, 503],
  },
  "post /api/projects/{id}/atlas-approval": {
    status: 200, request: atlasApprovalDecisionSchema, response: atlasApprovalViewSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/atlas-comment-receipt": {
    status: 200, request: atlasCommentCommandSchema, response: atlasCommentReceiptSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-leadership-answer": {
    status: 200, response: atlasLeadershipAnswerSchema, leadershipStream: "atlas", parameters: { id: z.uuid() },
    query: { priorSnapshotId: z.uuid().optional() }, errors: [400, 403, 404, 503],
  },
  "post /api/projects/{id}/leadership-answer": {
    status: 200, request: projectLeadershipQuestionSchema, response: projectLeadershipAnswerSchema, leadershipStream: "project",
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 413, 415, 503],
  },
  "get /api/projects/{id}/delay-clarification": {
    status: 200, response: projectDelayClarificationReviewSchema.nullable(),
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 503],
  },
  "post /api/projects/{id}/delay-clarification": {
    status: 200, request: projectDelayClarificationCommandSchema, response: projectDelayClarificationSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/delay-clarification/confirmation": {
    status: 200, request: projectDelayCauseCommandSchema, response: projectDelayCauseConfirmationSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/management-draft": {
    status: 200, response: projectManagementDraftOutputSchema,
    parameters: { id: z.uuid() }, query: { snapshotId: projectManagementSnapshotSelectorSchema.optional() },
    errors: [400, 404, 503],
  },
  "post /api/projects/{id}/management-draft": {
    status: 200, request: projectManagementDraftSchema, response: projectManagementDraftOutputSchema,
    parameters: { id: z.uuid() }, errors: [400, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/management-draft/approval-request": {
    status: 200, request: projectReportApprovalRequestSchema, response: projectManagementDraftOutputSchema,
    parameters: { id: z.uuid() }, errors: [400, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/management-report-approval": {
    status: 200, response: projectManagementDraftOutputSchema.nullable(),
    parameters: { id: z.uuid() }, errors: [404, 503],
  },
  "post /api/projects/{id}/management-report-approval": {
    status: 200, request: projectReportDecisionSchema, response: projectManagementDraftOutputSchema,
    parameters: { id: z.uuid() }, errors: [400, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/management-report-approval/delivery": {
    status: 200, request: projectReportVersionSchema, response: projectManagementDraftOutputSchema,
    parameters: { id: z.uuid() }, errors: [400, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/management-report-audit": {
    status: 200, response: projectReportAuditPageSchema, parameters: { id: z.uuid() },
    query: projectReportAuditSearchSchema.shape, errors: [400, 404, 503],
  },
  "get /api/projects/{id}/workflow-audit": {
    status: 200, response: projectWorkflowAuditPageSchema, parameters: { id: z.uuid() },
    query: projectWorkflowAuditSearchSchema.shape, errors: [400, 404, 503],
  },
  "get /api/projects/{id}/atlas-comment-audit": {
    status: 200, response: atlasCommentAuditPageSchema, parameters: { id: z.uuid() },
    query: atlasCommentAuditSearchSchema.shape, errors: [400, 404, 503],
  },
  "post /api/projects/{id}/atlas-delay-confirmation": {
    status: 200, request: atlasDelayCommandSchema, response: atlasDelayAssessmentSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-delay-clarification": {
    status: 200, response: atlasDelayClarificationSchema.nullable(),
    parameters: { id: z.uuid() }, errors: [403, 404, 503],
  },
  "post /api/projects/{id}/atlas-delay-clarification": {
    status: 200, request: atlasDelayClarificationCommandSchema, response: atlasDelayClarificationSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-management-snapshot": {
    status: 200, response: atlasManagementOutputSchema.nullable(), parameters: { id: z.uuid() },
    query: { snapshotId: z.uuid().optional() }, errors: [400, 403, 404, 503],
  },
  "post /api/projects/{id}/atlas-management-snapshot": {
    status: 200, request: z.strictObject({}), response: atlasManagementOutputSchema, parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/atlas-management-snapshot/approval-request": {
    status: 200, request: atlasReportApprovalRequestSchema, response: atlasManagementPreviewSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-report-approval": {
    status: 200, response: atlasReportReviewSchema.nullable(), parameters: { id: z.uuid() },
    errors: [403, 404, 503],
  },
  "post /api/projects/{id}/atlas-report-approval": {
    status: 200, request: atlasReportDecisionSchema, response: atlasManagementPreviewSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/atlas-report-distribution": {
    status: 200, request: atlasReportVersionSchema, response: atlasReportDistributionReceiptSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/atlas-report-distribution": {
    status: 200, response: atlasDistributedReportSchema.nullable(), parameters: { id: z.uuid() },
    errors: [403, 404, 503],
  },
  "get /api/projects/{id}/project-update-capture-history": {
    status: 200, response: projectUpdateCaptureHistorySchema,
    parameters: { id: z.uuid() }, query: { cursor: z.uuid().optional() },
    errors: [400, 403, 404, 503],
  },
  "post /api/projects/{id}/project-update-reply-interpretations": {
    status: 200, request: capturedReplyInterpretationRequestSchema,
    response: capturedReplyInterpretationSchema, parameters: { id: z.uuid() },
    errors: [400, 404, 409, 503],
  },
  "post /api/projects/{id}/project-update-status-confirmations": {
    status: 200, request: projectUpdateStatusConfirmationSchema, response: projectUpdateStatusConfirmationReceiptSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/project-update-fact-confirmations": {
    status: 200, request: projectUpdateFactConfirmationSchema, response: projectUpdateFactConfirmationReceiptSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "post /api/projects/{id}/project-update-status-clarifications": {
    status: 200, request: projectUpdateClarificationRequestSchema, response: projectUpdateClarificationReceiptSchema,
    parameters: { id: z.uuid() }, errors: [400, 403, 404, 409, 413, 415, 503],
  },
  "get /api/projects/{id}/ingestion-reassessments": {
    status: 200, query: { cursor: z.uuid().optional() },
    response: ingestionReassessmentPageSchema, parameters: { id: z.uuid() },
    errors: [400, 403, 404, 503],
  },
  "post /api/projects/{id}/ingestion-reassessment-pages": {
    status: 200, request: ingestionReassessmentPageRequestSchema,
    response: ingestionReassessmentPageSchema, parameters: { id: z.uuid() },
    errors: [400, 403, 404, 413, 415, 503],
  },
  "post /api/projects/{id}/ingestion-reassessment-retries": {
    status: 200, request: ingestionReassessmentRetrySchema,
    response: ingestionReassessmentItemSchema, parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "get /api/projects/{id}/project-update-policy": {
    status: 200,
    response: projectUpdatePolicyViewSchema.nullable(),
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects/{id}/project-update-policy": {
    status: 200,
    request: projectUpdatePolicyChangeSchema,
    response: projectUpdatePolicyViewSchema,
    parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "post /api/projects/{id}/project-update-assessments": {
    status: 201,
    request: projectUpdateAssessmentRequestSchema,
    response: projectUpdateAssessmentViewSchema,
    parameters: { id: z.uuid() },
    errors: [400, 404, 409, 503],
  },
  "get /api/projects/{id}/project-update-assessments/latest": {
    status: 200,
    response: projectUpdateAssessmentViewSchema.nullable(),
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/pmo/portfolio-update-freshness": {
    status: 200,
    response: portfolioUpdateFreshnessPageSchema,
    query: { after: z.uuid().optional() },
    errors: [400, 404, 503],
  },
  "post /api/projects/{id}/project-update-engagements": {
    status: 200,
    request: projectUpdateEngagementActivationSchema,
    response: projectUpdateEngagementViewSchema.nullable(),
    parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "post /api/projects/{id}/project-update-engagement-control": {
    status: 200,
    request: projectUpdateEngagementControlSchema,
    response: projectUpdateEngagementStatusSchema,
    parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "get /api/projects/{id}/project-update-schedule-preview": {
    status: 200,
    response: projectUpdateSchedulePreviewSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/ingestion/sources": {
    status: 200,
    response: z.array(ingestionSourceSummaryWireSchema),
    errors: [400, 503],
  },
  "get /api/ingestion/retention": {
    status: 200,
    response: ingestionRetentionPolicySchema.nullable(),
    errors: [403, 404, 503],
  },
  "post /api/ingestion/retention": {
    status: 200,
    request: ingestionRetentionChangeSchema,
    response: ingestionRetentionPolicySchema,
    errors: [400, 403, 404, 409, 503],
  },
  "post /api/ingestion/sources/configuration": {
    status: 201,
    requestContent: { "application/json": { schema: wireSchema(ingestionConfigurationWireSchema) } },
    response: ingestionConfigurationResultSchema,
    errors: [400, 404, 409, 503],
  },
  "post /api/ingestion/sources/{sourceId}/csv-previews": {
    status: 201,
    response: ingestionCsvPreviewResultSchema,
    parameters: { sourceId: z.uuid() },
    requestContent: {
      "multipart/form-data": {
        schema: {
          type: "object",
          required: ["file", "commandKey", "configRevision", "mappingRevision"],
          properties: {
            file: { type: "string", format: "binary" },
            commandKey: { type: "string", minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" },
            configRevision: { type: "integer", minimum: 1 },
            mappingRevision: { type: "integer", minimum: 1 },
          },
          additionalProperties: false,
        },
      },
    },
    errors: [400, 404, 409, 413, 415, 503],
  },
  "post /api/ingestion/sources/{sourceId}/reviewed-imports": {
    status: 201,
    requestContent: { "application/json": { schema: wireSchema(ingestionReviewedImportBodyWireSchema) } },
    response: ingestionReviewedImportResultSchema,
    parameters: { sourceId: z.uuid() },
    errors: [400, 404, 409, 503],
  },
  "get /api/ingestion/sources/{sourceId}/receipts/{receiptId}": {
    status: 200,
    response: ingestionReceiptReadResultWireSchema,
    parameters: { sourceId: z.uuid(), receiptId: z.uuid() },
    errors: [400, 404, 409, 503],
  },
  [`get ${xlsxContractPath("sources")}`]: {
    status: 200,
    query: { afterSourceId: z.uuid() },
    response: xlsxCataloguePageSchema,
    errors: [404, 503],
  },
  [`post ${xlsxContractPath("previews")}`]: {
    status: 201,
    response: ingestionCsvPreviewResultSchema,
    parameters: { sourceId: z.uuid() },
    requestContent: {
      "multipart/form-data": {
        schema: {
          type: "object",
          required: ["file", "commandKey", "configRevision", "mappingRevision", "sheet"],
          properties: {
            file: { type: "string", format: "binary" },
            commandKey: { type: "string", minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9_-]+$" },
            configRevision: { type: "integer", minimum: 1, maximum: 2147483647 },
            mappingRevision: { type: "integer", minimum: 1, maximum: 2147483647 },
            sheet: { type: "string", minLength: 1, maxLength: 124, pattern: "^[A-Za-z0-9_-]+$",
              description: "Canonical base64url encoding of the exact UTF-8 worksheet name." },
          },
          additionalProperties: false,
        },
      },
    },
    errors: [404, 409, 429, 503],
  },
  [`get ${xlsxContractPath("preview")}`]: {
    status: 200,
    response: xlsxPreviewPageSchema,
    parameters: { sourceId: z.uuid(), previewReceiptId: z.uuid() },
    query: { afterOrdinal: z.number().int().min(0).max(1000) },
    errors: [404, 503],
  },
  [`get ${xlsxContractPath("details")}`]: {
    status: 200,
    response: xlsxPreviewReviewDetailsSchema,
    parameters: { sourceId: z.uuid(), previewReceiptId: z.uuid() },
    errors: [404, 503],
  },
  [`post ${xlsxContractPath("review")}`]: {
    status: 201,
    request: ingestionReviewedImportBodyWireSchema.extend({
      previewContextSha256: xlsxReviewedImportRequestSchema.shape.previewContextSha256,
    }),
    response: ingestionReviewedImportResultSchema,
    parameters: { sourceId: z.uuid() },
    errors: [404, 409, 503],
  },
  "post /api/projects/{id}/scalar-reconciliation-checks": {
    status: 201,
    request: scalarReconciliationCheckBodySchema,
    response: scalarReconciliationCheckResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 500],
  },
  "get /api/projects/{id}/managed-scalar-reconciliation-requests": {
    status: 200,
    response: scalarReconciliationPageSchema,
    query: reconciliationQuerySchema.shape,
    parameters: { id: z.uuid() },
    errors: [404, 500],
  },
  "get /api/projects/{id}/scalar-reconciliation-requests": {
    status: 200,
    response: scalarReconciliationPageSchema,
    query: reconciliationQuerySchema.shape,
    parameters: { id: z.uuid() },
    errors: [404, 500],
  },
  "get /api/projects/{id}/scalar-reconciliation-requests/{requestId}": {
    status: 200,
    response: scalarReconciliationDeliverySchema,
    parameters: { id: z.uuid(), requestId: z.uuid() },
    errors: [404, 500],
  },
  "post /api/projects/{id}/scalar-reconciliation-requests/{requestId}/assignment":
    {
      status: 201,
      request: scalarReconciliationAssignmentBodySchema,
      response: scalarReconciliationAssignmentResultSchema,
      parameters: { id: z.uuid(), requestId: z.uuid() },
      errors: [404, 409, 500],
    },
  "post /api/projects/{id}/state-bindings": {
    status: 201,
    request: stateBindingCreateSchema,
    response: stateBindingViewSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/milestones/{milestoneId}/reconciliation-context": {
    status: 200,
    response: reconciliationContextSchema,
    parameters: { id: z.uuid(), milestoneId: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects/{id}/milestone-reconciliation-checks": {
    status: 201,
    request: milestoneConsistencyCaptureSchema,
    response: reconciliationCheckResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/reconciliation-requests/manage": {
    status: 200,
    response: reconciliationPageSchema,
    query: reconciliationQuerySchema.shape,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/projects/{id}/reconciliation-requests": {
    status: 200,
    response: reconciliationPageSchema,
    query: reconciliationQuerySchema.shape,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/projects/{id}/reconciliation-requests/{requestId}": {
    status: 200,
    response: reconciliationDeliverySchema,
    parameters: { id: z.uuid(), requestId: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects/{id}/reconciliation-requests/{requestId}/assignment": {
    status: 201,
    request: reconciliationAssignmentRefreshSchema,
    response: reconciliationAssignmentResultSchema,
    parameters: { id: z.uuid(), requestId: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/facts": {
    status: 200,
    response: factCatalogueSchema,
    parameters: { id: z.uuid() },
    query: catalogueQuerySchema.shape,
    errors: [404, 503],
  },
  "get /api/projects/{id}/facts/{factType}/history": {
    status: 200,
    response: factHistoryPageSchema,
    parameters: { id: z.uuid(), factType: humanStatementSchema.shape.factType },
    query: historyQuerySchema.shape,
    errors: [404, 503],
  },
  "post /api/projects/{id}/fact-statements": {
    status: 201,
    request: humanStatementSchema,
    response: humanStatementResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/fact-sources/{sourceId}/access": {
    status: 200,
    response: sourceAccessViewSchema,
    parameters: { id: z.uuid(), sourceId: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects/{id}/fact-sources/{sourceId}/access": {
    status: 200,
    request: sourceAccessChangeSchema,
    response: z.strictObject({
      sourceId: z.uuid(),
      revision: z.number().int().min(1).max(2147483647),
    }),
    parameters: { id: z.uuid(), sourceId: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/facts/{factType}/authority": {
    status: 200,
    response: activeAuthorityPolicySchema,
    parameters: { id: z.uuid(), factType: humanStatementSchema.shape.factType },
    errors: [404, 503],
  },
  "post /api/projects/{id}/authority-policies": {
    status: 201,
    request: authorityPolicyChangeSchema,
    response: policyChangeResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "post /api/projects/{id}/assessments": {
    status: 201,
    request: assessmentCaptureSchema,
    response: assessmentDeliverySchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/assessments/{assessmentId}": {
    status: 200,
    response: assessmentDeliverySchema,
    parameters: { id: z.uuid(), assessmentId: z.uuid() },
    errors: [404, 503],
  },
  "get /api/project-setup": {
    status: 200,
    response: canonicalSetupSchema,
    errors: [503],
  },
  "post /api/portfolios/{id}/programmes": {
    status: 201,
    request: canonicalProgrammeCreateSchema,
    response: canonicalProgrammeSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/portfolios/{id}/project-import-template": {
    status: 200,
    response: portfolioImportTemplateSchema,
    parameters: { id: z.uuid() },
    errors: [404],
  },
  "post /api/portfolios/{id}/project-import-previews": {
    status: 200,
    request: portfolioImportPreviewRequestSchema,
    response: portfolioImportPreviewSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "post /api/portfolios/{id}/project-imports": {
    status: 201,
    request: portfolioImportRowRequestSchema,
    response: portfolioImportRowResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "post /api/portfolios/{id}/update-requests": {
    status: 200,
    request: portfolioUpdateRequestSchema,
    response: portfolioUpdateRequestResultSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/portfolios/{id}/signals": {
    status: 200,
    response: portfolioSignalsSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "post /api/portfolios/{id}/signal-checks": {
    status: 200,
    response: portfolioSignalsSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects": {
    status: 201,
    request: canonicalProjectCreateSchema,
    response: z.strictObject({ id: z.uuid() }),
    errors: [404, 409, 503],
  },
  "post /api/projects/{id}/raid-items/{raidItemId}/reopen": {
    status: 200,
    request: canonicalRaidReopenRequestSchema,
    response: canonicalRaidReopenResultSchema,
    parameters: { id: z.uuid(), raidItemId: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/canonical": {
    status: 200,
    response: canonicalProjectDetailSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/projects/{id}/schedule-health-policy": {
    status: 200,
    response: scheduleHealthPolicyViewSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "post /api/projects/{id}/schedule-health-policy": {
    status: 200,
    request: scheduleHealthPolicyChangeSchema,
    response: scheduleHealthPolicyViewSchema,
    parameters: { id: z.uuid() },
    errors: [400, 403, 404, 409, 503],
  },
  "post /api/projects/{id}/health-assessments": {
    status: 201,
    request: healthAssessmentCommandSchema,
    response: healthAssessmentViewSchema,
    parameters: { id: z.uuid() },
    errors: [404, 409, 503],
  },
  "get /api/projects/{id}/health-assessments/latest": {
    status: 200,
    response: healthAssessmentViewSchema.nullable(),
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/projects/{id}/delivery-suggestions": {
    status: 200,
    response: scheduleAdviceSnapshotSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/projects/{id}/update-suggestions": {
    status: 200,
    response: updateAdviceSnapshotSchema,
    parameters: { id: z.uuid() },
    errors: [404, 503],
  },
  "get /api/pm/action-queue": {
    status: 200,
    response: pmActionQueueSchema,
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/leadership-blocker-age-suggestions": {
    status: 200,
    response: leadershipBlockerAgeAdviceSchema,
    parameters: { id: z.uuid() },
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/scrum-master-blocker-age-suggestions": {
    status: 200,
    response: scrumMasterBlockerAgeAdviceSchema,
    parameters: { id: z.uuid() },
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/milestones/{milestoneId}/leadership-conflict-observation": {
    status: 200,
    response: milestoneConflictObservationSchema.describe("IDs use lowercase UUIDs and instants use UTC milliseconds. Calendar validity, cross-field evidence consistency, aggregate support limits and the 262144-byte response limit are enforced at runtime."),
    parameters: { id: z.uuid().regex(/^[0-9a-f-]+$/), milestoneId: z.uuid().regex(/^[0-9a-f-]+$/) },
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/milestones/{milestoneId}/leadership-manager-request-observation": {
    status: 200,
    response: milestoneRequestObservationSchema.describe("Request status applies only to the current contributor identity at the accompanying observation time. A match is not a claim of current assignment or delivery. Runtime validation enforces human provenance and the 262144-byte response limit."),
    parameters: { id: z.uuid().regex(/^[0-9a-f-]+$/), milestoneId: z.uuid().regex(/^[0-9a-f-]+$/) },
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/milestones/{milestoneId}/leadership-state-disagreement": {
    status: 200,
    response: milestoneStateDisagreementSchema.describe("IDs use lowercase UUIDs and instants use UTC milliseconds. Distinct states, contributor uniqueness, validity and the response size bound are enforced at runtime."),
    parameters: { id: z.uuid().regex(/^[0-9a-f-]+$/), milestoneId: z.uuid().regex(/^[0-9a-f-]+$/) },
    errors: [400, 404, 503],
  },
  "get /api/projects/{id}/fact-observations/{factId}/leadership-conflict": {
    status: 200,
    response: scalarConflictObservationSchema.describe("IDs use lowercase UUIDs and instants use UTC milliseconds. Calendar dates, cross-field evidence consistency, aggregate support limits and the 262144-byte response limit are enforced at runtime."),
    parameters: { id: z.uuid().regex(/^[0-9a-f-]+$/), factId: z.uuid().regex(/^[0-9a-f-]+$/) },
    query: scalarConflictQuerySchema.shape,
    errors: [400, 404, 503],
  },
  "get /api/admin/health-assessment-retention": {
    status: 200,
    response: healthAssessmentRetentionViewSchema.nullable(),
    errors: [403, 503],
  },
  "post /api/admin/health-assessment-retention": {
    status: 200,
    request: healthAssessmentRetentionChangeSchema,
    response: healthAssessmentRetentionViewSchema,
    errors: [400, 403, 409, 503],
  },
  "get /api/admin/blocker-age-threshold-policy": {
    status: 200,
    response: blockerAgeThresholdPolicyViewSchema.nullable(),
    errors: [403, 503],
  },
  "post /api/admin/blocker-age-threshold-policy": {
    status: 200,
    request: blockerAgeThresholdPolicyChangeSchema,
    response: blockerAgeThresholdPolicyViewSchema,
    errors: [403, 409, 503],
  },
  "get /api/health/live": {
    status: 200,
    public: true,
    response: z.strictObject({ status: z.literal("ok") }),
  },
  "get /api/health/ready": {
    status: 200,
    public: true,
    errors: [503],
    response: z.strictObject({ status: z.literal("ok") }),
  },
  "get /api/auth/config": {
    status: 200,
    public: true,
    response: z.strictObject({
      mode: modes,
      dataMode: dataModes,
      scope: z.string().min(1),
      issuer: z.string().optional(),
      clientId: z.string().optional(),
      audience: z.string().optional(),
      resource: z.string().optional(),
    }),
  },
  "post /api/auth/development": {
    status: 200,
    public: true,
    errors: [400, 404, 503],
    request: developmentSchema,
    response: z.strictObject({ token: z.string().min(1) }),
  },
  "post /api/auth/session": {
    status: 204,
    errors: [404, 503],
  },
  "post /api/auth/sign-out": {
    status: 204,
    errors: [503],
  },
  "get /api/me": {
    status: 200,
    response: z.strictObject({
      subject: z.string().min(1),
      roles: z.array(roleSchema),
      customerId: z.uuid(),
    }),
  },
  "get /api/projects": { status: 200, response: z.array(project) },
  "get /api/projects/{id}": {
    status: 200,
    errors: [404],
    parameters: { id: z.uuid() },
    response: project,
  },
  "get /api/platform": {
    status: 200,
    response: z.strictObject({
      database: z.enum(["connected", "unavailable"]),
      worker: z.enum(["running", "unavailable"]),
      heartbeat: z.iso.datetime().nullable(),
      shadowMode: z.boolean(),
      identityMode: modes,
      dataMode: dataModes,
      replyProvider: replyProviderSelectionViewSchema.optional(),
      outboundShadow: outboundShadowViewSchema.optional(),
    }),
  },
  "post /api/platform/outbound-shadow": {
    status: 200,
    request: outboundShadowCommandSchema,
    response: outboundShadowViewSchema,
    errors: [400, 409, 503],
  },
  "get /api/projects/{id}/outbound-shadow": {
    status: 200,
    parameters: { id: z.uuid() },
    response: outboundShadowViewSchema,
    errors: [404, 503],
  },
  "post /api/projects/{id}/outbound-shadow": {
    status: 200,
    parameters: { id: z.uuid() },
    request: outboundShadowCommandSchema,
    response: outboundShadowViewSchema,
    errors: [400, 404, 409, 503],
  },
  "post /api/platform/reply-provider/selection": {
    status: 200,
    request: replyProviderSelectionCommandSchema,
    response: replyProviderSelectionViewSchema,
    errors: [400, 404, 409, 503],
  },
  "post /api/platform/reply-provider/check": {
    status: 200,
    request: replyProviderCheckRequest,
    response: z.strictObject({ state: z.enum(["AVAILABLE", "UNAVAILABLE", "NOT_CONFIGURED"]) }),
    errors: [400, 409],
  },
  "get /api/audit": {
    status: 200,
    errors: [503],
    response: accessOperationWireSchema,
  },
  "get /api/access-operations": {
    status: 200,
    errors: [400, 503],
    response: accessOperationWireSchema,
  },
  "post /api/access-operations/search": {
    status: 200,
    request: accessOperationSearchRequestSchema,
    response: accessOperationSearchPageSchema,
    errors: [400, 429, 503],
  },
  "get /api/platform/retention-runs": {
    status: 200,
    errors: [400, 503],
    response: scheduledRetentionRunsSchema,
  },
  "post /api/access-grants": {
    status: 204,
    request: grantSchema,
    errors: [400, 404],
  },
  "delete /api/access-grants": {
    status: 204,
    request: revokeSchema,
    errors: [400],
  },
};
export function wireSchema(schema: z.ZodType): SchemaObject {
  const generated = z.toJSONSchema(schema, {
    target: "openapi-3.0",
    cycles: "throw",
    io: "input",
  });
  // OpenAPI 3.0 requires a type beside nullable. Preserve nullable unions as
  // their original alternatives plus a null-only branch, without weakening them.
  function normalize(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(normalize);
    if (value === null || typeof value !== "object") return value;
    const object = Object.fromEntries(
      Object.entries(value).map(([key, child]) => [key, normalize(child)]),
    );
    if (object.nullable === true && object.type === undefined) {
      if (!Array.isArray(object.oneOf) && !Array.isArray(object.anyOf))
        throw new Error("Unsupported nullable OpenAPI schema");
      delete object.nullable;
      return {
        anyOf: [object, { type: "string", nullable: true, enum: [null] }],
      };
    }
    return object;
  }
  return normalize(generated) as SchemaObject;
}
export const errorMessages = {
  400: "Invalid request",
  401: "Sign-in required",
  403: "Access denied",
  404: "Resource unavailable",
  409: "Creation conflicts with an existing request or record",
  413: "Request body too large",
  415: "Unsupported media type",
  429: "Too many requests",
  500: "Internal server error",
  503: "Service unavailable",
} as const;
export function isErrorStatus(
  status: unknown,
): status is keyof typeof errorMessages {
  return typeof status === "number" && Object.hasOwn(errorMessages, status);
}
const errorSchema = (status: number) => {
  if (!isErrorStatus(status)) throw new Error("Unregistered API error status");
  return z.strictObject({
    statusCode: z.literal(status),
    message: z.literal(errorMessages[status]),
  });
};
const response = (schema: z.ZodType, description: string, stream = false) => ({
  description,
  content: {
    "application/json": { schema: wireSchema(schema) },
    ...(stream && { "text/event-stream": { schema: {
      type: "string" as const,
      description: "Request Accept: text/event-stream. Validated claim events carry a slot and claim. The final answer event uses the JSON response schema.",
    } } }),
  },
});
const methods = [
  "get",
  "post",
  "put",
  "delete",
  "patch",
  "head",
  "options",
  "trace",
] as const;

export function completeContract(document: OpenAPIObject) {
  const operations = new Map<string, OperationObject>();
  for (const [path, item] of Object.entries(document.paths))
    for (const method of methods)
      if (item[method]) operations.set(method + " " + path, item[method]);
  if (
    operations.size !== Object.keys(contracts).length ||
    [...operations.keys()].some((key) => !contracts[key])
  )
    throw new Error("API routes differ from registered contracts");
  for (const [key, contract] of Object.entries(contracts)) {
    const operation = operations.get(key);
    if (!operation) throw new Error("Missing API contract route");
    operation.security = contract.public ? [] : [{ bearer: [] }];
    operation.responses = {
      [contract.status]: contract.response
        ? response(contract.response, "Success", Boolean(contract.leadershipStream))
        : { description: "Success; no response body" },
    };
    for (const status of new Set([
      400,
      413,
      415,
      500,
      ...(contract.public ? [] : [401, 403]),
      ...(contract.errors ?? []),
    ]))
      operation.responses[status] = response(
        errorSchema(status),
        "Request could not be completed",
      );
    if (contract.requestContent)
      operation.requestBody = {
        required: true,
        content: contract.requestContent,
      };
    else if (contract.request)
      operation.requestBody = {
        required: true,
        content: {
          "application/json": { schema: wireSchema(contract.request) },
        },
      };
    if (contract.parameters)
      operation.parameters = Object.entries(contract.parameters).map(
        ([name, schema]) => ({
          name,
          in: "path",
          required: true,
          schema: wireSchema(schema),
        }),
      );
    if (contract.query)
      operation.parameters = [
        ...(operation.parameters ?? []),
        ...Object.entries(contract.query).map(([name, schema]) => ({
          name,
          in: "query" as const,
          required: false,
          schema: wireSchema(schema),
        })),
      ];
  }
  return document;
}
