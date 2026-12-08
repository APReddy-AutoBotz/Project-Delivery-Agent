import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Button, Message, TextField } from "./components.js";
import { decodeHealthRetention } from "./health-policy-decoder.js";
import type { RequestFn } from "./request-types.js";

const maximumInteger = 2_147_483_647;
type Policy = { revision: number; hours: number[] };
type PolicyView = { policy: Policy | null; saved?: boolean };
type State = "idle" | "loading" | "saving" | "unavailable" | "conflict" | "unconfirmed" | PolicyView;

function validHours(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;
}

function decodeIngestionPolicy(value: unknown): Policy | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== "retentionHours,revision")
    throw new Error("Invalid retention policy");
  const { retentionHours, revision } = value as Record<string, unknown>;
  if (!validHours(retentionHours, maximumInteger) || !validHours(revision, maximumInteger))
    throw new Error("Invalid retention policy");
  return { revision, hours: [retentionHours] };
}

const settings = {
  ingestion: {
    path: "/ingestion/retention", title: "Ingestion proposal retention",
    fields: [{ name: "retentionHours", label: "Keep proposal content (hours)" }],
    max: maximumInteger, responseBytes: 1024,
    effect: "A shorter window can make existing proposal content eligible for permanent cleanup.",
    decode: decodeIngestionPolicy,
  },
  health: {
    path: "/admin/health-assessment-retention", title: "Health assessment retention",
    fields: [
      { name: "contentRetentionHours", label: "Keep assessment content (hours)" },
      { name: "auditRetentionHours", label: "Keep assessment audit history (hours)" },
      { name: "idempotencyRetentionHours", label: "Keep retry receipts (hours)" },
    ],
    max: 87600, responseBytes: 4096,
    effect: "A shorter window can make existing assessments eligible for permanent cleanup. A longer window applies to new assessments.",
    decode: (value: unknown): Policy | null => {
      const policy = decodeHealthRetention(value);
      return policy && { revision: policy.revision,
        hours: [policy.contentRetentionHours, policy.auditRetentionHours, policy.idempotencyRetentionHours] };
    },
  },
};

export function RetentionSettings({ kind, request, isCurrent }: {
  kind: keyof typeof settings;
  request: RequestFn;
  isCurrent: () => boolean;
}) {
  const { path, title, fields, max, responseBytes, effect, decode } = settings[kind];
  const titleId = useId();
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>("idle");
  const [invalidOrder, setInvalidOrder] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);

  async function change(command?: { hours: number[]; expectedRevision: number }) {
    if (!isCurrent() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => isCurrent() && !controller.signal.aborted && pending.current === controller;
    setState(command ? "saving" : "loading");
    setInvalidOrder(false);
    try {
      const response = await request<unknown>(path, {
        redirect: "error", signal: controller.signal,
        ...(command ? { method: "POST", body: JSON.stringify({
          expectedRevision: command.expectedRevision,
          ...Object.fromEntries(fields.map(({ name }, index) => [name, command.hours[index]])),
        }) } : {}),
      }, responseBytes, undefined, undefined, current, 200);
      const policy = decode(response);
      if (command && (!policy || policy.revision !== command.expectedRevision + 1 ||
          policy.hours.some((hours, index) => hours !== command.hours[index]))) throw new Error("Unconfirmed retention policy");
      if (current()) setState({ policy, saved: Boolean(command) });
    } catch (error) {
      if (!current()) return;
      if (!command) setState("unavailable");
      else if (error instanceof Error && "status" in error && error.status === 409) setState("conflict");
      else setState("unconfirmed");
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  function save(event: FormEvent<HTMLFormElement>, policy: Policy | null) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const hours = fields.map(({ name }) => {
      const field = form.get(name);
      return typeof field === "string" && /^[0-9]{1,10}$/u.test(field) ? Number(field) : NaN;
    });
    if (hours.some((value) => !validHours(value, max))) return;
    if (hours.some((value, index) => index > 0 && value < hours[index - 1]!)) {
      setInvalidOrder(true);
      return;
    }
    void change({ hours, expectedRevision: policy?.revision ?? 0 });
  }

  if (!isCurrent()) return null;
  const busy = state === "loading" || state === "saving";
  return <section className="panel" aria-labelledby={titleId}>
    <h2 id={titleId}>{title}</h2>
    <Button type="button" className="secondary" disabled={busy} onClick={() => void change()}>
      {state === "idle" ? "Load retention policy" : "Reload retention policy"}
    </Button>
    {state === "loading" && <Message>Loading retention policy…</Message>}
    {state === "saving" && <Message>Saving retention policy…</Message>}
    {state === "unavailable" && <Message error>Retention policy is unavailable.</Message>}
    {state === "conflict" && <Message error>The policy changed. Reload it before saving.</Message>}
    {state === "unconfirmed" && <Message error>The save outcome could not be confirmed. Reload to check the current policy.</Message>}
    {typeof state === "object" && <>
      {!state.policy && <p>No {title.toLowerCase()} policy is configured.</p>}
      <form onSubmit={(event) => save(event, state.policy)} onChange={() => invalidOrder && setInvalidOrder(false)}>
        {fields.map(({ name, label }, index) => <TextField key={name} label={label} name={name} type="number"
          required min={1} max={max} step={1} defaultValue={state.policy?.hours[index]} />)}
        {invalidOrder && <Message error>Audit history must last at least as long as assessment content. Retry receipts must last at least as long as audit history.</Message>}
        <p className="muted">{effect}</p>
        <Button type="submit" className="primary">Save retention policy</Button>
      </form>
      {state.saved && <Message>Retention policy saved.</Message>}
    </>}
  </section>;
}
