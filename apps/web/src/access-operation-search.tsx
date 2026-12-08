import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  accessOperationSearchFiltersSchema, accessOperationSearchPageSchema, readAccessOperationSearchRows,
  type AccessOperationPosition, type AccessOperationSearchFilters, type AccessOperationSearchPage,
} from "@pdaa/domain";
import type { RequestFn } from "./request-types.js";
import { Button, SelectField, TextField } from "./components.js";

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
      const page = accessOperationSearchPageSchema.parse(response);
      readAccessOperationSearchRows(page.entries, filters, after);
      if (active()) { setResult({ filters, page }); setState("idle"); }
    } catch {
      if (active()) setState("unavailable");
    }
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    // The selected wall time is recorded as typed. Z is a wire convention.
    const recorded = (name: string) => String(form.get(name) ?? "") + ":00.000Z";
    const filters = accessOperationSearchFiltersSchema.safeParse({
      actor: form.get("actor") || undefined, action: form.get("action") || undefined,
      from: recorded("from"), until: recorded("until"),
    });
    if (filters.success) void load(filters.data);
    else {
      clear();
      setState("invalid");
    }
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
