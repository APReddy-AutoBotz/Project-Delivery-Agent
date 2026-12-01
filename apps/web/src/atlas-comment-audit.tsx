import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AtlasCommentAuditPage } from "@pdaa/domain";
import { Button, SelectField, TextField } from "./components.js";
import type { RequestFn } from "./request-types.js";

const events = {
  "atlas_demo.approval.decided": "Approval decision",
  "atlas_demo.comment.attempt_started": "Attempt started",
  "atlas_demo.comment.shadow_suppressed": "Suppressed by shadow mode",
  "atlas_demo.comment.reconciliation_unverified": "Unverified outcome",
  "atlas_demo.comment.recorded": "Simulated receipt",
};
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

export function AtlasCommentAudit({ projectId, request, isCurrent }: {
  projectId: string; request: RequestFn; isCurrent: () => boolean;
}) {
  const inFlight = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ page: AtlasCommentAuditPage; query: string } | null>(null);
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
      const page = await request<AtlasCommentAuditPage>(
        `/projects/${projectId}/atlas-comment-audit?${search}`, { signal: controller.signal, redirect: "error" },
        32768, undefined, undefined, active, 200);
      if (page?.projectId !== projectId || !Array.isArray(page.entries) || page.entries.length > 30)
        throw new Error("Audit page is unavailable");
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
    <section className="panel" aria-label="Atlas comment audit">
      <h2>Atlas comment audit</h2>
      <form className="access-grant-fields" onSubmit={search}>
        <TextField label="Actor" name="actor" maxLength={256} />
        <SelectField label="Action" name="event">
          <option value="">All actions</option>
          {Object.entries(events).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        <TextField label="Approval ID" name="approvalId" maxLength={36} />
        <TextField label="From (local time)" name="from" type="datetime-local" />
        <TextField label="Before (local time)" name="until" type="datetime-local" />
        <Button className="secondary" type="submit">Search comment audit</Button>
      </form>
      {state === "loading" && <p role="status">Loading comment audit…</p>}
      {state === "unavailable" && <p role="alert">Comment audit is unavailable.</p>}
      {state === "invalid" && <p role="alert">Enter a valid date range.</p>}
      {state === "idle" && result && (result.page.entries.length ? <>
        <ul>
          {result.page.entries.map((entry) => <li key={entry.id}>
            <strong>{outcomes[entry.outcome]}</strong> by {entry.actor}{" · "}
            <time dateTime={entry.occurredAt}>{new Date(entry.occurredAt).toLocaleString()}</time>
            <p>Approval {entry.approvalId} · Request {entry.correlationId}</p>
            {entry.attemptId && <p>Attempt {entry.attemptId}</p>}
            {entry.errorClass && <p>{errorLabels[entry.errorClass]}</p>}
            {entry.sourceRevision !== null && <p>Source revision {entry.sourceRevision}</p>}
            {entry.fixtureRevision !== null && <p>Fixture revision {entry.fixtureRevision}</p>}
          </li>)}
        </ul>
        {result.page.next && <Button className="secondary"
          onClick={() => void load(result.query, result.page.next!)}>Older events</Button>}
      </> : <p>No comment actions match.</p>)}
    </section>
  );
}
