import { useEffect, useRef, useState, type FormEvent } from "react";
import type { AccessOperationPosition, AccessOperationSearchFilters, AccessOperationSearchPage } from "@pdaa/domain";
import type { RequestFn } from "./request-types.js";
import { Button, SelectField, TextField } from "./components.js";

type AccessOperation = { id: string; event: "access.granted" | "access.revoked"; actor: string; occurredAt: string };
export const operationUuid = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/i;
export function decodeAccessOperations(value: unknown): AccessOperation[] {
  if (!Array.isArray(value) || value.length > 30) throw new Error("Access operation history is unavailable.");
  const rows = value.map((item: unknown): AccessOperation => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Access operation history is unavailable.");
    const row = item as Record<string, unknown>;
    if (Object.keys(row).sort().join(",") !== "actor,event,id,occurredAt" ||
        typeof row.id !== "string" || !operationUuid.test(row.id) ||
        (row.event !== "access.granted" && row.event !== "access.revoked") ||
        typeof row.actor !== "string" || row.actor.length < 1 || row.actor.length > 512 ||
        typeof row.occurredAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.occurredAt) ||
        !Number.isFinite(Date.parse(row.occurredAt)) || new Date(row.occurredAt).toISOString() !== row.occurredAt)
      throw new Error("Access operation history is unavailable.");
    return { id: row.id, event: row.event, actor: row.actor, occurredAt: row.occurredAt };
  });
  const ids = new Set(rows.map((row) => row.id.toLowerCase()));
  if (ids.size !== rows.length || rows.some((row, index) => {
    const previous = rows[index - 1];
    return previous && (previous.occurredAt < row.occurredAt ||
      (previous.occurredAt === row.occurredAt && previous.id.toLowerCase() <= row.id.toLowerCase()));
  })) throw new Error("Access operation history is unavailable.");
  return rows;
}

function recordedMinute(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return;
  const wire = value + ":00.000Z";
  const candidate = new Date(wire);
  if (Number.isFinite(+candidate) && candidate.toISOString() === wire) return wire;
}

function readSearchPage(value: unknown, filters: AccessOperationSearchFilters, after: AccessOperationPosition | null): AccessOperationSearchPage {
  if (!value || typeof value !== "object" || Object.keys(value).sort().join(",") !== "entries,nextCursor")
    throw new Error("Access operation search is unavailable.");
  const { entries: raw, nextCursor } = value as Record<string, unknown>;
  const entries = decodeAccessOperations(raw);
  if (nextCursor !== null && (entries.length !== 30 || typeof nextCursor !== "string" ||
      nextCursor.length > 8192 || !/^v2\.[A-Za-z0-9_-]+$/.test(nextCursor)))
    throw new Error("Access operation search is unavailable.");
  if (entries.some((row) =>
    (filters.actor !== undefined && row.actor !== filters.actor) ||
    (filters.action !== undefined && row.event !== filters.action) ||
    row.occurredAt < filters.from || row.occurredAt >= filters.until ||
    (after && (row.occurredAt > after.occurredAt ||
      (row.occurredAt === after.occurredAt && row.id.toLowerCase() >= after.id.toLowerCase())))))
    throw new Error("Access operation search is unavailable.");
  return { entries, nextCursor };
}

export function AccessOperationRows({ entries }: { entries: AccessOperationSearchPage["entries"] }) {
  return <ul className="audit-list">
    {entries.map((entry) => <li key={entry.id}>
      <strong>{entry.event === "access.granted" ? "Grant operation recorded" : "Revoke operation recorded"}</strong>
      <span>{entry.actor}</span>
      <small>Recorded time: {entry.occurredAt.replace("T", " ").replace(/Z$/, "")}</small>
    </li>)}
  </ul>;
}

export function AccessOperationSearchPanel({ request, isCurrent }: { request: RequestFn; isCurrent: () => boolean }) {
  const inFlight = useRef<AbortController | null>(null);
  const [result, setResult] = useState<{ filters: AccessOperationSearchFilters; page: AccessOperationSearchPage } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "invalid" | "unavailable">("idle");
  useEffect(() => () => inFlight.current?.abort(), []);

  function clear() {
    inFlight.current?.abort();
    setResult(null);
    setState("idle");
  }

  async function load(filters: AccessOperationSearchFilters, cursor?: string, after: AccessOperationPosition | null = null) {
    if (!isCurrent()) return;
    clear();
    const controller = new AbortController();
    inFlight.current = controller;
    const active = () => isCurrent() && inFlight.current === controller && !controller.signal.aborted;
    setState("loading");
    try {
      const response = await request<unknown>("/access-operations/search", {
        method: "POST", body: JSON.stringify({ filters, cursor }), signal: controller.signal, redirect: "error",
      }, 131_072, undefined, undefined, active, 200);
      const page = readSearchPage(response, filters, after);
      if (active()) { setResult({ filters, page }); setState("idle"); }
    } catch {
      if (active()) setState("unavailable");
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // Preserve recorded wall time as typed. Z is a wire convention.
    const from = recordedMinute(form.get("from")), until = recordedMinute(form.get("until"));
    const action = form.get("action"), actor = String(form.get("actor") ?? "");
    if (!from || !until || from >= until || Date.parse(until) - Date.parse(from) > 31 * 86_400_000 ||
        (action !== "" && action !== "access.granted" && action !== "access.revoked") || actor.length > 512) {
      clear();
      setState("invalid");
      return;
    }
    void load({ from, until, actor: actor || undefined, action: action || undefined });
  }

  const last = result?.page.entries.at(-1), cursor = result?.page.nextCursor;
  if (!isCurrent()) return null;
  return <>
    <form className="access-grant-fields" onSubmit={search} onChange={clear}>
      <TextField label="Actor" name="actor" maxLength={512} />
      <SelectField label="Action" name="action">
        <option value="">All actions</option>
        <option value="access.granted">Grant</option>
        <option value="access.revoked">Revoke</option>
      </SelectField>
      <TextField label="From (recorded time)" name="from" type="datetime-local" required />
      <TextField label="Before (recorded time)" name="until" type="datetime-local" required />
      <Button type="submit" className="secondary" disabled={state === "loading"}>Search operations</Button>
    </form>
    {state === "loading" && <p role="status">Searching recorded operations…</p>}
    {state === "invalid" && <p role="alert">Enter a valid recorded time range of up to 31 days.</p>}
    {state === "unavailable" && <p role="alert">Access operation search is unavailable. Search again to retry.</p>}
    {result ? result.page.entries.length > 0
      ? <AccessOperationRows entries={result.page.entries} />
      : <p>No recorded operations match.</p> : null}
    {result && last && cursor && <Button type="button" className="secondary"
      onClick={() => void load(result.filters, cursor, { id: last.id, occurredAt: last.occurredAt })}>
      Older operations
    </Button>}
  </>;
}
