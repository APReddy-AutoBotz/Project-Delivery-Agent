import { z } from "zod";
import { canonicalSubjectSchema } from "./canonical-project.js";

const digest = z.string().regex(/^[0-9a-f]{64}$/u);
export const jiraCommentApprovalPolicy = { riskClass: "MATERIAL", approvalClass: "PROJECT_MANAGER" } as const;
export const jiraCommentApprovalPolicySchema = z.strictObject({
  riskClass: z.literal(jiraCommentApprovalPolicy.riskClass),
  approvalClass: z.literal(jiraCommentApprovalPolicy.approvalClass),
});
export const jiraCommentDecisionChoiceSchema = z.enum(["APPROVED", "REJECTED"]);
export const jiraCommentDecisionReasonSchema = z.enum(["SOURCE_EVIDENCE", "ISSUE_RELEVANCE", "COMMENT_TIMING", "NEED_FOR_COMMENT"]);
export const jiraCommentDecisionEvent = "jira_comment.shadow_review.decided";
export const jiraCommentReviewTargetSchema = z.strictObject({
  issueKey: z.string().max(128).regex(/^[A-Z][A-Z0-9_]{0,49}-[0-9]+$/u),
  factType: z.enum(["project.status", "project.forecast"]),
});
export const jiraCommentReviewCommandSchema = jiraCommentReviewTargetSchema.extend({
  comparisonDigest: digest,
  decision: jiraCommentDecisionChoiceSchema,
  editedCommentDigest: digest.optional(),
  reason: jiraCommentDecisionReasonSchema.optional(),
}).refine((value) => value.decision === "APPROVED" || value.editedCommentDigest === undefined, {
  path: ["editedCommentDigest"], message: "Edited wording applies to approval.",
});
export const jiraCommentReviewSchema = jiraCommentReviewTargetSchema.extend({
  approvalPolicy: jiraCommentApprovalPolicySchema,
  origin: z.url({ protocol: /^https$/u }),
  sourceRevision: z.iso.datetime(),
  currentStatus: z.string().min(1).max(8192),
  proposedComment: z.string().min(1).max(600),
  datedComment: z.strictObject({ text: z.string().min(1).max(600), payloadDigest: digest }).optional(),
  requestId: z.uuid(),
  responseId: z.uuid(),
  confirmationId: z.uuid(),
  confirmedBy: canonicalSubjectSchema,
  evidenceId: z.uuid(),
  approver: canonicalSubjectSchema,
  expiresAt: z.iso.datetime(),
  comparisonDigest: digest,
  decision: z.strictObject({ id: z.uuid(), choice: jiraCommentDecisionChoiceSchema, decidedAt: z.iso.datetime(),
    reason: jiraCommentDecisionReasonSchema.optional() }).nullable(),
});
export type JiraCommentReview = z.infer<typeof jiraCommentReviewSchema>;
