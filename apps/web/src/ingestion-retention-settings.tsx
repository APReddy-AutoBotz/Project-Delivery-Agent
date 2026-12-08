import { useEffect, useRef, useState, type FormEvent } from "react";
import type { IngestionRetentionPolicy } from "@pdaa/domain";
import { Button, Message, TextField } from "./components.js";
import type { RequestFn } from "./request-types.js";

const maximumInteger = 2_147_483_647;
const path = "/ingestion/retention";
type PolicyView = { policy: IngestionRetentionPolicy | null; saved?: boolean };
type State = "idle" | "loading" | "saving" | "unavailable" | "conflict" | "unconfirmed" | PolicyView;

function validPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= maximumInteger;
}

function decodePolicy(value: unknown): IngestionRetentionPolicy | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== "retentionHours,revision")
    throw new Error("Invalid retention policy");
  const { retentionHours, revision } = value as Record<string, unknown>;
  if (!validPositiveInteger(retentionHours) || !validPositiveInteger(revision))
    throw new Error("Invalid retention policy");
  return { retentionHours, revision };
}

export function IngestionRetentionSettings({ request, isCurrent }: {
  request: RequestFn;
  isCurrent: () => boolean;
}) {
  const pending = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>("idle");
  useEffect(() => () => pending.current?.abort(), []);

  async function change(command?: { retentionHours: number; expectedRevision: number }) {
    if (!isCurrent() || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const current = () => isCurrent() && !controller.signal.aborted && pending.current === controller;
    setState(command ? "saving" : "loading");
    try {
      const response = await request<unknown>(path, {
        redirect: "error", signal: controller.signal,
        ...(command ? { method: "POST", body: JSON.stringify(command) } : {}),
      }, 1024, undefined, undefined, current, 200);
      const policy = decodePolicy(response);
      if (command && (!policy || policy.revision !== command.expectedRevision + 1 ||
          policy.retentionHours !== command.retentionHours)) throw new Error("Unconfirmed retention policy");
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

  function save(event: FormEvent<HTMLFormElement>, policy: IngestionRetentionPolicy | null) {
    event.preventDefault();
    const field = new FormData(event.currentTarget).get("retentionHours");
    if (typeof field !== "string" || !/^[0-9]{1,10}$/u.test(field)) return;
    const retentionHours = Number(field);
    if (validPositiveInteger(retentionHours))
      void change({ retentionHours, expectedRevision: policy?.revision ?? 0 });
  }

  if (!isCurrent()) return null;
  const busy = state === "loading" || state === "saving";
  return <section className="panel" aria-labelledby="ingestion-retention-title">
    <h2 id="ingestion-retention-title">Ingestion proposal retention</h2>
    <Button type="button" className="secondary" disabled={busy} onClick={() => void change()}>
      {state === "idle" ? "Load retention policy" : "Reload retention policy"}
    </Button>
    {state === "loading" && <Message>Loading retention policy…</Message>}
    {state === "saving" && <Message>Saving retention policy…</Message>}
    {state === "unavailable" && <Message error>Retention policy is unavailable.</Message>}
    {state === "conflict" && <Message error>The policy changed. Reload it before saving.</Message>}
    {state === "unconfirmed" && <Message error>The save outcome could not be confirmed. Reload to check the current policy.</Message>}
    {typeof state === "object" && <>
      {!state.policy && <p>No ingestion proposal retention policy is configured.</p>}
      <form onSubmit={(event) => save(event, state.policy)}>
        <TextField label="Keep proposal content (hours)" name="retentionHours" type="number"
          required min={1} max={maximumInteger} step={1} defaultValue={state.policy?.retentionHours} />
        <p className="muted">A shorter window can make existing proposal content eligible for permanent cleanup.</p>
        <Button type="submit" className="primary">Save retention policy</Button>
      </form>
      {state.saved && <Message>Retention policy saved.</Message>}
    </>}
  </section>;
}
