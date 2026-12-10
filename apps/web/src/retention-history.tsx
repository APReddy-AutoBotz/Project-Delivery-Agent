import { useEffect, useRef, useState } from "react";
import type { ScheduledRetentionRuns } from "@pdaa/domain";
import { operationUuid } from "./access-operation-search.js";
import { Button } from "./components.js";
import type { RequestFn } from "./request-types.js";

const runKinds = {
  "health.retention.purged": { label: "Health assessments", correlationPrefix: "health-retention", counts: {
    redactedCount: ["Assessment bodies redacted", 0, 500],
    purgedAssessmentCount: ["Assessments purged", 0, 500],
    purgedReceiptCount: ["Receipts purged", 0, 1000],
    purgedPolicyAuditCount: ["Policy audit entries purged", 0, 500],
    purgedThresholdAuditCount: ["Threshold audit entries purged", 0, 500],
  } },
  "ingestion.content.purged": { label: "Source ingestion", correlationPrefix: "ingestion-retention", counts: {
    redactedCount: ["Proposal bodies redacted", 1, 1000],
  } },
  "project_update.content.retention_batch": { label: "Project updates", correlationPrefix: null, counts: {
    purgedCount: ["Request and reply bodies purged", 1, 100],
  } },
  "project_report.content.purged": { label: "Project reports", correlationPrefix: "report-retention", counts: {
    purgedCount: ["Report bodies purged", 1, 500],
  } },
  "fact.evidence_statements.purged": { label: "Original evidence statements", correlationPrefix: "evidence-retention", counts: {
    purgedCount: ["Statements purged", 1, 500],
  } },
  "ai.activity.retention_purged": { label: "AI activity audit", correlationPrefix: "ai-audit-retention", counts: {
    purgedCount: ["AI audit records purged", 1, 500],
  } },
  "identity.audit.retention_purged": { label: "Identity audit", correlationPrefix: "identity-audit-retention", counts: {
    purgedCount: ["Identity audit records purged", 1, 500],
  } },
} as const satisfies Record<ScheduledRetentionRuns[number]["event"], {
  label: string; correlationPrefix: string | null; counts: Record<string, readonly [label: string, minimum: number, maximum: number]>;
}>;

type Run = {
  id: string; actor: string; occurredAt: string; workerJobId: string; correlationId: string;
  label: string; counts: { label: string; value: number }[];
};

function decodeRuns(value: unknown): Run[] {
  if (!Array.isArray(value) || value.length > 30) throw new Error("Invalid retention history");
  const ids = new Set<string>();
  return value.map((item: unknown) => {
    if (!item || typeof item !== "object" || Object.keys(item).sort().join(",") !== "actor,correlationId,counts,event,id,occurredAt,workerJobId")
      throw new Error("Invalid retention run");
    const { id, actor, occurredAt, workerJobId, event, correlationId, counts } = item as Record<string, unknown>;
    if (typeof id !== "string" || !operationUuid.test(id) || ids.has(id.toLowerCase()) ||
        typeof actor !== "string" || actor.length < 1 || actor.length > 512 ||
        typeof occurredAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(occurredAt) ||
        new Date(occurredAt).toISOString() !== occurredAt ||
        typeof workerJobId !== "string" || !/^[1-9][0-9]{0,18}$/u.test(workerJobId) ||
        typeof event !== "string" || !Object.hasOwn(runKinds, event) || typeof correlationId !== "string" ||
        !counts || typeof counts !== "object" || Array.isArray(counts))
      throw new Error("Invalid retention run");
    const kind = runKinds[event as keyof typeof runKinds];
    const matches = kind.correlationPrefix === null ? operationUuid.test(correlationId)
      : correlationId === `${kind.correlationPrefix}:${workerJobId}`;
    const definitions = Object.entries(kind.counts);
    if (!matches || Object.keys(counts).length !== definitions.length) throw new Error("Invalid retention run");
    const total = definitions.map(([name, [label, minimum, maximum]]) => {
      const count = (counts as Record<string, unknown>)[name];
      if (typeof count !== "number" || !Number.isInteger(count) || count < minimum || count > maximum)
        throw new Error("Invalid retention count");
      return { label, value: count };
    });
    ids.add(id.toLowerCase());
    return { id, actor, occurredAt, workerJobId, correlationId, label: kind.label, counts: total };
  });
}

export function RetentionHistory({ request, isCurrent }: { request: RequestFn; isCurrent: () => boolean }) {
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "unavailable" | Run[]>("idle");
  useEffect(() => () => pending.current?.abort(), []);

  async function load() {
    if (!isCurrent() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => isCurrent() && !controller.signal.aborted && pending.current === controller;
    setState("loading");
    try {
      const response = await request<unknown>("/platform/retention-runs", {
        redirect: "error", signal: controller.signal,
      }, 131_072, undefined, undefined, current, 200);
      const runs = decodeRuns(response);
      if (current()) setState(runs);
    } catch {
      if (current()) setState("unavailable");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  if (!isCurrent()) return null;
  return <section className="panel" aria-labelledby="retention-history-title">
    <h2 id="retention-history-title">Scheduled cleanup history</h2>
    <p className="muted">Up to 30 batches with changes from the last 30 days.</p>
    <Button type="button" className="secondary" disabled={state === "loading"} onClick={() => void load()}>
      {state === "idle" ? "Load cleanup history" : "Refresh cleanup history"}
    </Button>
    {state === "loading" && <p role="status">Loading cleanup history…</p>}
    {state === "unavailable" && <p role="alert">Cleanup history is unavailable.</p>}
    {Array.isArray(state) && (state.length ? <ul className="audit-list">
      {state.map((run) => <li key={run.id}>
        <strong>{run.label}</strong>
        <time dateTime={run.occurredAt}>{new Date(run.occurredAt).toLocaleString()}</time>
        {run.counts.map((entry) => <span key={entry.label}>{entry.label} · {entry.value}</span>)}
        <small>Worker {run.actor} · Job {run.workerJobId}</small>
        <small>Correlation {run.correlationId}</small>
      </li>)}
    </ul> : <p>No cleanup changes recorded in the last 30 days.</p>)}
  </section>;
}
