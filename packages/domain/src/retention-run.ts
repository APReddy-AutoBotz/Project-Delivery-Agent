import { z } from "zod";
import { workflowJobIdSchema } from "./project-workflow-audit.js";

const recordedRun = z.strictObject({
  id: z.uuid(),
  actor: z.string().min(1).max(512),
  occurredAt: z.iso.datetime({ precision: 3 }),
  workerJobId: workflowJobIdSchema,
});

export const scheduledRetentionRunsSchema = z.array(z.discriminatedUnion("event", [
  recordedRun.extend({
    event: z.literal("health.retention.purged"),
    correlationId: z.string().regex(/^health-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({
      redactedCount: z.int().min(0).max(500),
      purgedAssessmentCount: z.int().min(0).max(500),
      purgedReceiptCount: z.int().min(0).max(1000),
      purgedPolicyAuditCount: z.int().min(0).max(500),
      purgedThresholdAuditCount: z.int().min(0).max(500),
    }),
  }),
  recordedRun.extend({
    event: z.literal("ingestion.content.purged"),
    correlationId: z.string().regex(/^ingestion-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({ redactedCount: z.int().min(1).max(1000) }),
  }),
  recordedRun.extend({
    event: z.literal("project_update.content.retention_batch"),
    correlationId: z.uuid(),
    counts: z.strictObject({ purgedCount: z.int().min(1).max(100) }),
  }),
  recordedRun.extend({
    event: z.literal("project_report.content.purged"),
    correlationId: z.string().regex(/^report-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({ purgedCount: z.int().min(1).max(500) }),
  }),
  recordedRun.extend({
    event: z.literal("fact.evidence_statements.purged"),
    correlationId: z.string().regex(/^evidence-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({ purgedCount: z.int().min(1).max(500) }),
  }),
  recordedRun.extend({
    event: z.literal("ai.activity.retention_purged"),
    correlationId: z.string().regex(/^ai-audit-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({ purgedCount: z.int().min(1).max(500) }),
  }),
  recordedRun.extend({
    event: z.literal("identity.audit.retention_purged"),
    correlationId: z.string().regex(/^identity-audit-retention:[1-9][0-9]{0,18}$/u),
    counts: z.strictObject({ purgedCount: z.int().min(1).max(500) }),
  }),
])).max(30);

export type ScheduledRetentionRuns = z.infer<typeof scheduledRetentionRunsSchema>;
