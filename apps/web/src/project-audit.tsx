import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AtlasCommentAuditPage, ProjectReportAuditPage } from "@pdaa/domain";
import { Button, SelectField, TextField } from "./components.js";
import { uuid } from "./evidence-state.js";
import type { RequestFn } from "./request-types.js";

type AuditPage = AtlasCommentAuditPage | ProjectReportAuditPage;
const commentEvents = {
  "atlas_demo.approval.decided": "Approval decision",
  "atlas_demo.comment.attempt_started": "Attempt started",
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
const outcomes = {
  APPROVED: "Approved",
  REJECTED: "Rejected",
  ATTEMPT_STARTED: "Attempt started",
  SHADOWED: "Suppressed by shadow mode",
  UNVERIFIED: "Unverified outcome",
  SIMULATED: "Simulated receipt",
};
const errorLabels = {
  DISPATCH_UNVERIFIED: "The write outcome could not be confirmed.",
  MATCH_NOT_FOUND: "No matching comment was found.",
  AMBIGUOUS_MATCH: "Multiple matching comments were found.",
  EFFECT_MISMATCH: "The source result did not match the approved attempt.",
};
const identifier = (value: unknown) => typeof value === "string" && uuid.test(value);
const revision = (value: unknown) => value === null || Number.isSafeInteger(value);

function validAuditPage(page: AuditPage, projectId: string, comment: boolean) {
  if (page?.projectId !== projectId || !Array.isArray(page.entries) || page.entries.length > 30 ||
      (page.next !== null && !identifier(page.next))) return false;
  return page.entries.every((entry) => {
    if (!entry || !identifier(entry.id) || !identifier(entry.correlationId) ||
        typeof entry.actor !== "string" || !entry.actor.length || entry.actor.length > 200 ||
        typeof entry.occurredAt !== "string" || !Number.isFinite(Date.parse(entry.occurredAt))) return false;
    if ("approvalId" in entry) {
      return comment && Object.hasOwn(commentEvents, entry.event) && Object.hasOwn(outcomes, entry.outcome) &&
        identifier(entry.approvalId) && (entry.attemptId === null || identifier(entry.attemptId)) &&
        (entry.errorClass === null || Object.hasOwn(errorLabels, entry.errorClass)) &&
        revision(entry.sourceRevision) && revision(entry.fixtureRevision);
    }
    return !comment && Object.hasOwn(reportEvents, entry.event) && identifier(entry.snapshotId) &&
      (entry.decision === null || entry.decision === "APPROVED" || entry.decision === "REJECTED");
  });
}

export function ProjectAudit({ kind, projectId, request, isCurrent }: {
  kind: "comment" | "report"; projectId: string; request: RequestFn; isCurrent: () => boolean;
}) {
  const comment = kind === "comment";
  const title = comment ? "Atlas comment audit" : "Management report audit";
  const label = comment ? "Comment audit" : "Report audit";
  const events = comment ? commentEvents : reportEvents;
  const inFlight = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ page: AuditPage; query: string } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "unavailable" | "invalid">("idle");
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
      const endpoint = comment ? "atlas-comment-audit" : "management-report-audit";
      const page = await request<AuditPage>(
        `/projects/${projectId}/${endpoint}?${search}`, { signal: controller.signal, redirect: "error" },
        65_536, undefined, undefined, active, 200);
      if (!validAuditPage(page, projectId, comment)) throw new Error("Audit page is unavailable");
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
    for (const name of ["actor", "event", "approvalId"] as const) {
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
    void load(params.toString());
  }

  return (
    <section className="panel" aria-label={title}>
      <h2>{title}</h2>
      <form className="access-grant-fields" onSubmit={search}>
        <TextField label="Actor" name="actor" maxLength={256} />
        <SelectField label="Action" name="event">
          <option value="">All actions</option>
          {Object.entries(events).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        {comment && <TextField label="Approval ID" name="approvalId" maxLength={36} />}
        <TextField label="From (local time)" name="from" type="datetime-local" />
        <TextField label="Before (local time)" name="until" type="datetime-local" />
        <Button className="secondary" type="submit">Search {kind} audit</Button>
      </form>
      {state === "loading" && <p role="status">Loading {kind} audit…</p>}
      {state === "unavailable" && <p role="alert">{label} is unavailable.</p>}
      {state === "invalid" && <p role="alert">Enter a valid date range.</p>}
      {state === "idle" && result && (result.page.entries.length ? <>
        <ul>
          {result.page.entries.map((entry) => <li key={entry.id}>
            <strong>{"approvalId" in entry ? outcomes[entry.outcome] : reportEvents[entry.event]}</strong> by {entry.actor}{" · "}
            <time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time>
            {"approvalId" in entry ? <>
              <p>Approval {entry.approvalId} · Request {entry.correlationId}</p>
              {entry.attemptId && <p>Attempt {entry.attemptId}</p>}
              {entry.errorClass && <p>{errorLabels[entry.errorClass]}</p>}
              {entry.sourceRevision !== null && <p>Source revision {entry.sourceRevision}</p>}
              {entry.fixtureRevision !== null && <p>Fixture revision {entry.fixtureRevision}</p>}
            </> : <>
              <p>Snapshot {entry.snapshotId} · Request {entry.correlationId}</p>
              {entry.decision && <p>{entry.decision === "APPROVED" ? "Approved" : "Rejected"}</p>}
            </>}
          </li>)}
        </ul>
        {result.page.next && <Button className="secondary"
          onClick={() => void load(result.query, result.page.next!)}>Older events</Button>}
      </> : <p>No {kind} actions match.</p>)}
    </section>
  );
}
