import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Console } from "node:console";
import { gzipSync } from "node:zlib";
import { generateKeyPair, SignJWT } from "jose";
import { createDisclosureCheck } from "../scripts/acceptance/disclosure.mjs";
import { createApp } from "../apps/api/dist/app.js";
import { AccessOperationSearch } from "../apps/api/dist/access-operation-search.js";
import { AccessOperationCursorCodec } from "../apps/api/dist/access-operation-cursor.js";
import { unavailableIngestionRepository } from "../apps/api/dist/ingestion-controller.js";
import type { XlsxApplicationRepository } from "../apps/api/dist/xlsx-ingestion-controller.js";
import { request as httpRequest } from "node:http";
import {
  scalarContractFixture,
  scalarId,
  scalarScope,
} from "./fixtures/scalar-reconciliation.js";
import { completeContract, grantSchema } from "../apps/api/dist/contract.js";
import {
  loadConfig,
  IdentityService,
  loadLeadershipDraft,
} from "../packages/platform/dist/index.js";
import {
  buildScheduleAdviceSnapshot,
  buildUpdateAdviceSnapshot,
  projectUpdateAssessmentViewSchema,
  projectUpdatePolicyViewSchema,
  projectUpdateSchedulePreviewSchema,
  ingestionConfigurationSchema,
  ingestionReceiptReadResultSchema,
} from "../packages/domain/src/index.js";
import { buildBlockerAgeAdvice, buildPmActionQueue, composeAtlasDetailClaims, composeAtlasReceiptClaims, composeProjectComparisonClaims, leadershipDraftRevision,
  ingestionCsvPreviewFormSchema, type AtlasLeadershipAnswer, type OutboundShadowCommand, type OutboundShadowPolicy } from "../packages/domain/dist/index.js";
import { HealthAssessmentError, ProjectUpdateError } from "../packages/domain/dist/index.js";
import type {
  AccessOperationSearchRepository,
  ScheduleAdviceHealthRepository,
  IngestionRepository,
  LeadershipDraft,
  Project,
  ProjectRepository,
  ProjectUpdateRepository,
  ReplyProviderSelectionCommand,
} from "../packages/domain/src/index.js";
import {
  compileContract,
  assertContractSnapshot,
} from "../scripts/validate-openapi.mjs";
import { canonicalFixture } from "../scripts/acceptance/canonical-projects.mjs";
import {
  evidenceContractFixture,
  exerciseEvidenceContracts,
} from "./fixtures/evidence-contract.js";
import {
  emptyCanonicalDates,
  type CanonicalProjectRepository,
} from "../packages/domain/src/index.js";
import {
  reconciliationContractFixture,
  exerciseReconciliationContracts,
  reconciliationPrefix,
  milestoneId,
  requestId,
  checkInput,
  bindingInput,
  refreshInput,
} from "./fixtures/reconciliation-contract.js";

const customerId = "10000000-0000-4000-8000-000000000001";
const searchAccessOperations = vi.fn<AccessOperationSearchRepository["search"]>();
const configuredSearchKey = "A".repeat(42) + "B=";
const project: Project = {
  id: "30000000-0000-4000-8000-000000000001",
  portfolioId: "20000000-0000-4000-8000-000000000001",
  code: "ATL",
  name: "Synthetic contract fixture",
  description: "Controlled test",
  reportedStatus: "UNKNOWN",
};
const grant = {
  subject: "contract-reader",
  scopeType: "project",
  scopeId: project.id,
  role: "contributor",
};
let ready = true;
const canonical: CanonicalProjectRepository = {
  setup: async () => ({
    truncated: false,
    portfolios: [
      {
        id: project.portfolioId,
        name: "Synthetic portfolio",
        programmes: [],
        programmesTruncated: false,
      },
    ],
  }),
  createProgramme: async () => ({
    id: project.portfolioId,
    code: "PROG",
    name: "Synthetic programme",
  }),
  createProject: async () => ({ id: project.id }),
  detail: async () => ({
    id: project.id,
    code: project.code,
    name: project.name,
    description: project.description,
    reportedStatus: project.reportedStatus,
    portfolio: { id: project.portfolioId, name: "Synthetic portfolio" },
    configured: false,
    creation: null,
    programme: null,
    dates: emptyCanonicalDates(),
    responsibilities: [],
    sprints: [],
    milestones: [],
    workItems: [],
    requiredWorkItems: [],
    raidItems: [],
    sourceMappings: [],
    sourceMappingsWithheld: true,
  }),
  reopenRaidItem: vi.fn(async (_actor, _projectId, raidItemId, request) => ({
    projectId: project.id,
    raidItemId,
    state: request.newState,
    factId: "40000000-0000-4000-8000-000000000104",
    versionId: "50000000-0000-4000-8000-000000000104",
    factRevision: request.expectedFactRevision + 1,
    replayed: false,
  })),
};
const repository: ProjectRepository = {
  recordSignIn: vi.fn(async () => {}),
  recordSignOut: vi.fn(async () => {}),
  listProjects: vi.fn(async () => [project]),
  getProject: vi.fn(async (_actor, id) => (id === project.id ? project : null)),
  setGrant: vi.fn(async (_actor, value) => {
    if (value.scopeId !== project.id) throw new Error("Scope unavailable");
  }),
  revokeGrant: vi.fn(async () => {}),
  listAudit: vi.fn(async () => [
    {
      id: "50000000-0000-4000-8000-000000000001",
      event: "access.granted",
      actor: "operator",
      occurredAt: new Date("2026-09-06T00:00:00.000Z"),
    },
  ]),
  listAccessOperations: vi.fn(async () => [{
    id: "50000000-0000-4000-8000-000000000001",
    event: "access.granted" as const,
    actor: "operator",
    occurredAt: new Date("2026-09-06T00:00:00.000Z"),
  }]),
  listScheduledRetentionRuns: vi.fn(async () => []),
  ready: async () => ready,
  heartbeat: async () => new Date(),
};
const config = loadConfig({
  NODE_ENV: "test",
  DATA_MODE: "synthetic",
  AUTH_MODE: "development",
  CUSTOMER_ID: customerId,
  APP_ORIGIN: "http://localhost:5173",
  PDAA_DATABASE_URL:
    "postgresql://pdaa:" +
    randomBytes(32).toString("hex") +
    "@127.0.0.1:55432/pdaa",
  SESSION_SECRET: randomBytes(48).toString("base64url"),
  ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  SHADOW_MODE: "true",
});
let app: Awaited<ReturnType<typeof createApp>>["app"];
let spec: Awaited<ReturnType<typeof createApp>>["spec"];
let base: string, operator: string, manager: string, leader: string, pmoPortfolio: string, scrumMaster: string;
let check: ReturnType<typeof compileContract>;
const covered = new Set<string>();
const evidence = evidenceContractFixture();
const reconciliation = reconciliationContractFixture();
const scalar = scalarContractFixture();
const scalarRepository = {
  check: vi.fn(async () => scalar.checked),
  list: vi.fn(async () => ({
    requests: [scalar.request],
    next: null,
    live: true as const,
  })),
  get: vi.fn(async () => ({
    request: scalar.request,
    assessment: scalar.assessment,
  })),
  refreshAssignment: vi.fn(async () => ({
    requestId: scalar.request.id,
    assignment: scalar.request.assignment,
    replayed: false,
  })),
};
const ingestionSourceId = "30000000-0000-4000-8000-000000000101";
const ingestionPreviewId = "30000000-0000-4000-8000-000000000102";
const ingestionReviewId = "30000000-0000-4000-8000-000000000103";
const xlsxSourcePath = `/api/ingestion/xlsx/sources/${ingestionSourceId}`;
const xlsxUploadPath = xlsxSourcePath + "/previews";
const xlsxPreviewPath = xlsxUploadPath + "/" + ingestionPreviewId;
const xlsxSheet = "État des projets";
const xlsxPreviewResult = { receiptId: ingestionPreviewId, replayed: false, rowCount: 1 };
const xlsxRepository = {
  listXlsxSources: vi.fn<XlsxApplicationRepository["listXlsxSources"]>(async () => ({
    sources: [{ sourceId: ingestionSourceId, configRevision: 1, mappingRevision: 1, sheet: xlsxSheet }],
    nextSourceId: null,
  })),
  persistXlsxPreview: vi.fn<XlsxApplicationRepository["persistXlsxPreview"]>(async () => xlsxPreviewResult),
  readXlsxPreviewReceipt: vi.fn<XlsxApplicationRepository["readXlsxPreviewReceipt"]>(async () => ({
    sourceId: ingestionSourceId, previewReceiptId: ingestionPreviewId,
    createdAt: "2026-11-20T00:00:00.000Z", configRevision: 1, mappingRevision: 1,
    rowCount: 1, previewContextSha256: "a".repeat(64), selectionState: "OPEN",
    outcomes: [{ ordinal: 1, state: "ACCEPTED", operation: "CREATE", errorCodes: [],
      projectId: project.id, contentAvailable: true, selectable: true,
      proposals: [{ factType: "project.status", value: { type: "text", value: "Active" } }] }],
    nextOrdinal: null,
  })),
  readXlsxPreviewReviewDetails: vi.fn<XlsxApplicationRepository["readXlsxPreviewReviewDetails"]>(async () => ({
    sourceId: ingestionSourceId, previewReceiptId: ingestionPreviewId, configRevision: 1, mappingRevision: 1,
    mapping: { sheet: xlsxSheet, identityColumn: "Key", projectColumn: "Project",
      fields: [{ column: "Status", factType: "project.status", type: "text", required: true }] },
    reviewedImport: null,
  })),
  commitXlsxReviewedImport: vi.fn<XlsxApplicationRepository["commitXlsxReviewedImport"]>(async () => ({
    receiptId: ingestionReviewId, parentPreviewReceiptId: ingestionPreviewId, rowCount: 1, replayed: false,
  })),
} satisfies XlsxApplicationRepository;

function xlsxForm(file = new Blob(["synthetic workbook"], {
  type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
})) {
  const form = new FormData();
  form.set("file", file, "synthetic.xlsx");
  form.set("commandKey", "contract-xlsx-command");
  form.set("configRevision", "1");
  form.set("mappingRevision", "1");
  form.set("sheet", Buffer.from(xlsxSheet).toString("base64url"));
  return form;
}
const ingestionConfiguration = {
  binding: {
    customerId,
    sourceId: ingestionSourceId,
    sourceType: "csv-upload",
    origin: "https://csv-upload.invalid",
  },
  projects: [{ projectId: project.id, readers: ["pmo-portfolio"] }],
  mapping: {
    kind: "CSV" as const,
    sheet: "Projects",
    identityColumn: "Issue ID",
    projectColumn: "Project ID",
    fields: [{ column: "Forecast", factType: "project.forecast", type: "date" as const, required: true }],
  },
};
let ingestionConfigured = false;
const ingestionSource = {
  sourceId: ingestionSourceId,
  sourceType: "csv-upload",
  origin: "https://csv-upload.invalid",
  configuration: ingestionConfiguration,
  configRevision: 1,
  mappingRevision: 1,
  healthState: "UNKNOWN" as const,
  healthCode: "NONE" as const,
  healthCheckedAt: null,
};
function ingestionReadReceipt(kind: "CSV_PREVIEW" | "CSV_REVIEWED_IMPORT", id: string) {
  return {
    receipt: {
      id,
      sourceId: ingestionSourceId,
      actor: "pmo-portfolio",
      kind,
      eventId: null,
      configRevision: 1,
      mappingRevision: 1,
      cursorRevisionBefore: null,
      cursorRevisionAfter: null,
      generationBefore: null,
      generationAfter: null,
      rowCount: 1,
      createdAt: "2026-09-25T00:00:00.000Z",
      parentPreviewReceiptId: kind === "CSV_REVIEWED_IMPORT" ? ingestionPreviewId : null,
    },
    outcomes: [{
      ordinal: 1,
      parentOrdinal: kind === "CSV_REVIEWED_IMPORT" ? 1 : null,
      state: "ACCEPTED" as const,
      operation: "CREATE" as const,
      errorCodes: [],
      projectId: project.id,
      identity: ["spreadsheet:Projects", "a".repeat(64)] as [string, string],
      contentAvailable: true,
      proposals: [{ factType: "project.forecast", value: { type: "date", value: "2027-03-01" } }],
    }],
  };
}
const ingestionRepository: IngestionRepository = {
  ...unavailableIngestionRepository,
  readRetention: vi.fn(async () => null),
  setRetention: vi.fn(async () => 1),
  listSources: vi.fn(async () => ingestionConfigured ? [ingestionSource] : []),
  configure: vi.fn(async () => {
    ingestionConfigured = true;
    return { sourceId: ingestionSourceId, configRevision: 1, mappingRevision: 1 };
  }),
  persistCsvPreview: vi.fn(async () => ({ receiptId: ingestionPreviewId, replayed: false, rowCount: 1 })),
  commitCsvReviewedImport: vi.fn(async () => ({
    receiptId: ingestionReviewId,
    parentPreviewReceiptId: ingestionPreviewId,
    replayed: false,
    rowCount: 1,
  })),
  readReceipt: vi.fn(async (_actor, input) => input.receiptId === ingestionPreviewId
    ? ingestionReadReceipt("CSV_PREVIEW", ingestionPreviewId)
    : ingestionReadReceipt("CSV_REVIEWED_IMPORT", ingestionReviewId)),
};
const healthAssessmentView = {
  assessmentId: "60000000-0000-4000-8000-000000000001",
  projectId: project.id,
  assessedAt: "2026-09-27T00:00:00.000Z",
  coverage: "SCHEDULE_ONLY" as const,
  ruleRevision: "schedule-health@1" as const,
  envelopeHash: "a".repeat(64),
  contentAvailable: true,
  input: {},
  result: {},
  replayed: false,
};
const healthAssessmentRetentionView = {
  contentRetentionHours: 24,
  auditRetentionHours: 168,
  idempotencyRetentionHours: 720,
  revision: 1,
  changedBy: "pmo-portfolio",
  changedAt: "2026-09-27T00:00:00.000Z",
};
const healthAssessmentRepository: ScheduleAdviceHealthRepository = {
  scheduleSuggestions: vi.fn(async () => buildScheduleAdviceSnapshot({
    asOf: "2026-10-21T11:00:00.000Z",
    recipient: { subject: "synthetic-pm", audience: "project_manager" },
    snapshot: {
      projectId: project.id,
      projectRevision: null,
      reportedStatus: "UNKNOWN",
      assessedAt: "2026-10-21T11:00:00.000Z",
      milestones: [],
      workItems: [],
    },
  })),
  create: vi.fn(async () => healthAssessmentView),
  latest: vi.fn(async () => null),
  scheduleHealthPolicy: vi.fn(async () => ({
    revision: 0,
    timeZone: "UTC",
    defaultMinimumOverdueDays: 1,
    targetOverrides: [],
    changedBy: null,
    changedAt: null,
  })),
  setScheduleHealthPolicy: vi.fn(async (_actor, _projectId, policy) => ({
    revision: policy.expectedRevision + 1,
    timeZone: policy.timeZone,
    defaultMinimumOverdueDays: policy.defaultMinimumOverdueDays,
    targetOverrides: policy.targetOverrides,
    changedBy: "pmo-portfolio",
    changedAt: "2026-09-27T00:00:00.000Z",
  })),
  retention: vi.fn(async () => healthAssessmentRetentionView),
  setRetention: vi.fn(async (_actor, policy, _correlation, expectedRevision) => {
    if (expectedRevision !== undefined && expectedRevision !== healthAssessmentRetentionView.revision)
      throw new HealthAssessmentError("CONFLICT");
    return { ...healthAssessmentRetentionView, ...policy, revision: expectedRevision === undefined ? 1 : 2 };
  }),
  blockerAgeThresholdPolicy: vi.fn(async () => ({
    minimumBlockerAgeDays: 30,
    auditRetentionHours: 720,
    revision: 1,
    changedBy: "pmo-portfolio",
    changedAt: "2026-09-27T00:00:00.000Z",
  })),
  setBlockerAgeThresholdPolicy: vi.fn(async (_actor, policy) => ({
    minimumBlockerAgeDays: policy.minimumBlockerAgeDays,
    auditRetentionHours: policy.auditRetentionHours,
    revision: policy.expectedRevision + 1,
    changedBy: "pmo-portfolio",
    changedAt: "2026-09-27T00:00:00.000Z",
  })),
};
const projectUpdatePolicyFixture = projectUpdatePolicyViewSchema.parse({
  projectId: project.id,
  key: "project-update",
  revision: 1,
  freshnessWindowSeconds: 3600,
  timeZone: "UTC",
  requiredFacts: [{ factType: "project.forecast", label: "Current forecast" }],
  responsibleSubject: "contract-owner",
  reminderBusinessDayOffsets: [],
  escalationAfterBusinessDays: 0,
  escalationRecipientSubject: null,
  quietHoursStartLocal: null,
  quietHoursEndLocal: null,
  scheduledScanEnabled: false,
  changedBy: "pmo-portfolio",
  changedAt: "2026-09-27T00:00:00.000Z",
});
const projectUpdateAssessmentFixture = projectUpdateAssessmentViewSchema.parse({
  project: {
    id: project.id,
    code: project.code,
    name: project.name,
    reportedStatus: project.reportedStatus,
  },
  assessedAt: "2026-09-27T00:00:00.000Z",
  policy: projectUpdatePolicyFixture,
  completeness: {
    projectId: project.id,
    assessedAt: "2026-09-27T00:00:00.000Z",
    ruleKey: "project-update",
    ruleRevision: "1",
    state: "COMPLETE",
    complete: true,
    requiredCount: 1,
    confirmedCount: 1,
    confirmedFactTypes: ["project.forecast"],
    missing: [],
    unconfirmed: [],
    factAssessments: [{
      factType: "project.forecast",
      label: "Current forecast",
      state: "CONFIRMED",
      canonicalVersionCount: 1,
      sourceAuthorityStatus: "RESOLVED",
      conflict: "NONE",
      reasonCodes: [],
    }],
  },
  freshness: {
    state: "CURRENT",
    sourceDateField: "project.createdAt",
    sourceDate: "2026-09-27T00:00:00.000Z",
    ageMilliseconds: 0,
    freshnessWindowSeconds: 3600,
    exceededByMilliseconds: 0,
    policyKey: "project-update",
    ruleRevision: "1",
    assessedAt: "2026-09-27T00:00:00.000Z",
    timeZone: "UTC",
    timeZoneSource: "PROJECT",
  },
  obligation: null,
  preview: null,
  knownPosition: [],
});
const projectUpdateScheduleFixture = projectUpdateSchedulePreviewSchema.parse({
  assessmentId: "40000000-0000-4000-8000-000000000001",
  assessmentPolicyRevision: 1,
  policyRevision: 1,
  asOf: "2026-09-27T00:00:00.000Z",
  timeZone: "UTC",
  sourceDate: "2026-09-27T00:00:00.000Z",
  sourceDateField: "project.createdAt",
  sourceTimeBasis: "PROJECT_CREATED_AT",
  logicalDueAt: "2026-09-27T01:00:00.000Z",
  requestEligibleAt: "2026-09-27T01:00:00.000Z",
  events: [{
    kind: "REQUEST",
    offsetBusinessDays: 0,
    recipientSubject: "contract-owner",
    scheduledAt: "2026-09-27T01:00:00.000Z",
    localAt: "2026-09-27T01:00:00.000",
    utcOffset: "+00:00",
  }],
});
const atlasApprovalFixture = {
  approvalId: project.id, responseId: project.id, replyReceivedAt: "2026-10-01T12:01:00.000Z",
  confirmedBy: "owner-atlas", approver: "pm-atlas", accessStatus: "ACCESS_PENDING" as const,
  approvalPolicy: { riskClass: "MATERIAL", approvalClass: "PROJECT_MANAGER" } as const,
  target: "ATLAS-248" as const, currentComment: null, proposedComment: "API access is pending.",
  sourceRevision: 0, expiresAt: "2026-10-02T12:00:00.000Z", decision: "PENDING" as const, receipt: null,
};
const atlasLeadershipFixture = {
  projectId: project.id, asOf: "2026-10-01T12:03:00.000Z",
  schedule: { revision: 1, baseline: "2026-10-15", forecast: "2026-10-29", movementDays: 14 },
  scheduleCitation: { sourceId: project.id, receiptId: project.id,
    reviewedAt: "2026-10-01T12:00:00.000Z", availableUntil: "2026-10-02T12:00:00.000Z" },
  ownerReply: { responseId: project.id, receivedAt: "2026-10-01T12:01:00.000Z",
    availableUntil: "2026-10-02T12:00:00.000Z", accessStatus: "ACCESS_PENDING" as const },
  receipt: { id: project.id, approvalId: project.id, target: "ATLAS-248" as const,
    fixtureRevision: 1, recordedAt: "2026-10-01T12:02:00.000Z", result: "SIMULATED" as const },
  delayAssessment: null,
};
const atlasDelayCommand = { approvalId: project.id, receiptId: project.id, scheduleRevision: 1,
  cause: "API_ACCESS_DELAY" as const, confidence: "MEDIUM" as const };
const atlasPmEscalationFixture = { requestId: project.id, capturedAt: "2026-10-01T12:00:00.000Z",
  availableUntil: "2026-10-02T12:00:00.000Z" };
const atlasManagementFixture = { ...atlasLeadershipFixture, id: project.id, reportingPeriod: "2026-10",
  approvalState: "DRAFT" as const, approval: null, classification: "SYNTHETIC_INTERNAL" as const };
const atlasReportPendingFixture = { ...atlasManagementFixture, approvalState: "PENDING" as const,
  approval: { requestId: project.id, approver: "pm-atlas", decidedAt: null } };
const atlasReportApprovedFixture = { ...atlasReportPendingFixture, approvalState: "APPROVED" as const,
  approval: { ...atlasReportPendingFixture.approval, decidedAt: "2026-10-01T12:04:00.000Z" } };
const atlasDistributionFixture = { id: project.id, snapshotId: project.id, requestId: project.id,
  recipient: "leader-atlas" as const, distributedAt: "2026-10-01T12:05:00.000Z" };
const projectManagementDraftFixture = { projectId: project.id, asOf: "2026-10-21T11:00:00.000Z",
  project: { code: "DRAFT-CHECK", name: "Synthetic report project" },
  approvalState: "DRAFT" as const, reportingPeriod: "2026-10", updateFreshness: null,
  schedule: { revision: 1, baseline: "2026-10-15", forecast: "2026-10-29", movementDays: 14 },
};
const projectManagementSnapshotFixture = { snapshotId: project.id, draft: projectManagementDraftFixture };
const projectReportPendingFixture = { ...projectManagementSnapshotFixture,
  approval: { requestId: project.id, requestedAt: "2026-10-21T11:01:00.000Z", state: "PENDING" as const, decidedAt: null } };
const projectReportApprovedFixture = { ...projectReportPendingFixture,
  approval: { ...projectReportPendingFixture.approval, state: "APPROVED" as const, decidedAt: "2026-10-21T11:02:00.000Z" } };
const projectReportDeliveredFixture = { ...projectReportApprovedFixture,
  delivery: { id: project.id, snapshotId: project.id, requestId: project.id, deliveredAt: "2026-10-21T11:03:00.000Z" } };
const projectAnswerFixture = { projectId: project.id, asOf: "2026-10-21T11:00:00.000Z", updateFreshness: null,
  schedule: { revision: 1, baseline: "2026-10-15", forecast: "2026-10-29", movementDays: 14 } };
const projectDelayFixture = { id: project.id, requestedAt: projectAnswerFixture.asOf, schedule: projectAnswerFixture.schedule };
const jiraReviewFixture = {
  issueKey: "SAFE-77", factType: "project.status" as const, origin: "https://tenant.atlassian.net",
  approvalPolicy: { riskClass: "MATERIAL", approvalClass: "PROJECT_MANAGER" } as const,
  sourceRevision: "2026-10-19T01:00:00.000Z", currentStatus: "In Progress",
  proposedComment: "Confirmed project status: Integration testing is blocked.",
  requestId: project.id, responseId: project.id, confirmationId: project.id, evidenceId: project.id,
  confirmedBy: "pmo-portfolio", approver: "pm-atlas", expiresAt: "2026-10-22T11:00:00.000Z",
  comparisonDigest: "a".repeat(64), decision: null,
};
const projectUpdateRepository: ProjectUpdateRepository = {
  jiraCommentReview: vi.fn(async () => ({ ...jiraReviewFixture, datedComment: {
    text: `${jiraReviewFixture.proposedComment}\nOwner reply received: 2026-10-19 (UTC).`, payloadDigest: "b".repeat(64),
  } })),
  decideJiraCommentReview: vi.fn(async () => ({ ...jiraReviewFixture,
    decision: { id: project.id, choice: "APPROVED", decidedAt: projectAnswerFixture.asOf } })),
  projectLeadershipAnswer: vi.fn(async (_actor, _projectId, body) => {
    const priorSnapshotId = (body as { priorSnapshotId?: string }).priorSnapshotId;
    if (priorSnapshotId) {
      const comparison = { ...projectAnswerFixture, state: "COMPARISON" as const, currentScheduleReceiptId: project.id,
        priorSnapshot: { id: priorSnapshotId, asOf: "2026-10-20T11:00:00.000Z", schedule: null, updateFreshness: null } };
      return { ...comparison, comparisonClaims: composeProjectComparisonClaims(comparison) };
    }
    return { ...projectAnswerFixture, state: "ANSWERED" as const, cause: "UNKNOWN" as const, scheduleClaim: null, updateClaim: null };
  }),
  projectDelayClarification: vi.fn(async () => ({ ...projectDelayFixture, causeEvidence: null, confirmation: null })),
  requestProjectDelayClarification: vi.fn(async () => projectDelayFixture),
  confirmProjectDelayCause: vi.fn(async () => ({ id: project.id, clarificationId: project.id, versionId: project.id,
    confirmedAt: projectAnswerFixture.asOf })),
  projectManagementDraft: vi.fn(async () => projectManagementDraftFixture),
  projectManagementSnapshot: vi.fn(async (_actor, _projectId, selector) =>
    selector === "delivered" ? projectReportDeliveredFixture : projectManagementSnapshotFixture),
  saveProjectManagementSnapshot: vi.fn(async () => projectManagementSnapshotFixture),
  requestProjectReportApproval: vi.fn(async () => projectReportPendingFixture),
  projectReportForManager: vi.fn(async () => projectReportPendingFixture),
  decideProjectReportApproval: vi.fn(async () => projectReportApprovedFixture),
  deliverProjectReport: vi.fn(async () => projectReportDeliveredFixture),
  projectReportAudit: vi.fn(async () => ({ projectId: project.id, next: null, entries: [{
    id: project.id, snapshotId: project.id, actor: "pm-atlas", actorKind: "human" as const, event: "project_report.delivered" as const,
    occurredAt: projectReportDeliveredFixture.delivery.deliveredAt, correlationId: project.id, decision: null,
  }] })),
  projectWorkflowAudit: vi.fn(async () => ({ projectId: project.id, next: null, entries: [{
    id: project.id, actor: "update-service", event: "project_update.stage.claimed" as const,
    occurredAt: "2026-10-21T11:00:00.000Z", correlationId: project.id, actorKind: "worker" as const, workerJobId: "25",
  }] })),
  atlasCommentAudit: vi.fn(async () => ({ projectId: project.id, next: null, entries: [{
    id: project.id, approvalId: project.id, decisionId: project.id, correlationId: project.id,
    attemptId: project.id, errorClass: null,
    actor: "pm-atlas", actorKind: "human" as const, event: "atlas_demo.comment.recorded" as const,
    occurredAt: "2026-10-21T11:00:00.000Z",
    outcome: "SIMULATED" as const, sourceRevision: null, fixtureRevision: 3,
  }] })),
  atlasDelayClarification: vi.fn(async () => null),
  requestAtlasDelayClarification: vi.fn(async () => ({
    id: project.id, requestedAt: "2026-10-21T11:00:00.000Z",
    schedule: { revision: 1, baseline: "2026-10-15", forecast: "2026-10-29", movementDays: 14 },
  })),
  updateSuggestions: vi.fn(async () => ({ availability: "UNCONFIGURED" as const,
    asOf: "2026-10-21T11:00:00.000Z", projectId: project.id, audience: "project_manager" as const,
    approvalItems: "UNAVAILABLE" as const })),
  portfolioFreshness: vi.fn(async () => ({ asOf: "2026-10-21T11:00:00.000Z", projects: [{
    id: project.id, code: project.code, name: project.name, assessment: {
      state: "STALE" as const, lastVerifiedUpdateAt: null, updateDueAt: "2026-10-20T11:00:00.000Z",
      openObligation: { id: project.id, dueAt: "2026-10-20T11:00:00.000Z" },
      missing: [{ factType: "project.status", label: "Current status" }], stale: [], conflicts: [],
    },
  }], next: null })),
  policy: vi.fn(async () => projectUpdatePolicyFixture),
  setPolicy: vi.fn(async (_actor, _projectId, change) => ({
    ...projectUpdatePolicyFixture,
    revision: change.expectedRevision + 1,
    freshnessWindowSeconds: change.freshnessWindowSeconds,
    timeZone: change.timeZone,
    requiredFacts: change.requiredFacts,
    responsibleSubject: change.responsibleSubject,
    scheduledScanEnabled: change.scheduledScanEnabled,
  })),
  assess: vi.fn(async () => projectUpdateAssessmentFixture),
  latest: vi.fn(async () => projectUpdateAssessmentFixture),
  schedulePreview: vi.fn(async () => projectUpdateScheduleFixture),
  scanScheduledProjects: vi.fn(async () => 0),
  reassessments: vi.fn(async () => ({ items: [], nextCursor: null })),
  retryReassessment: vi.fn(async () => ({ id: project.id, sourceId: project.id, receiptId: project.id, projectId: project.id,
    configRevision: 1, mappingRevision: 1, state: "READY" as const, reason: "RETRY_REQUESTED" as const,
    attemptCount: 0, totalAttempts: 5, recoveryRevision: 1, createdAt: "2026-10-01T00:00:00.000Z",
    availableAt: "2026-10-02T00:00:00.000Z", completedAt: null, assessmentId: null, obligationId: null, previewId: null })),
  activateEngagement: vi.fn(async () => ({ projectId: project.id,
    engagementId: "40000000-0000-4000-8000-000000000110",
    obligationId: "40000000-0000-4000-8000-000000000111", policyRevision: 1,
    mode: "SHADOW" as const, stageCount: 1, remainingFactTypes: ["project.forecast"], configurationActions: [],
  })),
  processShadowEngagements: vi.fn(async () => 0),
  controlEngagement: vi.fn(async (_actor, _projectId, command) => ({
    engagementId: command.engagementId,
    state: ({ PAUSE: "PAUSED", RESUME: "ACTIVE", CLOSE: "CLOSED", REASSIGN: "ACTIVE" } as const)[command.action],
    auditEventId: project.id, ...(command.action === "REASSIGN" && { ownerSubject: command.delegateSubject }),
  })),
  processEngagements: vi.fn(async () => 0),
  purgeCaptureContent: vi.fn(async () => 0),
  invitation: vi.fn(async () => ({ requestId: project.id, project: { id: project.id, code: "ATLAS", name: "Atlas" },
    stageKind: "REQUEST" as const, dueAt: "2026-10-01T12:00:00.000Z", capturedAt: "2026-10-01T12:00:00.000Z",
    expiresAt: "2026-10-02T12:00:00.000Z", body: "Synthetic update requested.",
    requiredFacts: [{ factType: "project.forecast", label: "Forecast" }], rawResponseReaders: ["pm-atlas"], responses: [] })),
  submitResponse: vi.fn(async () => ({ responseId: project.id, requestId: project.id,
    receivedAt: "2026-10-01T12:01:00.000Z", state: "UNCONFIRMED" as const,
    message: "Response recorded; required facts remain unconfirmed." as const })),
  submitCadenceRequest: vi.fn(async () => ({ receiptId: project.id, requestId: project.id,
    receivedAt: "2026-10-01T12:01:00.000Z", change: { kind: "REASSIGNMENT" as const } })),
  confirmAtlasReply: vi.fn(async () => ({ approvalId: project.id })),
  atlasApproval: vi.fn(async () => atlasApprovalFixture),
  decideAtlasApproval: vi.fn(async () => ({ ...atlasApprovalFixture, decision: "APPROVED" as const })),
  recordAtlasComment: vi.fn(async () => ({ id: project.id, approvalId: project.id, target: "ATLAS-248" as const,
    fixtureRevision: 1, recordedAt: "2026-10-01T12:02:00.000Z", result: "SIMULATED" as const })),
  confirmAtlasDelay: vi.fn(async () => ({ ...atlasDelayCommand, id: project.id, confirmedBy: "pm-atlas",
    confirmedAt: "2026-10-01T12:02:30.000Z" })),
  atlasLeadershipAnswer: vi.fn(async () => {
    const facts = {
      ...atlasLeadershipFixture,
      canonicalCreationReceiptId: project.id,
      integrationStart: { milestoneId: project.id, planned: "2026-10-05", actual: "2026-10-08" },
      jiraBlocker: { mappingId: project.id, issueKey: "ATLAS-248", claim: {
        claimText: "The synthetic Jira blocker ATLAS-248 is open.", projectId: project.id, factId: project.id,
        versionId: project.id, evidenceIds: [project.id], policyRevisionId: project.id, assessedAt: atlasLeadershipFixture.asOf,
        validUntil: "2026-10-02T12:00:00.000Z",
        provenance: "SYSTEM_VERIFIED", freshness: "CURRENT", conflict: "NONE", classification: "SYSTEM_VERIFIED",
      } },
      forecastInference: { classification: "AGENT_INFERENCE", scheduleRevision: 1,
        milestoneId: project.id, blockerMappingId: project.id },
      pmEscalation: atlasPmEscalationFixture,
    } satisfies AtlasLeadershipAnswer;
    return { ...facts, receiptClaims: composeAtlasReceiptClaims(facts), detailClaims: composeAtlasDetailClaims(facts) };
  }),
  startLeadershipDraft: vi.fn<ProjectUpdateRepository["startLeadershipDraft"]>(async () => project.id),
  finishLeadershipDraft: vi.fn<ProjectUpdateRepository["finishLeadershipDraft"]>(async () => undefined),
  atlasManagementSnapshot: vi.fn(async () => atlasManagementFixture),
  createAtlasManagementSnapshot: vi.fn(async () => atlasManagementFixture),
  requestAtlasReportApproval: vi.fn(async () => atlasReportPendingFixture),
  atlasReportApproval: vi.fn(async () => ({ snapshot: atlasReportApprovedFixture, distribution: atlasDistributionFixture })),
  decideAtlasReportApproval: vi.fn(async () => atlasReportApprovedFixture),
  distributeAtlasReport: vi.fn(async () => atlasDistributionFixture),
  atlasDistributedReport: vi.fn(async () => ({ snapshot: atlasReportApprovedFixture, distribution: atlasDistributionFixture })),
  captureHistory: vi.fn(async () => ({ projectId: project.id, engagement: null, entries: [], nextCursor: null })),
  interpretCapturedReply: vi.fn(async () => ({ requestId: project.id, responseId: project.id,
    classification: "AGENT_INFERENCE" as const, suggestions: [{ factType: "project.forecast" as const, value: "2026-10-29" }] })),
  requestCapturedStatusClarification: vi.fn(async () => ({
    responseId: project.id, clarificationId: project.id, requestedAt: "2026-10-01T12:02:00.000Z",
  })),
  confirmCapturedStatus: vi.fn(async () => ({
    responseId: project.id, receiptId: project.id, confirmedBy: "pmo-atlas",
    confirmedAt: "2026-10-01T12:03:00.000Z", factSatisfied: true,
  })),
  confirmCapturedFacts: vi.fn(async () => [{
    factType: "project.forecast" as const, responseId: project.id, receiptId: project.id, confirmedBy: "pmo-atlas",
    confirmedAt: "2026-10-01T12:03:00.000Z", factSatisfied: true,
  }]),
  beginCaptureGeneration: vi.fn(async () => ({ projectId: project.id,
    engagementId: "40000000-0000-4000-8000-000000000110",
    obligationId: "40000000-0000-4000-8000-000000000111", policyRevision: 1,
    mode: "CAPTURE" as const, stageCount: 1, remainingFactTypes: ["project.forecast"], configurationActions: [] })),
};
const fixtureLeadershipMetadata: LeadershipDraft["metadata"] = {
  provider: "FIXTURE", model: "atlas-order-fixture",
  promptRevision: leadershipDraftRevision, schemaRevision: leadershipDraftRevision,
};
const leadershipDraft = Object.assign(
  vi.fn(async (slots: readonly string[]): Promise<unknown> => ({ order: [...slots].reverse() })),
  { metadata: fixtureLeadershipMetadata },
);
const replyProvider = {
  metadata: { provider: "FIXTURE", model: "fixture", promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1" } as const,
  interpret: vi.fn(async (): Promise<unknown> => ({
    suggestions: [{ factType: "project.status", value: "Synthetic integration checks are on track." }],
  })),
};
const secondReplyProvider = {
  ...replyProvider,
  interpret: vi.fn(async (): Promise<unknown> => ({ suggestions: [] })),
};
const approvedProviderIds = ["fixture-a", "fixture-b"];
let selectedReplyProvider = { providerId: "fixture-a" as string | null, revision: 1 };
const replyProviderSelection = {
  read: async () => ({ approvedProviderIds, ...selectedReplyProvider }),
  resolve: async () => ({
    ...selectedReplyProvider,
    interpreter: selectedReplyProvider.providerId === null ? undefined :
      selectedReplyProvider.providerId === "fixture-a" ? replyProvider : secondReplyProvider,
  }),
  recordCheck: async () => undefined,
  async choose(_actor: unknown, { providerId, expectedRevision }: ReplyProviderSelectionCommand) {
    if (providerId !== null && !approvedProviderIds.includes(providerId)) return { state: "UNAPPROVED" } as const;
    if (expectedRevision !== selectedReplyProvider.revision) return { state: "STALE" } as const;
    if (providerId !== selectedReplyProvider.providerId)
      selectedReplyProvider = { providerId, revision: expectedRevision + 1 };
    return { state: "SELECTED", selection: await this.read() } as const;
  },
};
const outboundShadow = {
  read: async (): Promise<OutboundShadowPolicy> => ({ global: false, connectors: [], actions: [], revision: 0 }),
  async save(_actor: unknown, { expectedRevision, ...restrictions }: OutboundShadowCommand) {
    return { state: "SAVED", policy: { ...restrictions, revision: expectedRevision + 1 } } as const;
  },
  async readProject(_actor: unknown, id: string) {
    if (id !== project.id) return null;
    return { policy: await this.read(), installation: await this.read() };
  },
  async saveProject(actor: unknown, id: string, command: OutboundShadowCommand) {
    if (id !== project.id) return { state: "DENIED" } as const;
    return { ...await this.save(actor, command), installation: await this.read() };
  },
};

beforeAll(async () => {
  ({ app, spec } = await createApp(
    config,
    repository,
    undefined,
    canonical,
    evidence.facts,
    evidence.authority,
    reconciliation.repository,
    scalarRepository,
    undefined,
    ingestionRepository,
    healthAssessmentRepository,
    projectUpdateRepository,
    { read: vi.fn(async () => buildPmActionQueue([])) },
    {
      readLeadership: vi.fn(async (_actor, projectId) => buildBlockerAgeAdvice({ projectId, audience: "leadership",
        asOf: "2026-10-21T11:00:00.000Z", coverage: "UNASSESSABLE", threshold: null, inventory: null, noOpenBlockers: null, candidates: [] })),
      readScrumMaster: vi.fn(async (_actor, projectId) => buildBlockerAgeAdvice({ projectId, audience: "scrum_master",
        asOf: "2026-10-21T11:00:00.000Z", coverage: "UNASSESSABLE", threshold: null, inventory: null, noOpenBlockers: null, candidates: [] })),
    },
    { readLeadership: vi.fn(async (_actor, projectId, selectedMilestone) => ({ projectId, milestoneId: selectedMilestone,
      asOf: "2026-10-21T11:00:00.000Z", ruleRevision: "milestone-required-state/v1" as const, outcome: "NOT_DETECTED" as const })) },
    { readLeadership: vi.fn(async (_actor, projectId, factId) => ({ projectId, factId, factType: "project.forecast",
      asOf: "2026-10-21T11:00:00.000Z", policyRevisionId: scalarId(100), positions: [10, 11].map((n) => ({
        value: n === 10 ? "2026-11-01" : "2026-11-02", supports: [{ versionId: scalarId(n), evidenceId: scalarId(n + 20),
          sourceId: scalarId(n + 40), provenance: "HUMAN_CONFIRMED" as const, effectiveAt: "2026-10-20T00:00:00.000Z",
          observedAt: "2026-10-20T00:00:00.000Z", versionValidUntil: "2026-10-23T00:00:00.000Z", assessedValidUntil: "2026-10-22T00:00:00.000Z" }] })) })) },
    { readLeadership: vi.fn(async (_actor, projectId, selectedMilestone) => ({ projectId, milestoneId: selectedMilestone,
      bindingId: scalarId(101), factId: scalarId(102), factType: "canonical.state.00000000000040008000000000000001",
      asOf: "2026-10-21T11:00:00.000Z", policyRevisionId: scalarId(103), positions: [10, 11].map((n) => ({
        state: n === 10 ? "OPEN" as const : "COMPLETE" as const, supports: [{ versionId: scalarId(n), evidenceId: scalarId(n + 20),
          sourceId: scalarId(n + 40), provenance: "HUMAN_CONFIRMED" as const, effectiveAt: "2026-10-20T00:00:00.000Z",
          observedAt: "2026-10-20T00:00:00.000Z", versionValidUntil: "2026-10-23T00:00:00.000Z", assessedValidUntil: "2026-10-22T00:00:00.000Z" }] })) })) },
    { readForLeaderManager: vi.fn(async (_actor, projectId, selectedMilestone) => ({ observation: { projectId, milestoneId: selectedMilestone,
      asOf: "2026-10-21T11:00:00.000Z", ruleRevision: "milestone-required-state/v1" as const, outcome: "NOT_DETECTED" as const }, requestStatus: null })) },
    xlsxRepository,
    leadershipDraft,
    null,
    replyProviderSelection,
    outboundShadow,
    new AccessOperationSearch({ search: searchAccessOperations }, configuredSearchKey),
  ));
  check = compileContract(spec);
  await app.listen(0, "127.0.0.1");
  base = await app.getUrl();
  const identity = new IdentityService(config);
  operator = await identity.developmentToken("operator");
  manager = await identity.developmentToken("pm-atlas");
  leader = await identity.developmentToken("leader-atlas");
  pmoPortfolio = await identity.developmentToken("pmo-portfolio");
  scrumMaster = await identity.developmentToken("scrum-atlas");
});
afterAll(async () => {
  await app?.close();
});

it("AI-QA-002 rejects unsupported model output before either leadership route streams evidence", async () => {
  const headers = { Authorization: "Bearer " + leader, Accept: "text/event-stream" };
  const atlas = `${base}/api/projects/${project.id}/atlas-leadership-answer`;
  const readAtlas = () => fetch(atlas, { headers });
  const parse = async (response: Response) => {
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^text\/event-stream/);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    const frames = body.trimEnd().split("\n\n").map(frame => {
      const [event, data] = frame.split("\n");
      return { event, body: JSON.parse(data!.slice("data: ".length)) };
    });
    expect(frames.pop()).toMatchObject({ event: "event: answer" });
    expect(frames.every(({ event }) => event === "event: claim")).toBe(true);
    return { body, claims: frames.map(({ body }) => body) };
  };
  const orderedResponse = await readAtlas();
  const correlationId = orderedResponse.headers.get("x-request-id");
  const ordered = await parse(orderedResponse);
  const slots = leadershipDraft.mock.lastCall![0];
  expect(slots.length).toBeGreaterThan(2);
  expect(ordered.claims.map(({ slot }) => slot)).toEqual([...slots].reverse());
  expect(ordered.claims.find(({ slot }) => slot === "jira-blocker").claim).toMatchObject({
    claimText: "The synthetic Jira blocker ATLAS-248 is open.", evidenceIds: [project.id], provenance: "SYSTEM_VERIFIED",
  });
  expect(projectUpdateRepository.startLeadershipDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ subject: "leader-atlas" }), project.id, { view: "atlas", metadata: leadershipDraft.metadata,
      inputs: slots.map((slot) => ({ slot, evidenceIds: ordered.claims.find((claim) => claim.slot === slot).claim.evidenceIds })) }, correlationId);
  expect(projectUpdateRepository.finishLeadershipDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ subject: "leader-atlas" }), project.id, project.id, { outcome: "ORDERED", order: [...slots].reverse() }, correlationId);

  for (const invalidDraft of [
    { order: [...slots].reverse(), claimText: "The project lost 99 million." },
    { order: ["unsupported-budget", ...slots.slice(1)] },
    { order: [slots[1], ...slots.slice(1)] },
    { order: slots.slice(1) },
  ]) {
    leadershipDraft.mockResolvedValueOnce(invalidDraft);
    const rejected = await parse(await readAtlas());
    expect(rejected.claims.map(({ slot }) => slot)).toEqual(slots);
    expect(rejected.body).not.toMatch(/unsupported-budget|99 million/);
    expect(projectUpdateRepository.finishLeadershipDraft).toHaveBeenLastCalledWith(expect.anything(), project.id,
      project.id, { outcome: "INVALID_ORDER" }, expect.any(String));
  }

  const directory = await mkdtemp(join(tmpdir(), "pdaa-leadership-contract-"));
  const profile = join(directory, "provider.json");
  const bearerFile = join(directory, "bearer");
  const endpoint = "https://alternate-leadership.example.test/v1/chat/completions";
  try {
    await writeFile(bearerFile, "synthetic-leadership-credential\n", { mode: 0o600 });
    await writeFile(profile, JSON.stringify({
      dataClass: "SYNTHETIC_INTERNAL", endpoint, model: "alternate-order-fixture", bearerFile,
    }));
    const transport = vi.fn<typeof fetch>(async () => Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ order: [...slots].reverse() }) } }],
    }));
    const alternate = loadLeadershipDraft(profile, config, transport)!;
    leadershipDraft.metadata = alternate.metadata;
    leadershipDraft.mockImplementationOnce(alternate);
    const alternateResponse = await readAtlas();
    expect((await parse(alternateResponse)).claims).toEqual(ordered.claims);
    const [target, init] = transport.mock.lastCall!;
    expect(String(target)).toBe(endpoint);
    const payload = JSON.parse(String(init?.body));
    expect(JSON.parse(payload.messages[1].content)).toEqual({ slots });
    expect(projectUpdateRepository.startLeadershipDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ subject: "leader-atlas" }), project.id,
      expect.objectContaining({ metadata: {
        provider: "OPENAI_COMPATIBLE", model: "alternate-order-fixture",
        promptRevision: leadershipDraftRevision, schemaRevision: leadershipDraftRevision,
      } }), alternateResponse.headers.get("x-request-id"),
    );

    transport.mockRejectedValueOnce(new DOMException("Synthetic private provider diagnostic", "TimeoutError"));
    leadershipDraft.mockImplementationOnce(alternate);
    const unavailable = await parse(await readAtlas());
    expect(unavailable.claims.map(({ slot }) => slot)).toEqual(slots);
    expect(unavailable.body).not.toContain("Synthetic private provider diagnostic");
    expect(projectUpdateRepository.finishLeadershipDraft).toHaveBeenLastCalledWith(expect.anything(), project.id,
      project.id, { outcome: "UNAVAILABLE" }, expect.any(String));
  } finally {
    leadershipDraft.metadata = fixtureLeadershipMetadata;
    await Promise.all([profile, bearerFile].map((file) => unlink(file).catch(() => {})));
    await rmdir(directory);
  }

  const calls = leadershipDraft.mock.calls.length;
  vi.mocked(projectUpdateRepository.startLeadershipDraft).mockRejectedValueOnce(new ProjectUpdateError("UNAVAILABLE"));
  expect((await parse(await readAtlas())).claims.map(({ slot }) => slot)).toEqual(slots);
  expect(leadershipDraft.mock.calls).toHaveLength(calls);

  const reads = vi.mocked(projectUpdateRepository.atlasLeadershipAnswer);
  reads.mockImplementationOnce(reads.getMockImplementation()!).mockRejectedValueOnce(new ProjectUpdateError("DENIED"));
  const revoked = await readAtlas();
  expect(revoked.status).toBe(404);
  expect(revoked.headers.get("content-type")).toMatch(/^application\/json/);
  expect(await revoked.text()).not.toMatch(/event:|ATLAS-248/);

  const projectStream = await parse(await fetch(`${base}/api/projects/${project.id}/leadership-answer`, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ question: "What changed since this snapshot?", priorSnapshotId: project.id }),
  }));
  expect(projectStream.claims.map(({ slot }) => slot)).toEqual(["comparison Forecast date", "comparison Baseline date"]);
  expect(projectStream.body).toContain('"state":"COMPARISON"');
});

it("FR-UPD-006 / NFR-SEC-001: invitation identity precedes JSON parsing and rejects transport/origin misuse", async () => {
  const path = `/api/project-update-invitations/${project.id}/responses`;
  const calls = vi.mocked(projectUpdateRepository.submitResponse).mock.calls.length;
  for (const variant of [path, path.toUpperCase()]) {
    for (const body of ["{", "x".repeat(80000)]) {
      const response = await fetch(base + variant, { method: "POST", headers: { "Content-Type": "application/json" }, body });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ statusCode: 401, message: "Sign-in required" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    }
  }
  for (const [headers, body, status] of [
    [{ "Content-Type": "application/json" }, "{", 400],
    [{ "Content-Type": "application/json" }, "x".repeat(80000), 413],
    [{ "Content-Type": "application/json", "Content-Encoding": "gzip" }, "{}", 415],
    [{ "Content-Type": "application/json", "Content-Encoding": "zstd" }, "{}", 415],
    [{ "Content-Type": "text/plain" }, "{}", 415],
    [{ "Content-Type": "application/json", Origin: "https://other.invalid" }, "{}", 403],
  ] as const) {
    const response = await fetch(base + path, { method: "POST", headers: { ...headers, Authorization: "Bearer " + manager }, body });
    expect(response.status).toBe(status);
    await response.arrayBuffer();
  }
  expect(vi.mocked(projectUpdateRepository.submitResponse).mock.calls).toHaveLength(calls);
  vi.mocked(projectUpdateRepository.submitResponse).mockRejectedValueOnce(new ProjectUpdateError("DENIED"));
  const deniedResponse = await fetch(base + path, { method: "POST",
    headers: { Authorization: "Bearer " + manager, "Content-Type": "application/json" }, body: '{"text":""}' });
  expect(deniedResponse.status).toBe(404);
  expect(await deniedResponse.json()).toEqual({ statusCode: 404, message: "Resource unavailable" });
  const cadencePath = `/api/project-update-invitations/${project.id}/cadence-requests`;
  const cadence = { idempotencyKey: project.id, change: { kind: "REASSIGNMENT" } };
  await request(cadencePath, 401, undefined, "POST", cadence);
  await request(cadencePath, 201, manager, "POST", cadence);
  expect(projectUpdateRepository.submitCadenceRequest).toHaveBeenLastCalledWith(expect.anything(), project.id, cadence, expect.any(String));
});

it("NFR-SEC-001: request encodings preserve parser and invitation boundaries", async () => {
  const jsonPath = "/api/ingestion/sources/configuration";
  const compressed = new Uint8Array(gzipSync(JSON.stringify(ingestionConfiguration)));
  const accepted = await fetch(base + jsonPath, { method: "POST", headers: {
    Authorization: "Bearer " + pmoPortfolio, "Content-Type": "application/json", "Content-Encoding": "gzip",
  }, body: compressed });
  expect(accepted.status).toBe(201);
  await accepted.arrayBuffer();
  const trailing = new Uint8Array(Buffer.concat([compressed, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8])]));
  const malformed = await fetch(base + jsonPath, { method: "POST", headers: {
    Authorization: "Bearer " + pmoPortfolio, "Content-Type": "application/json", "Content-Encoding": "gzip",
  }, body: trailing });
  // The existing filter treats this decoder error as an unknown internal error.
  expect(malformed.status).toBe(500);
  expect(await malformed.json()).toEqual({ statusCode: 500, message: "Internal server error" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const afterTrailing = await fetch(base + jsonPath, { method: "POST", headers: {
    Authorization: "Bearer " + pmoPortfolio, "Content-Type": "application/json", "Content-Encoding": "gzip",
  }, body: compressed });
  expect(afterTrailing.status).toBe(201);
  await afterTrailing.arrayBuffer();
  const zstd = await fetch(base + jsonPath, { method: "POST", headers: {
    Authorization: "Bearer " + pmoPortfolio, "Content-Type": "application/json", "Content-Encoding": "zstd",
  }, body: "{}" });
  expect(zstd.status).toBe(415);
  expect(await zstd.json()).toEqual({ statusCode: 415, message: "Unsupported media type" });
  const unparsed = await fetch(base + jsonPath, { method: "POST", headers: {
    "Content-Type": "text/plain", "Content-Encoding": "zstd",
  }, body: "not-json" });
  expect(unparsed.status).toBe(401);
  await unparsed.arrayBuffer();
  const internal = await fetch(base + "/webhooks/jira/synthetic", { method: "POST", headers: {
    "Content-Type": "text/plain", "Content-Encoding": "zstd",
  }, body: "text" });
  expect(internal.status).toBe(415);
  await internal.arrayBuffer();
  const invitation = await fetch(base + `/api/project-update-invitations/${project.id}/responses`, {
    method: "POST", headers: { "Content-Type": "application/json", "Content-Encoding": "zstd" }, body: "{}",
  });
  expect(invitation.status).toBe(401);
  await invitation.arrayBuffer();
});

it("FR-CON-006 / NFR-SEC-001: CSV upload retains its multipart boundaries", async () => {
  const path = `/api/ingestion/sources/${ingestionSourceId}/csv-previews`;
  const form = (key: string) => {
    const data = new FormData();
    data.set("file", new Blob(["id\n1"], { type: "text/csv" }), "review.csv");
    data.set("commandKey", key);
    data.set("configRevision", "1");
    data.set("mappingRevision", "1");
    return data;
  };
  const send = (body: FormData) => fetch(base + path, { method: "POST", headers: {
    Authorization: "Bearer " + pmoPortfolio,
  }, body });
  const accepted = await send(form("boundary-four"));
  expect(accepted.status).toBe(201);
  await accepted.arrayBuffer();
  const persist = vi.mocked(ingestionRepository.persistCsvPreview);
  const before = persist.mock.calls.length;
  const extra = form("boundary-five");
  extra.append("ignored", new Blob([]), "");
  const rejected = await send(extra);
  expect(rejected.status).toBe(400);
  await rejected.arrayBuffer();
  expect(persist).toHaveBeenCalledTimes(before);
  const parse = vi.spyOn(ingestionCsvPreviewFormSchema, "safeParse");
  try {
    const within = await send(form("x".repeat(255)));
    expect(within.status).toBe(400);
    await within.arrayBuffer();
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockClear();
    const over = await send(form("x".repeat(256)));
    expect(over.status).toBe(400);
    await over.arrayBuffer();
    expect(parse).not.toHaveBeenCalled();
  } finally { parse.mockRestore(); }
});
async function request(
  path: string,
  status: number,
  token?: string,
  method = "GET",
  body?: unknown,
  address = base,
) {
  const response = await fetch(address + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body !== undefined && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
  });
  expect(response.status, await response.clone().text()).toBe(status);
  const route = Object.keys(spec.paths).find((template) =>
    new RegExp(
      "^" + template.replace(/\{[A-Za-z]+\}/g, "[^/]+") + "$",
      "u",
    ).test(path.split("?")[0]!),
  )!;
  const text = await response.text();
  const parsed = check.response(
    method,
    route,
    response.status,
    response.headers.get("content-type"),
    text,
  );
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/);
  if (status < 300) covered.add(method.toLowerCase() + " " + route);
  return parsed;
}
it("fails access operation history closed on invalid data and repository errors", async () => {
  const list = vi.mocked(repository.listAccessOperations);
  list.mockResolvedValueOnce([{ id: "50000000-0000-4000-8000-000000000001",
    event: "health.assessed", actor: "synthetic", occurredAt: new Date() }] as never);
  const invalid = await request("/api/access-operations", 503, operator);
  expect(JSON.stringify(invalid)).not.toContain("health.assessed");
  list.mockRejectedValueOnce(new Error("private database detail"));
  const failure = await request("/api/access-operations", 503, operator);
  expect(JSON.stringify(failure)).not.toContain("private database detail");
  list.mockResolvedValueOnce([{ id: "50000000-0000-4000-8000-000000000001",
    event: "health.assessed", actor: "synthetic", occurredAt: new Date() }] as never);
  const legacy = await request("/api/audit", 503, operator);
  expect(JSON.stringify(legacy)).not.toContain("health.assessed");
});
it("authorizes, validates and limits access operation search across cursor pages", async () => {
  const path = "/api/access-operations/search";
  const filters = { actor: "synthetic-private-search-filter", action: "access.granted" as const,
    from: "2026-09-06T00:00:00.000Z", until: "2026-09-07T00:00:00.000Z" };
  const occurredAt = new Date("2026-09-06T12:34:56.000Z");
  const rows = Array.from({ length: 31 }, (_, i) => ({
    id: "50000000-0000-4000-8000-" + String(31 - i).padStart(12, "0"),
    event: filters.action, actor: filters.actor, occurredAt,
  }));
  const clock = vi.spyOn(performance, "now").mockReturnValue(1000);
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await request(path, 401, undefined, "POST", { filters });
    await request(path, 403, pmoPortfolio, "POST", { filters });
    await request(path + "?cursor=unexpected", 400, operator, "POST", { filters });
    expect(searchAccessOperations).not.toHaveBeenCalled();
    searchAccessOperations.mockResolvedValueOnce(rows).mockResolvedValueOnce(rows.slice(30));
    const first = await request(path, 200, operator, "POST", { filters });
    expect(first.entries).toHaveLength(30);
    expect(first.nextCursor).toMatch(/^v2\./);
    expect(new AccessOperationCursorCodec("A".repeat(43) + "=")
      .open(first.nextCursor, { customerId, subject: "operator" }, filters).position)
      .toEqual({ id: rows[29]?.id, occurredAt: occurredAt.toISOString() });
    const second = await request(path, 200, operator, "POST", { filters, cursor: first.nextCursor });
    expect(second).toEqual({ entries: [{ ...rows[30], occurredAt: occurredAt.toISOString() }], nextCursor: null });
    expect(searchAccessOperations.mock.calls).toEqual([
      [expect.objectContaining({ customerId, subject: "operator" }), filters, null],
      [expect.objectContaining({ customerId, subject: "operator" }), filters, { id: rows[29]?.id, occurredAt: occurredAt.toISOString() }],
    ]);
    await request(path, 400, operator, "POST", { filters: { ...filters, actor: "different" }, cursor: first.nextCursor });
    searchAccessOperations.mockResolvedValueOnce([rows[29]!, rows[0]!]);
    await request(path, 503, operator, "POST", { filters });
    await request(path, 429, operator, "POST", { filters, cursor: first.nextCursor });
    expect(searchAccessOperations).toHaveBeenCalledTimes(3);
    const emitted = logs.mock.calls.map(([entry]) => JSON.parse(entry));
    expect(emitted).toContainEqual(expect.objectContaining({ event: "audit.access_search.cursor_issued" }));
    expect(emitted).toContainEqual(expect.objectContaining({ event: "audit.access_search.unavailable" }));
    expect(JSON.stringify(emitted)).not.toContain(filters.actor);
    expect(JSON.stringify(emitted)).not.toContain(first.nextCursor);
  } finally {
    searchAccessOperations.mockReset();
    logs.mockRestore();
    clock.mockRestore();
  }
});
it("returns only valid scheduled retention history to the deployment administrator", async () => {
  const path = "/api/platform/retention-runs";
  const list = vi.mocked(repository.listScheduledRetentionRuns);
  list.mockClear();
  await request(path, 401);
  await request(path, 403, pmoPortfolio);
  await request(path + "?customerId=" + project.id, 400, operator);
  expect(list).not.toHaveBeenCalled();

  const run = {
    id: "50000000-0000-4000-8000-000000000001",
    event: "ingestion.content.purged" as const,
    actor: "system:ingestion-content-retention",
    occurredAt: "2026-12-06T00:00:00.000Z",
    correlationId: "ingestion-retention:798",
    workerJobId: "798",
    counts: { redactedCount: 2 },
  };
  list.mockResolvedValueOnce([run]);
  expect(await request(path, 200, operator)).toEqual([run]);
  list.mockResolvedValueOnce([{ ...run, counts: { redactedCount: 2, private: "private fixture" } }] as never);
  expect(JSON.stringify(await request(path, 503, operator))).not.toContain("private fixture");
});
it("SEC-ADM-004: administrators check fixed samples and only system administrators can change the approved selection", async () => {
  const path = "/api/platform/reply-provider/check";
  const selection = "/api/platform/reply-provider/selection";
  const choose = { providerId: "fixture-b", expectedRevision: 1 };
  const revisionOne = { expectedRevision: 1 };
  replyProvider.interpret.mockClear();
  await request(path, 401, undefined, "POST", {});
  await request(path, 403, manager, "POST", {});
  await request(path, 400, operator, "POST", { endpoint: "https://private.example.test/alternate" });
  await request(path, 400, operator, "POST", {});
  expect(replyProvider.interpret).not.toHaveBeenCalled();
  expect(await request(path, 200, operator, "POST", revisionOne)).toEqual({ state: "AVAILABLE" });
  expect(replyProvider.interpret).toHaveBeenCalledWith("Status: Synthetic integration checks are on track.", ["project.status"]);
  replyProvider.interpret.mockResolvedValueOnce({
    suggestions: [{ factType: "project.status", value: "Unsupported provider text" }],
  });
  expect(await request(path, 200, operator, "POST", revisionOne)).toEqual({ state: "UNAVAILABLE" });
  replyProvider.interpret.mockRejectedValueOnce(new Error("Private provider diagnostic and credential"));
  expect(await request(path, 200, pmoPortfolio, "POST", {})).toEqual({ state: "UNAVAILABLE" });
  expect(await request("/api/platform", 200, pmoPortfolio)).not.toHaveProperty("replyProvider");
  expect(await request("/api/platform", 200, operator)).toHaveProperty("replyProvider", {
    approvedProviderIds, providerId: "fixture-a", revision: 1,
  });
  await request(selection, 403, pmoPortfolio, "POST", choose);
  await request(selection, 400, operator, "POST", { ...choose, providerId: "unapproved" });
  await request(selection, 400, operator, "POST", { ...choose, endpoint: "https://private.example.test/alternate" });
  try {
    expect(await request(selection, 200, operator, "POST", choose)).toEqual({
      approvedProviderIds, providerId: "fixture-b", revision: 2,
    });
    await request(selection, 409, operator, "POST", choose);
    secondReplyProvider.interpret.mockClear();
    await request(path, 409, operator, "POST", revisionOne);
    expect(secondReplyProvider.interpret).not.toHaveBeenCalled();
    expect(await request(path, 200, operator, "POST", { expectedRevision: 2 })).toEqual({ state: "UNAVAILABLE" });
    expect(secondReplyProvider.interpret).toHaveBeenCalledWith("Status: Synthetic integration checks are on track.", ["project.status"]);
    await request(selection, 200, operator, "POST", { providerId: null, expectedRevision: 2 });
    expect(await request(path, 200, operator, "POST", { expectedRevision: 3 })).toEqual({ state: "NOT_CONFIGURED" });
  } finally { selectedReplyProvider = { providerId: "fixture-a", revision: 1 }; }

  const unconfigured = await createApp(config, repository);
  await unconfigured.app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(await unconfigured.app.getUrl() + path, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + operator }, body: "{}",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "NOT_CONFIGURED" });
  } finally { await unconfigured.app.close(); }
});

it("SEC-ADM-004: customer OIDC system administrators can select and check an approved provider", async () => {
  const oidc = { ...config, NODE_ENV: "production", DEPLOYMENT_MODE: "customer", DATA_MODE: "customer",
    AUTH_MODE: "oidc", APP_ORIGIN: "https://delivery.example.test", OIDC_ISSUER: "https://identity.example.test",
    OIDC_AUDIENCE: "delivery-api", groupRoles: { operators: ["system_admin"], pmo: ["pmo_admin"] } } satisfies typeof config;
  const key = await generateKeyPair("ES256");
  const token = (group: "operators" | "pmo") => new SignJWT({ groups: [group] })
    .setProtectedHeader({ alg: "ES256" }).setSubject(group).setIssuer(oidc.OIDC_ISSUER)
    .setAudience(oidc.OIDC_AUDIENCE).setIssuedAt().setExpirationTime("5m").sign(key.privateKey);
  const identity = new IdentityService(oidc, async () => key.publicKey);
  const customerProvider = { ...replyProvider, check: vi.fn(async () => true) };
  const recordCheck = vi.fn(async () => undefined);
  const customerSelection = { ...replyProviderSelection, recordCheck, async resolve() {
    const current = await replyProviderSelection.resolve();
    return { ...current, interpreter: current.interpreter && customerProvider };
  } };
  const customer = await createApp(oidc, repository, identity, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, null, null, null, customerSelection);
  await customer.app.listen(0, "127.0.0.1");
  const address = await customer.app.getUrl();
  const [operatorToken, pmoToken] = await Promise.all([token("operators"), token("pmo")]);
  let responseCorrelationId: string | null = null;
  const send = async (path: string, auth: string, body?: unknown) => {
    const response = await fetch(address + "/api/platform" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    responseCorrelationId = response.headers.get("x-request-id");
    return { status: response.status, body: await response.json() };
  };
  try {
    expect(await send("", pmoToken)).not.toHaveProperty("body.replyProvider");
    expect(await send("/reply-provider/check", pmoToken, {})).toEqual({ status: 200, body: { state: "NOT_CONFIGURED" } });
    expect((await send("/reply-provider/check", operatorToken, { expectedRevision: 0 })).status).toBe(409);
    expect(customerProvider.check).not.toHaveBeenCalled();
    expect(recordCheck).not.toHaveBeenCalled();
    expect(await send("", operatorToken)).toHaveProperty("body.replyProvider.providerId", "fixture-a");
    expect(await send("/reply-provider/check", operatorToken, { expectedRevision: 1 })).toEqual({
      status: 200, body: { state: "AVAILABLE" },
    });
    expect(customerProvider.check).toHaveBeenCalledTimes(1);
    expect(responseCorrelationId).toEqual(expect.any(String));
    expect(recordCheck).toHaveBeenNthCalledWith(1, expect.objectContaining({ subject: "operators" }),
      { providerId: "fixture-a", revision: 1 }, "STARTED", responseCorrelationId);
    expect(recordCheck).toHaveBeenNthCalledWith(2, expect.objectContaining({ subject: "operators" }),
      { providerId: "fixture-a", revision: 1 }, "AVAILABLE", responseCorrelationId);
    expect(recordCheck.mock.invocationCallOrder[0]!).toBeLessThan(customerProvider.check.mock.invocationCallOrder[0]!);
    expect(customerProvider.check.mock.invocationCallOrder[0]!).toBeLessThan(recordCheck.mock.invocationCallOrder[1]!);
    customerProvider.check.mockRejectedValueOnce(new Error("Private provider failure"));
    expect(await send("/reply-provider/check", operatorToken, { expectedRevision: 1 })).toEqual({
      status: 200, body: { state: "UNAVAILABLE" },
    });
    expect(recordCheck).toHaveBeenLastCalledWith(expect.objectContaining({ subject: "operators" }),
      { providerId: "fixture-a", revision: 1 }, "UNAVAILABLE", expect.any(String));
    recordCheck.mockRejectedValueOnce(new Error("Private audit failure"));
    expect(await send("/reply-provider/check", operatorToken, { expectedRevision: 1 })).toEqual({
      status: 200, body: { state: "UNAVAILABLE" },
    });
    expect(customerProvider.check).toHaveBeenCalledTimes(2);
    expect(recordCheck).toHaveBeenLastCalledWith(expect.objectContaining({ subject: "operators" }),
      { providerId: "fixture-a", revision: 1 }, "STARTED", responseCorrelationId);
    recordCheck.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Private audit failure"));
    expect(await send("/reply-provider/check", operatorToken, { expectedRevision: 1 })).toEqual({
      status: 200, body: { state: "UNAVAILABLE" },
    });
    expect((await send("/reply-provider/selection", operatorToken, { providerId: null, expectedRevision: 1 })).status).toBe(200);
    expect(await send("/reply-provider/check", operatorToken, { expectedRevision: 2 })).toEqual({
      status: 200, body: { state: "NOT_CONFIGURED" },
    });
    expect(customerProvider.check).toHaveBeenCalledTimes(3);
    expect(recordCheck).toHaveBeenCalledTimes(7);
  } finally {
    selectedReplyProvider = { providerId: "fixture-a", revision: 1 };
    await customer.app.close();
  }
});

it("CI-FND-001: every actual serialized success matches its published schema and status", async () => {
  const issuer = "https://identity.example.test";
  const oidc = { ...config, AUTH_MODE: "oidc", OIDC_ISSUER: issuer, OIDC_AUDIENCE: "delivery-api" } as const;
  const key = await generateKeyPair("ES256");
  const token = await new SignJWT({}).setProtectedHeader({ alg: "ES256" })
    .setSubject("verified-contract-user").setIssuer(issuer).setAudience("delivery-api")
    .setIssuedAt().setExpirationTime("5m").sign(key.privateKey);
  const { app: oidcApp } = await createApp(oidc, repository, new IdentityService(oidc, async () => key.publicKey));
  try {
    await oidcApp.listen(0, "127.0.0.1");
    await request("/api/auth/session", 204, token, "POST", undefined, await oidcApp.getUrl());
    await request("/api/auth/sign-out", 204, token, "POST", undefined, await oidcApp.getUrl());
  } finally {
    await oidcApp.close();
  }
  expect(await request("/api/platform/outbound-shadow", 200, operator, "POST",
    { global: true, connectors: ["smtp"], actions: ["jira-comment"], expectedRevision: 0 }))
    .toMatchObject({ global: true, connectors: ["smtp"], actions: ["jira-comment"], revision: 1 });
  const projectShadow = `/api/projects/${project.id}/outbound-shadow`;
  await request(projectShadow, 200, pmoPortfolio);
  await request(projectShadow, 404, manager);
  expect(await request(projectShadow, 200, pmoPortfolio, "POST",
    { global: false, connectors: ["smtp"], actions: [], expectedRevision: 0 }))
    .toMatchObject({ global: false, connectors: ["smtp"], actions: [], revision: 1 });
  await request("/api/platform/reply-provider/selection", 200, operator, "POST",
    { providerId: "fixture-a", expectedRevision: 1 });
  expect(await request("/api/platform/reply-provider/check", 200, operator, "POST", { expectedRevision: 1 }))
    .toEqual({ state: "AVAILABLE" });
  await request(`/api/project-update-invitations/${project.id}`, 200, manager);
  await request(`/api/project-update-invitations/${project.id}/atlas-confirmation`, 200, manager, "POST",
    { responseId: project.id, accessStatus: "ACCESS_PENDING" });
  const jiraPath = `/api/projects/${project.id}/jira-comment-review`;
  expect(await request(`${jiraPath}?issueKey=SAFE-77&factType=project.status`, 200, manager))
    .toHaveProperty("approvalPolicy", jiraReviewFixture.approvalPolicy);
  const jiraDecision = { issueKey: "SAFE-77", factType: "project.status",
    comparisonDigest: jiraReviewFixture.comparisonDigest, decision: "APPROVED" };
  await request(jiraPath, 200, manager, "POST", jiraDecision);
  expect(projectUpdateRepository.decideJiraCommentReview).toHaveBeenLastCalledWith(
    expect.objectContaining({ subject: "pm-atlas" }), project.id, jiraDecision, expect.any(String));
  expect(await request(`/api/projects/${project.id}/atlas-approval`, 200, manager))
    .toHaveProperty("approvalPolicy", atlasApprovalFixture.approvalPolicy);
  await request(`/api/projects/${project.id}/atlas-approval`, 200, manager, "POST",
    { approvalId: project.id, decision: "APPROVED", proposedComment: "API access is still pending. Recheck the forecast after access is granted." });
  await request(`/api/projects/${project.id}/atlas-comment-receipt`, 200, manager, "POST",
    { approvalId: project.id });
  await request(`/api/projects/${project.id}/atlas-delay-confirmation`, 200, manager, "POST", atlasDelayCommand);
  await request(`/api/projects/${project.id}/atlas-leadership-answer`, 200, leader);
  await request(`/api/projects/${project.id}/atlas-leadership-answer?priorSnapshotId=${project.id}`, 200, leader);
  await request(`/api/projects/${project.id}/leadership-answer`, 200, leader, "POST", { question: "Why is this project delayed?" });
  await request(`/api/projects/${project.id}/leadership-answer`, 200, leader, "POST",
    { question: "What changed since this snapshot?", priorSnapshotId: project.id });
  await request(`/api/projects/${project.id}/delay-clarification`, 200, manager);
  await request(`/api/projects/${project.id}/delay-clarification`, 200, leader, "POST", { scheduleRevision: 1 });
  await request(`/api/projects/${project.id}/delay-clarification/confirmation`, 200, manager, "POST",
    { clarificationId: project.id, versionId: project.id });
  await request(`/api/projects/${project.id}/management-draft`, 200, leader);
  await request(`/api/projects/${project.id}/management-draft?snapshotId=${project.id}`, 200, leader);
  await request(`/api/projects/${project.id}/management-draft?snapshotId=delivered`, 200, leader);
  await request(`/api/projects/${project.id}/management-draft`, 200, leader, "POST", projectManagementDraftFixture);
  await request(`/api/projects/${project.id}/management-draft/approval-request`, 200, leader, "POST", { snapshotId: project.id });
  await request(`/api/projects/${project.id}/management-report-approval`, 200, manager);
  await request(`/api/projects/${project.id}/management-report-approval`, 200, manager, "POST",
    { snapshotId: project.id, requestId: project.id, decision: "APPROVED" });
  await request(`/api/projects/${project.id}/management-report-approval/delivery`, 200, manager, "POST",
    { snapshotId: project.id, requestId: project.id });
  const reportAudit = `/api/projects/${project.id}/management-report-audit`;
  const reportSearch = { actor: "pm-atlas", event: "project_report.delivered", correlationId: project.id };
  await request(`${reportAudit}?${new URLSearchParams(reportSearch)}`, 200, pmoPortfolio);
  expect(projectUpdateRepository.projectReportAudit).toHaveBeenCalledWith(expect.anything(), project.id, reportSearch);
  await request(reportAudit, 404, manager);
  await request(`${reportAudit}?from=2026-10-22T00:00:00.000Z&until=2026-10-21T00:00:00.000Z`, 400, pmoPortfolio);
  const workflowAudit = `/api/projects/${project.id}/workflow-audit`;
  const workflowSearch = { actor: "update-service", event: "project_update.stage.claimed", correlationId: project.id };
  const workflowPage = await request(`${workflowAudit}?${new URLSearchParams(workflowSearch)}`, 200, pmoPortfolio);
  expect(workflowPage).toMatchObject({ entries: [{ actorKind: "worker", workerJobId: "25" }] });
  expect(projectUpdateRepository.projectWorkflowAudit).toHaveBeenCalledWith(expect.anything(), project.id, workflowSearch);
  await request(workflowAudit, 404, manager);
  await request(`${workflowAudit}?correlationId=malformed`, 400, pmoPortfolio);
  await request(`${workflowAudit}?event=identity.signed_in`, 400, pmoPortfolio);
  const commentAudit = `/api/projects/${project.id}/atlas-comment-audit`;
  const commentSearch = { actor: "pm-atlas", event: "atlas_demo.comment.recorded", approvalId: project.id, correlationId: project.id };
  await request(`${commentAudit}?${new URLSearchParams(commentSearch)}`, 200, pmoPortfolio);
  expect(projectUpdateRepository.atlasCommentAudit).toHaveBeenCalledWith(expect.anything(), project.id, commentSearch);
  await request(commentAudit, 404, manager);
  await request(`${commentAudit}?event=project_report.delivered`, 400, pmoPortfolio);
  await request(`/api/projects/${project.id}/atlas-delay-clarification`, 200, manager);
  await request(`/api/projects/${project.id}/atlas-delay-clarification`, 200, leader, "POST", { scheduleRevision: 1 });
  const atlasReport = `/api/projects/${project.id}/atlas-management-snapshot`;
  await request(atlasReport, 200, leader);
  await request(atlasReport, 200, leader, "POST", {});
  await request(`${atlasReport}/approval-request`, 200, leader, "POST", { snapshotId: project.id });
  const reportApproval = `/api/projects/${project.id}/atlas-report-approval`;
  await request(reportApproval, 200, manager);
  await request(reportApproval, 200, manager, "POST", { snapshotId: project.id, requestId: project.id, decision: "APPROVED" });
  const reportDistribution = `/api/projects/${project.id}/atlas-report-distribution`;
  await request(reportDistribution, 200, manager, "POST", { snapshotId: project.id, requestId: project.id });
  await request(reportDistribution, 200, leader);
  await request(`/api/project-update-invitations/${project.id}/responses`, 201, manager, "POST", {
    text: "Synthetic unconfirmed response", idempotencyKey: "capture-contract", correctsResponseId: null,
  });
  await request(`/api/projects/${project.id}/project-update-capture-history`, 200, manager);
  await request(`/api/projects/${project.id}/project-update-engagement-control`, 200, pmoPortfolio, "POST", {
    engagementId: project.id, expectedAuditEventId: project.id, action: "PAUSE", reason: "Owner unavailable this week.",
  });
  await request(`/api/projects/${project.id}/project-update-engagement-control`, 200, pmoPortfolio, "POST", {
    engagementId: project.id, expectedAuditEventId: project.id, action: "REASSIGN", reason: "Approved alternate owner.",
    delegateSubject: "delegate-atlas",
  });
  await request(`/api/projects/${project.id}/project-update-reply-interpretations`, 200, pmoPortfolio, "POST",
    { requestId: project.id, responseId: project.id });
  await request(`/api/projects/${project.id}/project-update-status-clarifications`, 200, pmoPortfolio, "POST", {
    requestId: project.id, responseId: project.id,
  });
  await request(`/api/projects/${project.id}/project-update-status-confirmations`, 200, pmoPortfolio, "POST", {
    requestId: project.id, responseId: project.id, expectedRevision: 1, status: "Integration testing is blocked.",
  });
  await request(`/api/projects/${project.id}/project-update-fact-confirmations`, 200, pmoPortfolio, "POST", {
    requestId: project.id, responseId: project.id, facts: [{ factType: "project.forecast", expectedRevision: 1, value: "2026-12-08" }],
  });
  await request(`/api/projects/${project.id}/project-update-capture-generations`, 201, pmoPortfolio, "POST", {
    expectedPolicyRevision: 1, expectedEngagementGeneration: 1,
  });
  for (const route of [
    "/api/health/live",
    "/api/health/ready",
    "/api/auth/config",
  ])
    await request(route, 200);
  await request("/api/auth/development", 200, undefined, "POST", {
    persona: "pm-atlas",
  });
  await request("/api/me", 200, manager);
  await request("/api/projects", 200, manager);
  await request("/api/projects/" + project.id, 200, manager);
  await request("/api/project-setup", 200, manager);
  await request(
    "/api/portfolios/" + project.portfolioId + "/programmes",
    201,
    manager,
    "POST",
    {
      code: "PROG",
      name: "Synthetic programme",
      idempotencyKey: "contract-key",
    },
  );
  await request(
    "/api/projects",
    201,
    manager,
    "POST",
    canonicalFixture(project.portfolioId),
  );
  await request("/api/projects/" + project.id + "/canonical", 200, manager);
  await request(
    "/api/projects/" + project.id + "/raid-items/30000000-0000-4000-8000-000000000104/reopen",
    200,
    manager,
    "POST",
    {
      expectedState: "COMPLETE",
      newState: "OPEN",
      expectedFactRevision: 0,
      openedAt: "2026-09-27",
      idempotencyKey: "reopen-contract",
      originalStatement: "The delivery issue has reopened.",
    },
  );
  await request(
    "/api/projects/" + project.id + "/health-assessments/latest",
    200,
    manager,
  );
  await request(`/api/projects/${project.id}/delivery-suggestions`, 200, manager);
  await request(`/api/projects/${project.id}/update-suggestions`, 200, manager);
  await request("/api/pm/action-queue", 200, manager);
  await request("/api/pmo/portfolio-update-freshness", 200, pmoPortfolio);
  await request(`/api/projects/${project.id}/leadership-blocker-age-suggestions`, 200, leader);
  await request(`/api/projects/${project.id}/scrum-master-blocker-age-suggestions`, 200, scrumMaster);
  await request(`/api/projects/${project.id}/milestones/${milestoneId}/leadership-conflict-observation`, 200, leader);
  await request(`/api/projects/${project.id}/milestones/${milestoneId}/leadership-manager-request-observation`, 200, leader);
  await request(`/api/projects/${project.id}/milestones/${milestoneId}/leadership-state-disagreement`, 200, leader);
  await request(`/api/projects/${project.id}/fact-observations/${scalarScope.factId}/leadership-conflict`, 200, leader);
  await request(
    "/api/projects/" + project.id + "/health-assessments",
    201,
    manager,
    "POST",
    { commandKey: "contract-assessment" },
  );
  await request(
    "/api/projects/" + project.id + "/schedule-health-policy",
    200,
    manager,
  );
  await request(
    "/api/projects/" + project.id + "/schedule-health-policy",
    200,
    pmoPortfolio,
    "POST",
    {
      expectedRevision: 0,
      timeZone: "America/Los_Angeles",
      defaultMinimumOverdueDays: 2,
      targetOverrides: [
        {
          targetType: "MILESTONE",
          targetKey: "MS-1",
          minimumOverdueDays: 1,
        },
      ],
    },
  );
  await request("/api/projects/" + project.id + "/project-update-policy", 200, manager);
  await request(
    "/api/projects/" + project.id + "/project-update-policy",
    200,
    pmoPortfolio,
    "POST",
    {
      expectedRevision: 0,
      freshnessWindowSeconds: 3600,
      timeZone: "UTC",
      requiredFacts: [{ factType: "project.forecast", label: "Current forecast" }],
      responsibleSubject: "contract-owner",
      scheduledScanEnabled: false,
    },
  );
  await request(
    "/api/projects/" + project.id + "/project-update-assessments",
    201,
    manager,
    "POST",
    {},
  );
  await request(
    "/api/projects/" + project.id + "/project-update-assessments/latest",
    200,
    manager,
  );
  await request(
    "/api/projects/" + project.id + "/project-update-schedule-preview",
    200,
    manager,
  );
  await request("/api/projects/" + project.id + "/project-update-engagements", 200, pmoPortfolio,
    "POST", { expectedPolicyRevision: 1 });
  await request("/api/projects/" + project.id + "/ingestion-reassessments", 200, pmoPortfolio);
  await request("/api/projects/" + project.id + "/ingestion-reassessment-pages", 200, pmoPortfolio,
    "POST", { cursor: project.id });
  await request("/api/projects/" + project.id + "/ingestion-reassessment-pages", 400, pmoPortfolio,
    "POST", { cursor: project.id, extra: true });
  await request("/api/projects/" + project.id + "/ingestion-reassessment-pages", 400, pmoPortfolio,
    "POST", { cursor: null });
  await request("/api/projects/" + project.id + "/ingestion-reassessment-pages?extra=1", 400, pmoPortfolio,
    "POST", { cursor: project.id });
  await request("/api/projects/" + project.id + "/ingestion-reassessment-pages", 415, pmoPortfolio, "POST");
  await request("/api/projects/" + project.id + "/ingestion-reassessment-retries", 200, pmoPortfolio,
    "POST", { workId: project.id, expectedRecoveryRevision: 0 });
  const healthRetentionPath = "/api/admin/health-assessment-retention";
  await request(healthRetentionPath, 200, pmoPortfolio);
  await request(
    "/api/admin/health-assessment-retention",
    200,
    pmoPortfolio,
    "POST",
    {
      contentRetentionHours: 24,
      auditRetentionHours: 168,
      idempotencyRetentionHours: 720,
    },
  );
  const healthRetentionCommand = { contentRetentionHours: 12, auditRetentionHours: 48, idempotencyRetentionHours: 96 };
  check.request("POST", healthRetentionPath, { ...healthRetentionCommand, expectedRevision: 1 });
  expect(await request(healthRetentionPath, 200, pmoPortfolio, "POST", {
    ...healthRetentionCommand, expectedRevision: 1,
  })).toMatchObject({ ...healthRetentionCommand, revision: 2 });
  await request(healthRetentionPath, 409, pmoPortfolio, "POST", { ...healthRetentionCommand, expectedRevision: 0 });
  await request("/api/admin/blocker-age-threshold-policy", 200, pmoPortfolio);
  await request(
    "/api/admin/blocker-age-threshold-policy",
    200,
    pmoPortfolio,
    "POST",
    {
      expectedRevision: 0,
      minimumBlockerAgeDays: 30,
      auditRetentionHours: 720,
    },
  );
  await request("/api/platform", 200, operator);
  const legacyAudit = await request("/api/audit", 200, operator) as Array<{ event: string }>;
  expect(legacyAudit.map((row) => row.event)).toEqual(["access.granted"]);
  expect(repository.listAudit).not.toHaveBeenCalled();
  const ignoredLegacyQuery = await request("/api/audit?ignored=1", 200, operator) as Array<{ event: string }>;
  expect(ignoredLegacyQuery.map((row) => row.event)).toEqual(["access.granted"]);
  await request("/api/audit", 403, pmoPortfolio);
  await request("/api/audit", 403, manager);
  await request("/api/audit", 401);
  await request("/api/access-operations", 200, operator);
  await request("/api/access-operations?unknown=1", 400, operator);
  await request("/api/access-operations", 403, pmoPortfolio);
  await request("/api/access-operations", 403, manager);
  await request("/api/access-operations", 401);
  await request("/api/access-grants", 204, operator, "POST", grant);
  await request("/api/access-grants", 204, operator, "DELETE", {
    subject: grant.subject,
    scopeType: grant.scopeType,
    scopeId: grant.scopeId,
  });
  await exerciseEvidenceContracts(request, manager);
  await exerciseReconciliationContracts(request, manager);
  const scalarPrefix = "/api/projects/" + scalarScope.projectId;
  await request(
    scalarPrefix + "/scalar-reconciliation-checks",
    201,
    manager,
    "POST",
    { factId: scalarScope.factId, idempotencyKey: "scalar-http" },
  );
  await request(
    scalarPrefix + "/managed-scalar-reconciliation-requests",
    200,
    manager,
  );
  await request(scalarPrefix + "/scalar-reconciliation-requests", 200, manager);
  await request(
    scalarPrefix + "/scalar-reconciliation-requests/" + scalar.request.id,
    200,
    manager,
  );
  await request(
    scalarPrefix +
      "/scalar-reconciliation-requests/" +
      scalar.request.id +
      "/assignment",
    201,
    manager,
    "POST",
    { expectedAssignmentRevision: 1, idempotencyKey: "scalar-assignment-http" },
  );
  await request("/api/ingestion/sources", 200, pmoPortfolio);
  const retentionPath = "/api/ingestion/retention";
  expect(await request(retentionPath, 200, operator)).toBeNull();
  await request(retentionPath, 401);
  await request(retentionPath, 403, pmoPortfolio);
  await request(retentionPath, 403, pmoPortfolio, "POST", { retentionHours: 24, expectedRevision: 0 });
  await request(retentionPath, 400, operator, "POST", { retentionHours: 24 });
  const retentionCommand = { retentionHours: 24, expectedRevision: 0 };
  check.request("POST", retentionPath, retentionCommand);
  expect(await request(retentionPath, 200, operator, "POST", retentionCommand)).toEqual({ retentionHours: 24, revision: 1 });
  expect(ingestionRepository.setRetention).toHaveBeenCalledWith(
    expect.objectContaining({ customerId, subject: "operator" }), { retentionHours: 24 }, expect.any(String), 0,
  );
  check.request("POST", "/api/ingestion/sources/configuration", ingestionConfiguration);
  await request("/api/ingestion/sources/configuration", 201, pmoPortfolio, "POST", ingestionConfiguration);
  await request("/api/ingestion/sources", 200, pmoPortfolio);
  const previewForm = new FormData();
  previewForm.set("file", new Blob([`Issue ID,Project ID,Forecast\nD-1,${project.id},2027-03-01`], { type: "text/csv" }), "review.csv");
  previewForm.set("commandKey", "contract-csv-preview");
  previewForm.set("configRevision", "1");
  previewForm.set("mappingRevision", "1");
  check.request("POST", "/api/ingestion/sources/{sourceId}/csv-previews", {
    file: "review.csv",
    commandKey: "contract-csv-preview",
    configRevision: 1,
    mappingRevision: 1,
  }, "multipart/form-data; boundary=contract");
  await request(`/api/ingestion/sources/${ingestionSourceId}/csv-previews`, 201, pmoPortfolio, "POST", previewForm);
  const sparseIndexForm = new FormData();
  sparseIndexForm.set("file", new Blob([`Issue ID,Project ID,Forecast\\nD-1,${project.id},2027-03-01`], { type: "text/csv" }), "review.csv");
  sparseIndexForm.set("commandKey", "contract-csv-sparse-index");
  sparseIndexForm.set("configRevision[100000000]", "1");
  sparseIndexForm.set("mappingRevision", "1");
  const persistCsvPreview = vi.mocked(ingestionRepository.persistCsvPreview);
  const previewCallsBeforeSparseIndex = persistCsvPreview.mock.calls.length;
  const sparseIndexResponse = await fetch(base + `/api/ingestion/sources/${ingestionSourceId}/csv-previews`, {
    method: "POST",
    headers: { Authorization: "Bearer " + pmoPortfolio },
    body: sparseIndexForm,
  });
  expect(sparseIndexResponse.status).toBe(400);
  expect(await sparseIndexResponse.json()).toEqual({
    statusCode: 400,
    message: "Invalid request",
  });
  expect(sparseIndexResponse.headers.get("cache-control")).toBe("no-store");
  expect(sparseIndexResponse.headers.get("x-request-id")).toMatch(/^[a-f0-9-]{36}$/);
  expect(persistCsvPreview.mock.calls).toHaveLength(previewCallsBeforeSparseIndex);
  await request(`/api/ingestion/sources/${ingestionSourceId}/receipts/${ingestionPreviewId}`, 200, pmoPortfolio);
  const reviewedImportBody = {
    previewReceiptId: ingestionPreviewId,
    rowOrdinals: [1],
    commandKey: "contract-reviewed-import",
  };
  check.request("POST", "/api/ingestion/sources/{sourceId}/reviewed-imports", reviewedImportBody);
  await request(`/api/ingestion/sources/${ingestionSourceId}/reviewed-imports`, 201, pmoPortfolio, "POST", reviewedImportBody);
  await request(`/api/ingestion/sources/${ingestionSourceId}/receipts/${ingestionReviewId}`, 200, pmoPortfolio);
  await request("/api/ingestion/xlsx/sources", 200, pmoPortfolio);
  await request(xlsxUploadPath, 201, pmoPortfolio, "POST", xlsxForm());
  const command = xlsxRepository.persistXlsxPreview.mock.calls.at(-1)!;
  expect(command[1]).toEqual({ sourceId: ingestionSourceId, commandKey: "contract-xlsx-command",
    configRevision: 1, mappingRevision: 1, sheet: xlsxSheet });
  expect(command[2]).toEqual(Buffer.from("synthetic workbook"));
  await request(xlsxPreviewPath + "?afterOrdinal=0", 200, pmoPortfolio);
  await request(xlsxPreviewPath + "/review-details", 200, pmoPortfolio);
  await request(xlsxSourcePath + "/reviewed-imports", 201, pmoPortfolio, "POST", {
    ...reviewedImportBody, previewContextSha256: "a".repeat(64),
  });
  // Pilot track: portfolio tracker CSV import and the portfolio view.
  const portfolioPath = "/api/portfolios/" + project.portfolioId;
  const template = (await request(portfolioPath + "/project-import-template", 200, pmoPortfolio)) as { csv: string };
  const importPreviewBody = { csv: template.csv };
  check.request("POST", "/api/portfolios/{id}/project-import-previews", importPreviewBody);
  await request(portfolioPath + "/project-import-previews", 200, pmoPortfolio, "POST", importPreviewBody);
  const importRowBody = { csv: template.csv, line: 2 };
  check.request("POST", "/api/portfolios/{id}/project-imports", importRowBody);
  await request(portfolioPath + "/project-imports", 201, pmoPortfolio, "POST", importRowBody);
  await request(portfolioPath + "/signals", 200, pmoPortfolio);
  await request(portfolioPath + "/signal-checks", 200, pmoPortfolio, "POST");
  // Day 5: asking a project's manager for an update. Update requests are not switched on here.
  const updateRequestBody = { projectId: project.id };
  check.request("POST", "/api/portfolios/{id}/update-requests", updateRequestBody);
  expect(await request(portfolioPath + "/update-requests", 200, pmoPortfolio, "POST", updateRequestBody))
    .toMatchObject({ projectId: project.id, outcome: "SWITCHED_OFF" });
  await request(portfolioPath + "/update-requests", 404, manager, "POST", updateRequestBody);
  await request(portfolioPath + "/signals", 404, manager);
  const declared = Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.keys(item)
      .filter((method) => ["get", "post", "delete"].includes(method))
      .map((method) => method + " " + path),
  );
  expect([...covered].sort()).toEqual(declared.sort());
  assertContractSnapshot(
    spec,
    JSON.parse(
      readFileSync("docs/03-architecture/OPENAPI_FOUNDATION.json", "utf8"),
    ),
  );
});
it("FR-CON-006: XLSX upload is disabled by default and authenticates before body parsing", async () => {
  const disabled = await createApp(config, repository);
  await disabled.app.listen(0, "127.0.0.1");
  try {
    const response = await fetch(await disabled.app.getUrl() + xlsxUploadPath, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
    });
    expect(response.status).toBe(404);
  } finally { await disabled.app.close(); }

  const calls = xlsxRepository.persistXlsxPreview.mock.calls.length;
  for (const path of [xlsxUploadPath, xlsxUploadPath.toUpperCase() + "/"]) {
    const unauthenticated = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{",
    });
    expect(unauthenticated.status).toBe(401);
    const wrongMedia = await fetch(base + path, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + pmoPortfolio }, body: "{",
    });
    expect(wrongMedia.status).toBe(415);
  }
  await request(xlsxUploadPath, 404, leader, "POST", xlsxForm());
  expect(xlsxRepository.persistXlsxPreview.mock.calls).toHaveLength(calls);
});

it("FR-CON-006: XLSX upload bounds original bytes and the complete multipart body", async () => {
  await request(xlsxUploadPath, 201, pmoPortfolio, "POST", xlsxForm(new Blob([new Uint8Array(1_048_576)])));
  const calls = xlsxRepository.persistXlsxPreview.mock.calls.length;
  await request(xlsxUploadPath, 413, pmoPortfolio, "POST", xlsxForm(new Blob([new Uint8Array(1_048_577)])));
  const duplicate = xlsxForm();
  duplicate.append("sheet", Buffer.from(xlsxSheet).toString("base64url"));
  await request(xlsxUploadPath, 400, pmoPortfolio, "POST", duplicate);
  const invalidSheet = xlsxForm();
  invalidSheet.set("sheet", "/w==");
  await request(xlsxUploadPath, 400, pmoPortfolio, "POST", invalidSheet);

  const encoded = new Request(base + xlsxUploadPath, { method: "POST", body: xlsxForm() });
  const body = Buffer.from(await encoded.arrayBuffer());
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const upload = httpRequest(base + xlsxUploadPath, {
      method: "POST",
      headers: { Authorization: "Bearer " + pmoPortfolio,
        "Content-Type": encoded.headers.get("Content-Type")!, "Transfer-Encoding": "chunked" },
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode));
    });
    upload.once("error", reject);
    upload.write(body);
    upload.end(Buffer.alloc(1_064_960));
  });
  expect(status).toBe(413);
  expect(xlsxRepository.persistXlsxPreview.mock.calls).toHaveLength(calls);
});

it("FR-CON-006: an incomplete XLSX body reaches its deadline and releases the intake lease", async () => {
  const calls = xlsxRepository.persistXlsxPreview.mock.calls.length;
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const upload = httpRequest(base + xlsxUploadPath, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + pmoPortfolio,
        "Content-Type": "multipart/form-data; boundary=synthetic-stalled-upload",
        "Transfer-Encoding": "chunked",
      },
    }, (response) => {
      response.resume();
      response.once("end", () => {
        resolve(response.statusCode);
        upload.destroy();
      });
    });
    upload.once("error", reject);
    upload.setTimeout(14_000, () => upload.destroy(new Error("XLSX deadline response missing")));
    upload.write("--synthetic-stalled-upload\r\n");
  });
  expect(status).toBe(400);
  expect(xlsxRepository.persistXlsxPreview.mock.calls).toHaveLength(calls);
  await request(xlsxUploadPath, 201, pmoPortfolio, "POST", xlsxForm());
}, 16_000);

it("FR-CON-006: a browser disconnect signals cancellation while the upload keeps its lease", async () => {
  const release = Promise.withResolvers<void>();
  const firstStarted = Promise.withResolvers<AbortSignal>();
  const secondStarted = Promise.withResolvers<AbortSignal>();
  xlsxRepository.persistXlsxPreview
    .mockImplementationOnce(async (_actor, _input, _workbook, _correlationId, signal) => {
      firstStarted.resolve(signal!);
      await release.promise;
      return xlsxPreviewResult;
    })
    .mockImplementationOnce(async (_actor, _input, _workbook, _correlationId, signal) => {
      secondStarted.resolve(signal!);
      await release.promise;
      return xlsxPreviewResult;
    });
  const client = new AbortController();
  const start = (signal?: AbortSignal) => fetch(base + xlsxUploadPath, {
    method: "POST", headers: { Authorization: "Bearer " + pmoPortfolio }, body: xlsxForm(),
    ...(signal ? { signal } : {}),
  });
  const first = start(client.signal).catch(() => null);
  let second: Promise<Response> | undefined;
  try {
    const firstSignal = await firstStarted.promise;
    second = start();
    const secondSignal = await secondStarted.promise;
    expect(firstSignal.aborted).toBe(false);
    expect(secondSignal.aborted).toBe(false);
    await request(xlsxUploadPath, 429, pmoPortfolio, "POST", xlsxForm());
    client.abort();
    await vi.waitFor(() => expect(firstSignal.aborted).toBe(true));
    await request(xlsxUploadPath, 429, pmoPortfolio, "POST", xlsxForm());
  } finally {
    release.resolve();
    await first;
    if (second) expect((await second).status).toBe(201);
  }
  await request(xlsxUploadPath, 201, pmoPortfolio, "POST", xlsxForm());
});

it("EXEC-022: suggestions require authentication and keep scope denials private", async () => {
  const path = `/api/projects/${project.id}/delivery-suggestions`;
  await request(path, 401);
  vi.mocked(healthAssessmentRepository.scheduleSuggestions).mockRejectedValueOnce(
    new HealthAssessmentError("DENIED"),
  );
  await request(path, 404, manager);
  vi.mocked(healthAssessmentRepository.scheduleSuggestions).mockRejectedValueOnce(
    new HealthAssessmentError("UNAVAILABLE"),
  );
  await request(path, 503, manager);
});
it("EXEC-023: update suggestions require authentication and keep denial and unavailability private", async () => {
  const path = `/api/projects/${project.id}/update-suggestions`;
  await request(path, 401);
  vi.mocked(projectUpdateRepository.updateSuggestions).mockRejectedValueOnce(new ProjectUpdateError("DENIED"));
  await request(path, 404, manager);
  vi.mocked(projectUpdateRepository.updateSuggestions).mockRejectedValueOnce(new ProjectUpdateError("UNAVAILABLE"));
  await request(path, 503, manager);
});
it("EXEC-023: the serialized available observation and suggestion match the published contract", async () => {
  const available = buildUpdateAdviceSnapshot({
    asOf: projectUpdateAssessmentFixture.assessedAt, projectId: project.id, audience: "project_manager", policyRevision: 1,
    completeness: projectUpdateAssessmentFixture.completeness,
    freshness: { ...projectUpdateAssessmentFixture.freshness, state: "STALE", sourceDateField: "project.latestValidUpdateAt",
      sourceDate: "2026-09-26T00:00:00.000Z", ageMilliseconds: 86400000, exceededByMilliseconds: 82800000 },
    evidence: [{ factId: "40000000-0000-4000-8000-000000000001", factType: "project.forecast",
      versionId: "50000000-0000-4000-8000-000000000001", evidenceId: "60000000-0000-4000-8000-000000000001",
      sourceId: "70000000-0000-4000-8000-000000000001", sourceAccessRevision: 1, authorityRevision: 1,
      observedAt: "2026-09-26T00:00:00.000Z", effectiveAt: "2026-09-26T00:00:00.000Z", timestampBasis: "HUMAN_OBSERVED_AT" }],
  });
  vi.mocked(projectUpdateRepository.updateSuggestions).mockResolvedValueOnce(available);
  const result = await request(`/api/projects/${project.id}/update-suggestions`, 200, manager);
  expect(result).toMatchObject({ availability: "AVAILABLE", evidence: [expect.objectContaining({ timestampBasis: "HUMAN_OBSERVED_AT" })],
    suggestion: { category: "UPDATE_FOLLOW_UP" } });
});

it("NFR-SEC-001: administrator-only endpoints require the PMO administrator role", async () => {
  await request("/api/ingestion/sources", 401);
  await request("/api/ingestion/sources", 403, manager);
  await request("/api/admin/health-assessment-retention", 403, manager);
  await request(
    "/api/admin/health-assessment-retention",
    403,
    manager,
    "POST",
    {
      contentRetentionHours: 24,
      auditRetentionHours: 168,
      idempotencyRetentionHours: 720,
    },
  );
  await request(
    "/api/admin/health-assessment-retention",
    400,
    pmoPortfolio,
    "POST",
    {
      contentRetentionHours: 48,
      auditRetentionHours: 24,
      idempotencyRetentionHours: 720,
    },
  );
});
it("FR-EVD-009: scalar commands cannot override URL scope, identity or routing", async () => {
  const prefix = "/api/projects/" + scalarScope.projectId;
  await request(prefix + "/scalar-reconciliation-requests", 401);
  await request(
    prefix + "/scalar-reconciliation-requests/not-a-uuid",
    404,
    manager,
  );
  const before = scalarRepository.check.mock.calls.length;
  for (const extra of [
    { projectId: project.id },
    { recipientSubject: "other-pm" },
    { enabled: true },
    { policyId: project.id },
  ])
    await request(
      prefix + "/scalar-reconciliation-checks",
      400,
      manager,
      "POST",
      { factId: scalarScope.factId, idempotencyKey: "scalar-http", ...extra },
    );
  expect(scalarRepository.check.mock.calls.length).toBe(before);
  for (const query of [
    "?limit=21",
    "?limit=01",
    "?afterId=" + scalar.request.id,
    "?recipient=pm",
  ])
    await request(
      prefix + "/scalar-reconciliation-requests" + query,
      400,
      manager,
    );
  await request(
    prefix +
      "/scalar-reconciliation-requests/" +
      scalar.request.id +
      "/assignment",
    400,
    manager,
    "POST",
    {
      expectedAssignmentRevision: 1,
      idempotencyKey: "scalar-refresh",
      recipientSubject: "override",
    },
  );
});
it("FR-EVD-009: reconciliation routes use bearer identity, fixed queue modes and strict commands", async () => {
  const prefix = reconciliationPrefix;
  await request(prefix + "/reconciliation-requests", 401);
  await request(prefix + "/reconciliation-requests/not-a-uuid", 404, manager);
  for (const query of [
    "mode=manage",
    "actor=operator",
    "limit=21",
    "limit=01",
    "afterId=" + requestId,
    "afterCreatedAt=" + encodeURIComponent(checkInput.projectId),
  ])
    await request(prefix + "/reconciliation-requests?" + query, 400, manager);
  await request(
    prefix +
      "/reconciliation-requests/manage?limit=1&afterCreatedAt=" +
      encodeURIComponent("2026-09-11T00:00:00.000Z") +
      "&afterId=" +
      requestId,
    200,
    manager,
  );
  expect(reconciliation.repository.list).toHaveBeenLastCalledWith(
    expect.objectContaining({
      subject: "pm-atlas",
      roles: ["project_manager"],
    }),
    {
      projectId: project.id,
      limit: 1,
      after: { createdAt: "2026-09-11T00:00:00.000Z", id: requestId },
    },
    "manage",
  );
  await request(prefix + "/reconciliation-requests", 200, manager);
  expect(reconciliation.repository.list.mock.calls.at(-1)?.[2]).toBe(
    "recipient",
  );
  for (const [path, body] of [
    ["/state-bindings", { ...bindingInput, providedBy: "operator" }],
    ["/milestone-reconciliation-checks", { ...checkInput, actor: "operator" }],
    [
      "/milestone-reconciliation-checks",
      { ...checkInput, projectId: requestId },
    ],
    [
      "/milestone-reconciliation-checks",
      { ...checkInput, asOf: "2026-09-11T00:00:00.000Z" },
    ],
    [
      "/reconciliation-requests/" + requestId + "/assignment",
      { ...refreshInput, recipientSubject: "operator" },
    ],
    [
      "/reconciliation-requests/" + requestId + "/assignment",
      { ...refreshInput, requestId: milestoneId },
    ],
  ] as const)
    await request(prefix + path, 400, manager, "POST", body);
  // Import the same compiled error class used by the controller at runtime.
  const { ProjectFactError: RuntimeFactError } = await import(
    "../packages/domain/dist/index.js"
  );
  for (const [code, status] of [
    ["DENIED", 404],
    ["SOURCE_RESTRICTED", 404],
    ["REVISION_CONFLICT", 409],
    ["IDEMPOTENCY_CONFLICT", 409],
    ["INVALID_REQUEST", 400],
  ] as const) {
    reconciliation.repository.check.mockRejectedValueOnce(
      new RuntimeFactError(code),
    );
    await request(
      prefix + "/milestone-reconciliation-checks",
      status,
      manager,
      "POST",
      checkInput,
    );
  }
  reconciliation.repository.get.mockRejectedValueOnce(
    new Error("private-reconciliation-detail"),
  );
  expect(
    await request(
      prefix + "/reconciliation-requests/" + requestId,
      503,
      manager,
    ),
  ).toEqual({ statusCode: 503, message: "Service unavailable" });
});
it("FR-EVD-009: malformed reconciliation payloads fail closed before serialization", async () => {
  const malformed = [
    { ...reconciliation.checked, secret: "private-contract-value" },
    { ...reconciliation.checked, outcome: "CREATED" },
    { ...reconciliation.checked, request: reconciliation.request },
  ];
  for (const body of malformed) {
    reconciliation.repository.check.mockResolvedValueOnce(body as never);
    expect(
      await request(
        reconciliationPrefix + "/milestone-reconciliation-checks",
        500,
        manager,
        "POST",
        checkInput,
      ),
    ).toEqual({ statusCode: 500, message: "Internal server error" });
  }
  reconciliation.repository.get.mockResolvedValueOnce({
    request: reconciliation.request,
    assessment: {
      ...reconciliation.restricted,
      result: { secret: "private-proof" },
    },
  } as never);
  await request(
    reconciliationPrefix + "/reconciliation-requests/" + requestId,
    500,
    manager,
  );
});
it("CI-FND-001: published errors cover authentication, scope, strict input and readiness denials", async () => {
  await request("/api/projects", 401);
  await request("/api/platform", 403, manager);
  await request("/api/projects/not-a-uuid", 404, manager);
  await request("/api/access-grants", 401, undefined, "POST", grant);
  await request("/api/access-grants", 403, manager, "POST", grant);
  await request("/api/access-grants", 400, operator, "POST", {
    ...grant,
    secret: "rejected",
  });
  await request("/api/access-grants", 404, operator, "POST", {
    ...grant,
    scopeId: "30000000-0000-4000-8000-000000000099",
  });
  await request("/api/access-grants", 400, operator, "DELETE", grant);
  await request("/api/auth/development", 400, undefined, "POST", {
    persona: "invalid",
  });
  ready = false;
  try {
    await request("/api/health/ready", 503);
  } finally {
    ready = true;
  }
});
it("CI-FND-001: malformed repository output fails closed without disclosing fields or values", async () => {
  const secret = "private-raw-contract-fixture";
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(repository.listProjects).mockResolvedValueOnce([
    { ...project, envelope: secret } as Project,
  ]);
  try {
    const body = await request("/api/projects", 500, manager);
    expect(body).toEqual({
      message: "Internal server error",
      statusCode: 500,
    });
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(body)).not.toContain("envelope");
    vi.mocked(repository.listProjects).mockRejectedValueOnce(
      Object.assign(new Error(secret), { statusCode: 413 }),
    );
    expect((await request("/api/projects", 500, manager)).message).toBe(
      "Internal server error",
    );
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
  } finally {
    logs.mockRestore();
  }
});

it("CI-FND-001: actual parser errors match the contract without reflecting request secrets", async () => {
  const secret = "private-parser-contract-fixture";
  const cases = [
    {
      status: 413,
      type: "application/json",
      body: JSON.stringify({ persona: "x".repeat(120_000) }),
    },
    { status: 415, type: "application/json; charset=iso-8859-1", body: "{}" },
    {
      status: 400,
      type: "application/json",
      body: '{"token":"' + secret + '","broken":}',
    },
  ];
  const logs = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    for (const scenario of cases) {
      const response = await fetch(base + "/api/auth/development", {
        method: "POST",
        headers: { "Content-Type": scenario.type },
        body: scenario.body,
      });
      expect(response.status).toBe(scenario.status);
      const text = await response.text();
      check.response(
        "POST",
        "/api/auth/development",
        response.status,
        response.headers.get("content-type"),
        text,
      );
      expect(text).not.toContain(secret);
    }
    expect(JSON.stringify(logs.mock.calls)).not.toContain(secret);
  } finally {
    logs.mockRestore();
  }
  const head = await fetch(base + "/api/health/live", { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
});
it("SEC-SECRET-001: real HTTP headers, configuration and both output streams exclude generated credentials", async () => {
  const canary = randomBytes(32).toString("base64url");
  const disclosure = createDisclosureCheck([
    canary,
    config.ENCRYPTION_KEY,
    config.SESSION_SECRET!,
    config.database.password,
    operator,
    manager,
  ]);
  const stdout: string[] = [],
    stderr: string[] = [];
  const capture =
    (sink: string[]) =>
    (chunk: string | Uint8Array, encoding?: unknown, callback?: unknown) => {
      sink.push(
        typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"),
      );
      const done = typeof encoding === "function" ? encoding : callback;
      if (typeof done === "function") done();
      return true;
    };
  const out = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(capture(stdout) as never);
  const err = vi
    .spyOn(process.stderr, "write")
    .mockImplementation(capture(stderr) as never);
  // Vitest redirects its console through worker IPC. Bind these console methods
  // to the intercepted process streams, as they are in the production process.
  const streamConsole = new Console(process.stdout, process.stderr);
  const consoleWrites = [
    vi.spyOn(console, "log").mockImplementation(streamConsole.log),
    vi.spyOn(console, "error").mockImplementation(streamConsole.error),
    vi.spyOn(console, "warn").mockImplementation(streamConsole.warn),
  ];
  try {
    async function observe(
      path: string,
      status: number,
      token?: string,
      init: RequestInit = {},
    ) {
      const response = await fetch(base + path + "?private=" + canary, {
        ...init,
        headers: {
          "X-Request-Id": canary,
          "X-Private-Input": canary,
          ...(token ? { Authorization: "Bearer " + token } : {}),
          ...init.headers,
        },
      });
      const text = await response.text();
      disclosure.add("api-body", text);
      disclosure.add("api-headers", JSON.stringify([...response.headers]));
      expect(response.status).toBe(status);
      expect(response.headers.get("x-request-id") === canary).toBe(false);
      return text;
    }
    const auth = JSON.parse(await observe("/api/auth/config", 200));
    expect(Object.keys(auth).sort()).toEqual(["dataMode", "mode", "scope"]);
    const platform = JSON.parse(await observe("/api/platform", 200, operator));
    expect(Object.keys(platform).sort()).toEqual([
      "dataMode",
      "database",
      "heartbeat",
      "identityMode",
      "outboundShadow",
      "replyProvider",
      "shadowMode",
      "worker",
    ]);
    expect(platform.replyProvider).toEqual({
      approvedProviderIds: ["fixture-a", "fixture-b"],
      providerId: "fixture-a",
      revision: 1,
    });
    await observe("/api/me", 401, canary);
    await observe("/api/platform", 403, manager);
    await observe("/api/projects/" + canary, 404, manager);
    await observe("/api/access-grants", 400, operator, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...grant, token: canary }),
    });
    vi.mocked(repository.listProjects).mockRejectedValueOnce(
      Object.assign(new Error(canary), {
        cause: new Error(config.database.password),
        token: manager,
      }),
    );
    await observe("/api/projects", 500, manager);
    disclosure.add("stdout", stdout.join(""));
    disclosure.add("stderr", stderr.join(""));
    disclosure.verify(["api-body", "api-headers", "stdout"]);
    const logs = stdout
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const requests = logs.filter((line) => line.event === "http.request");
    expect(requests).toHaveLength(7);
    for (const line of requests)
      expect(Object.keys(line).sort()).toEqual([
        "correlationId",
        "durationMs",
        "event",
        "method",
        "status",
        "timestamp",
      ]);
    expect(stderr.join("") === "").toBe(true);
  } finally {
    for (const method of consoleWrites) method.mockRestore();
    out.mockRestore();
    err.mockRestore();
  }
});

it("FR-CON-006/007: maximum sheet identities fit receipt domain and wire bounds", () => {
  const sheet="S".repeat(256),configuration={...ingestionConfiguration,mapping:{...ingestionConfiguration.mapping,sheet}};
  const configurationPath="/api/ingestion/sources/configuration",receiptPath="/api/ingestion/sources/{sourceId}/receipts/{receiptId}";
  expect(ingestionConfigurationSchema.safeParse(configuration).success).toBe(true);
  expect(()=>check.request("POST",configurationPath,configuration)).not.toThrow();
  const value=ingestionReadReceipt("CSV_PREVIEW",ingestionPreviewId);
  value.outcomes[0]!.identity[0]="spreadsheet:"+sheet;
  expect(value.outcomes[0]!.identity[0]).toHaveLength(268);
  expect(ingestionReceiptReadResultSchema.safeParse(value).success).toBe(true);
  expect(()=>check.response("GET",receiptPath,200,"application/json",JSON.stringify(value))).not.toThrow();
  value.outcomes[0]!.identity[0]+="S";
  expect(ingestionReceiptReadResultSchema.safeParse(value).success).toBe(false);
  expect(()=>check.response("GET",receiptPath,200,"application/json",JSON.stringify(value))).toThrow();
  configuration.mapping.sheet+="S";
  expect(ingestionConfigurationSchema.safeParse(configuration).success).toBe(false);
  expect(()=>check.request("POST",configurationPath,configuration)).toThrow();
});

it("CI-FND-001: contract gates reject route/schema/export drift and malformed HTTP bodies", () => {
  const omitted = structuredClone(spec);
  delete omitted.paths["/api/me"];
  expect(() => completeContract(omitted)).toThrow(/routes/);
  const extra = structuredClone(spec);
  extra.paths["/api/unregistered"] = structuredClone(spec.paths["/api/me"]!);
  expect(() => completeContract(extra)).toThrow(/routes/);
  expect(() => assertContractSnapshot(spec, omitted)).toThrow(/differs/);
  const broken = structuredClone(spec) as any;
  broken.paths["/api/me"].get.responses["200"].content[
    "application/json"
  ].schema = { $ref: "#/missing" };
  expect(() => compileContract(broken)).toThrow();
  expect(() =>
    check.response(
      "GET",
      "/api/me",
      200,
      "application/json",
      JSON.stringify({ subject: "x" }),
    ),
  ).toThrow(/violates/);
  expect(() =>
    check.response("POST", "/api/access-grants", 204, null, "{}"),
  ).toThrow(/forbidden/);
  expect(() =>
    check.response("GET", "/api/me", 201, "application/json", "{}"),
  ).toThrow(/Undocumented/);
  for (const subject of [
    "a",
    "  a  ",
    "x".repeat(200),
    "  " + "x".repeat(200) + "  ",
  ])
    expect(() =>
      check.request("POST", "/api/access-grants", { ...grant, subject }),
    ).not.toThrow();
  for (const subject of ["", "   ", "x".repeat(201)]) {
    expect(() =>
      check.request("POST", "/api/access-grants", { ...grant, subject }),
    ).toThrow();
    expect(grantSchema.safeParse({ ...grant, subject }).success).toBe(false);
  }
  const previewPath = "/api/ingestion/sources/{sourceId}/csv-previews";
  const previewBody = {
    file: "synthetic.csv",
    commandKey: "browser-preview-1",
    configRevision: 1,
    mappingRevision: 1,
  };
  expect(() => check.request("POST", previewPath, previewBody, "multipart/form-data; boundary=synthetic" )).not.toThrow();
  expect(() => check.request("POST", previewPath, { ...previewBody, mappingRevision: undefined }, "multipart/form-data" )).toThrow(/violates/);
  expect(() => check.request("POST", "/api/ingestion/sources/{sourceId}/reviewed-imports", {
    previewReceiptId: "30000000-0000-4000-8000-000000000001",
    rowOrdinals: [1, 2],
    commandKey: "review-command-1",
  })).not.toThrow();
});
