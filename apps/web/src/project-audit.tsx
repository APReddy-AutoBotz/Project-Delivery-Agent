import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AtlasCommentAuditPage, ProjectReportAuditPage, ProjectWorkflowAuditPage } from "@pdaa/domain";
import { Button, SelectField, TextField } from "./components.js";
import { uuid } from "./evidence-state.js";
import { jiraCommentDecisionReasonLabels } from "./project-update-invitation-decoder.js";
import type { RequestFn } from "./request-types.js";

type AuditPage = AtlasCommentAuditPage | ProjectReportAuditPage | ProjectWorkflowAuditPage;
type AuditKind = "comment" | "report" | "workflow";
const commentEvents = {
  "atlas_demo.approval.decided": "Approval decision",
  "atlas_demo.comment.attempt_started": "Attempt started",
  "atlas_demo.comment.source_conflict": "Blocked by a source change",
  "atlas_demo.comment.preflight_blocked": "Stopped before dispatch",
  "atlas_demo.comment.shadow_suppressed": "Suppressed by shadow mode",
  "atlas_demo.comment.reconciliation_unverified": "Unverified outcome",
  "atlas_demo.comment.recorded": "Simulated receipt",
} satisfies Record<AtlasCommentAuditPage["entries"][number]["event"], string>;
const reportEvents = {
  "project_report.draft.saved": "Draft saved",
  "project_report.approval.requested": "Approval requested",
  "project_report.approval.decided": "Approval decision",
  "project_report.delivered": "Report delivered",
} satisfies Record<ProjectReportAuditPage["entries"][number]["event"], string>;
const workflowEvents = {
  "project_update.policy.changed": "Update policy changed",
  "project_update.engagement.controlled": "Update cadence changed",
  "project_update.recipient_cadence.requested": "Recipient requested a cadence change",
  "project_update.assessed": "Update assessed",
  "outbound.project_shadow.changed": "Project shadow settings changed",
  "project_update.response.recorded": "Reply recorded",
  "project_update.response.status_confirmed": "Reply status confirmed",
  "project_update.response.forecast_confirmed": "Reply forecast confirmed",
  "jira_comment.shadow_review.decided": "Jira shadow review decided",
  "project_update.response.interpretation_started": "Reply interpretation started",
  "project_update.response.interpreted": "Reply interpretation finished",
  "project_update.response.interpretation_dispatch_blocked": "Reply interpretation stopped before provider handoff",
  "project_update.response.interpretation_result_withheld": "Reply interpretation result withheld",
  "leadership.draft.started": "Leadership draft started",
  "leadership.draft.finished": "Leadership draft finished",
  "project_delay.clarification_requested": "Delay clarification requested",
  "project_delay.cause_confirmed": "Delay cause confirmed",
  "ingestion.reassessment.queued": "Reassessment queued",
  "ingestion.reassessment.claimed": "Reassessment claimed",
  "ingestion.reassessment.completed": "Reassessment completed",
  "ingestion.reassessment.blocked": "Reassessment blocked",
  "ingestion.reassessment.failed": "Reassessment failed",
  "ingestion.reassessment.contention": "Reassessment deferred due to contention",
  "ingestion.reassessment.retried": "Reassessment retried",
  "ingestion.connector_job.outcome": "Jira sync outcome",
  "project_update.stage.claimed": "Update stage claimed",
  "project_update.stage.released": "Update stage released",
  "project_update.stage.deferred": "Update stage deferred",
  "project_update.stage.suppressed": "Update stage suppressed",
  "project_update.stage.captured": "Update stage captured",
  "project_update.stage.handed_off": "Update email handoff prepared",
  "project_update.stage.sent": "Update email accepted by relay",
  "project_update.stage.handoff_unverified": "Update email handoff unresolved",
  "project_update.stage.retry_scheduled": "Update email retry scheduled",
  "project_report.scheduled_draft.frozen": "Scheduled report draft frozen",
  "project_report.scheduled_draft.rendered": "Scheduled report rendered",
} satisfies Record<ProjectWorkflowAuditPage["entries"][number]["event"], string>;
const auditViews = {
  comment: { title: "Atlas comment audit", label: "Comment audit", endpoint: "atlas-comment-audit", events: commentEvents },
  report: { title: "Management report audit", label: "Report audit", endpoint: "management-report-audit", events: reportEvents },
  workflow: { title: "Project workflow audit", label: "Workflow audit", endpoint: "workflow-audit", events: workflowEvents },
};
const outcomes = {
  APPROVED: "Approved",
  REJECTED: "Rejected",
  ATTEMPT_STARTED: "Attempt started",
  SOURCE_CONFLICT: "Blocked by a source change",
  PREFLIGHT_BLOCKED: "Stopped before dispatch",
  SHADOWED: "Suppressed by shadow mode",
  UNVERIFIED: "Unverified outcome",
  SIMULATED: "Simulated receipt",
};
const errorLabels = {
  SOURCE_CHANGED: "The source changed before dispatch. The updated proposal needs approval.",
  APPROVAL_EXPIRED: "The approval expired before dispatch.",
  APPROVAL_UNAVAILABLE: "The original approval was no longer valid before dispatch.",
  ACCESS_CHANGED: "The required access was no longer available before dispatch.",
  DISPATCH_UNVERIFIED: "The write outcome could not be confirmed.",
  MATCH_NOT_FOUND: "No matching comment was found.",
  AMBIGUOUS_MATCH: "Multiple matching comments were found.",
  EFFECT_MISMATCH: "The source result did not match the approved attempt.",
};
const identifier = (value: unknown) => typeof value === "string" && uuid.test(value);
const workerJobIdPattern = /^[1-9][0-9]{0,18}$/;
const actorKinds = { human: "Human", service: "Service", worker: "Scheduled worker" } as const;
const connectorOutcomes = { PAGE_COMMITTED: "Page saved", CURSOR_RESET: "Sync cursor reset" } as const;
const emailOutcomes = { ACCEPTED: "Relay accepted the message", REJECTED: "Relay rejected the message",
  RETRYABLE: "Relay temporarily rejected the message", UNKNOWN: "Relay outcome unknown",
  BLOCKED: "Stopped before contacting the relay" } as const;
const engagementActions = { PAUSE: "Paused", RESUME: "Resumed", CLOSE: "Closed", REASSIGN: "Reassigned" } as const;
const revision = (value: unknown) => value === null || Number.isSafeInteger(value);

function validAuditPage(page: AuditPage, projectId: string, kind: AuditKind) {
  if (page?.projectId !== projectId || !Array.isArray(page.entries) || page.entries.length > 30 ||
      (page.next !== null && !identifier(page.next))) return false;
  return page.entries.every((entry) => {
    if (!entry || typeof entry !== "object" || !identifier(entry.id) || !identifier(entry.correlationId) ||
        typeof entry.actor !== "string" || !entry.actor.length || entry.actor.length > 200 ||
        typeof entry.occurredAt !== "string" || !Number.isFinite(Date.parse(entry.occurredAt)) ||
        (entry.actorKind !== undefined && !Object.hasOwn(actorKinds, entry.actorKind)) ||
        ("aiAssisted" in entry && (kind !== "workflow" || entry.aiAssisted !== true))) return false;
    if ("approvalId" in entry) {
      return kind === "comment" && Object.hasOwn(commentEvents, entry.event) && Object.hasOwn(outcomes, entry.outcome) &&
        identifier(entry.approvalId) && (entry.attemptId === null || identifier(entry.attemptId)) &&
        (entry.errorClass === null || Object.hasOwn(errorLabels, entry.errorClass)) &&
        revision(entry.sourceRevision) && revision(entry.fixtureRevision);
    }
    if ("snapshotId" in entry)
      return kind === "report" && Object.hasOwn(reportEvents, entry.event) && identifier(entry.snapshotId) &&
        (entry.decision === null || entry.decision === "APPROVED" || entry.decision === "REJECTED");
    if (entry.event === "ingestion.connector_job.outcome") {
      if (!entry.connectorJob || !identifier(entry.connectorJob.id) ||
        !Object.hasOwn(connectorOutcomes, entry.connectorJob.outcome) ||
        (entry.actorKind !== "service" && entry.actorKind !== "worker")) return false;
    } else if (entry.connectorJob !== undefined) return false;
    if (entry.event === "project_update.stage.sent" || entry.event === "project_update.stage.handoff_unverified" ||
        entry.event === "project_update.stage.retry_scheduled") {
      if (!entry.emailHandoff || !identifier(entry.emailHandoff.outboxId) ||
          !Object.hasOwn(emailOutcomes, entry.emailHandoff.outcome)) return false;
      if (entry.event === "project_update.stage.retry_scheduled" &&
          (typeof entry.emailHandoff.retryAt !== "string" || !Number.isFinite(Date.parse(entry.emailHandoff.retryAt)))) return false;
    } else if (entry.emailHandoff !== undefined) return false;
    if (entry.event === "project_update.engagement.controlled") {
      if (!entry.engagementChange || !Object.hasOwn(engagementActions, entry.engagementChange.action) ||
        typeof entry.engagementChange.reason !== "string" || !entry.engagementChange.reason.trim() ||
        entry.engagementChange.reason.length > 240 || entry.actorKind !== "human" ||
        (entry.engagementChange.action === "REASSIGN" && (typeof entry.engagementChange.delegateSubject !== "string" ||
          !entry.engagementChange.delegateSubject.trim() || entry.engagementChange.delegateSubject.length > 200))) return false;
    } else if (entry.engagementChange !== undefined) return false;
    if (entry.jiraDecision !== undefined && (entry.event !== "jira_comment.shadow_review.decided" ||
        entry.actorKind !== "human" || !entry.jiraDecision ||
        (entry.jiraDecision.choice !== "APPROVED" && entry.jiraDecision.choice !== "REJECTED") ||
        (entry.jiraDecision.reason !== undefined && (typeof entry.jiraDecision.reason !== "string" ||
          !Object.hasOwn(jiraCommentDecisionReasonLabels, entry.jiraDecision.reason))))) return false;
    return kind === "workflow" && Object.hasOwn(workflowEvents, entry.event) &&
      (entry.workerJobId === undefined || (typeof entry.workerJobId === "string" && workerJobIdPattern.test(entry.workerJobId)));
  });
}

type AuditScope = { projectId: string; request: RequestFn; isCurrent: () => boolean };

export function ProjectAudit({ kind, ...scope }: AuditScope & { kind: "comment" | "report" }) {
  const [showWorkflow, setShowWorkflow] = useState(false);
  const selected = showWorkflow ? "workflow" : kind;
  const { title } = auditViews[selected];
  return <section className="panel" aria-label={title}>
    <h2>{title}</h2>
    <SelectField label="Audit history" value={selected}
      onChange={(event) => setShowWorkflow(event.currentTarget.value === "workflow")}>
      <option value={kind}>{auditViews[kind].title}</option>
      <option value="workflow">Project workflow audit</option>
    </SelectField>
    <ProjectAuditSearch key={selected} kind={selected} {...scope} />
  </section>;
}

function ProjectAuditSearch({ kind, projectId, request, isCurrent }: AuditScope & { kind: AuditKind }) {
  const { label, endpoint, events } = auditViews[kind];
  const inFlight = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ page: AuditPage; query: string } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "unavailable" | "invalid" | "invalid-request" | "invalid-connector-job">("idle");
  useEffect(() => () => inFlight.current?.abort(), []);

  async function load(query: string, after?: string) {
    if (!isCurrent()) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const active = () => isCurrent() && inFlight.current === controller && !controller.signal.aborted;
    const search = new URLSearchParams(query);
    if (after) search.set("after", after);
    setResult(null);
    setState("loading");
    try {
      const page = await request<AuditPage>(
        `/projects/${projectId}/${endpoint}?${search}`, { signal: controller.signal, redirect: "error" },
        65_536, undefined, undefined, active, 200);
      if (!validAuditPage(page, projectId, kind)) throw new Error("Audit page is unavailable");
      if (active()) { setResult({ page, query }); setState("idle"); }
    } catch {
      if (active()) setState("unavailable");
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isCurrent()) return;
    inFlight.current?.abort();
    setResult(null);
    const form = new FormData(event.currentTarget), params = new URLSearchParams();
    for (const name of ["actor", "event", "approvalId", "correlationId", "workerJobId", "connectorJobId"] as const) {
      const value = String(form.get(name) ?? "").trim();
      if (value) params.set(name, value);
    }
    for (const name of ["from", "until"] as const) {
      const raw = String(form.get(name) ?? "");
      if (!raw) continue;
      const date = new Date(raw);
      if (!Number.isFinite(+date)) { setState("invalid"); return; }
      params.set(name, date.toISOString());
    }
    const from = params.get("from"), until = params.get("until");
    if (from && until && from >= until) { setState("invalid"); return; }
    const correlation = params.get("correlationId");
    if (correlation && !identifier(correlation.toLowerCase())) { setState("invalid-request"); return; }
    const connectorJob = params.get("connectorJobId");
    if (connectorJob && !identifier(connectorJob.toLowerCase())) { setState("invalid-connector-job"); return; }
    void load(params.toString());
  }

  return (
    <>
      <form className="access-grant-fields" onSubmit={search}>
        <TextField label="Actor" name="actor" maxLength={256} />
        <SelectField label="Action" name="event">
          <option value="">All actions</option>
          {Object.entries(events).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        {kind === "comment" && <TextField label="Approval ID" name="approvalId" maxLength={36} />}
        <TextField label="Request ID" name="correlationId" maxLength={36} />
        {kind === "workflow" && <>
          <TextField label="Worker job ID" name="workerJobId" inputMode="numeric" pattern={workerJobIdPattern.source} maxLength={19} />
          <TextField label="Connector job ID" name="connectorJobId" maxLength={36} />
        </>}
        <TextField label="From (local time)" name="from" type="datetime-local" />
        <TextField label="Before (local time)" name="until" type="datetime-local" />
        <Button className="secondary" type="submit">Search {kind} audit</Button>
      </form>
      {state === "loading" && <p role="status">Loading {kind} audit…</p>}
      {state === "unavailable" && <p role="alert">{label} is unavailable.</p>}
      {state === "invalid" && <p role="alert">Enter a valid date range.</p>}
      {state === "invalid-request" && <p role="alert">Enter a valid request ID.</p>}
      {state === "invalid-connector-job" && <p role="alert">Enter a valid connector job ID.</p>}
      {state === "idle" && result && (result.page.entries.length ? <>
        <ul>
          {result.page.entries.map((entry) => <li key={entry.id}>
            <strong>{"approvalId" in entry ? outcomes[entry.outcome]
              : "snapshotId" in entry ? reportEvents[entry.event] : workflowEvents[entry.event]}</strong> by {entry.actor}{" · "}
            {entry.actorKind && <>{actorKinds[entry.actorKind]}{" · "}</>}
            {"aiAssisted" in entry && entry.aiAssisted && <>AI-assisted{" · "}</>}
            <time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time>
            {"approvalId" in entry ? <>
              <p>Approval {entry.approvalId} · Request {entry.correlationId}</p>
              {entry.attemptId && <p>Attempt {entry.attemptId}</p>}
              {entry.errorClass && <p>{errorLabels[entry.errorClass]}</p>}
              {entry.sourceRevision !== null && <p>Source revision {entry.sourceRevision}</p>}
              {entry.fixtureRevision !== null && <p>Fixture revision {entry.fixtureRevision}</p>}
            </> : "snapshotId" in entry ? <>
              <p>Snapshot {entry.snapshotId} · Request {entry.correlationId}</p>
              {entry.decision && <p>{entry.decision === "APPROVED" ? "Approved" : "Rejected"}</p>}
            </> : <>
              <p>Request {entry.correlationId}{entry.workerJobId && <> · Worker job {entry.workerJobId}</>}</p>
              {entry.connectorJob && <p>{connectorOutcomes[entry.connectorJob.outcome]} · Connector job {entry.connectorJob.id}</p>}
              {entry.emailHandoff && <p>{emailOutcomes[entry.emailHandoff.outcome]} · Outbox {entry.emailHandoff.outboxId}
                {entry.emailHandoff.retryAt && <> · Retry after {new Date(entry.emailHandoff.retryAt).toLocaleString()}</>}</p>}
              {entry.engagementChange && <p>{engagementActions[entry.engagementChange.action]}
                {entry.engagementChange.action === "REASSIGN" && ` to ${entry.engagementChange.delegateSubject}`} · {entry.engagementChange.reason}</p>}
              {entry.jiraDecision && <p>{outcomes[entry.jiraDecision.choice]} in shadow mode
                {entry.jiraDecision.reason && <> · {jiraCommentDecisionReasonLabels[entry.jiraDecision.reason]}</>}</p>}
            </>}
          </li>)}
        </ul>
        {result.page.next && <Button className="secondary"
          onClick={() => void load(result.query, result.page.next!)}>Older events</Button>}
      </> : <p>No {kind} actions match.</p>)}
    </>
  );
}
