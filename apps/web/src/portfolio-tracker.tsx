import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  PortfolioImportPreview,
  PortfolioImportRowResult,
  PortfolioProjectSignal,
  PortfolioSignals,
  PortfolioUpdateRequestResult,
} from "@pdaa/domain";
import { Button, Message } from "./components.js";
import type { RequestFn } from "./request-types.js";

// Pilot track, day 4: the portfolio view. It lists every project in a
// portfolio with its flags, and lets a PMO administrator add projects from a
// tracker exported as CSV. Day 5: the administrator can ask a project's
// manager for an update, which is sent by email.

type Portfolio = { id: string; name: string };
// Same limit the API applies (PORTFOLIO_CSV_MAX_CHARACTERS).
const MAX_CSV_CHARACTERS = 90_000;

// The web app takes only types from the domain package, so responses are
// checked by hand before they are shown.
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const date = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const rag = (value: unknown): value is "GREEN" | "AMBER" | "RED" | "UNKNOWN" =>
  value === "GREEN" || value === "AMBER" || value === "RED" || value === "UNKNOWN";
const list = <T,>(value: unknown, max: number, item: (entry: unknown) => T | null): T[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const result: T[] = [];
  for (const entry of value as unknown[]) {
    const decoded = item(entry);
    if (decoded === null) return null;
    result.push(decoded);
  }
  return result;
};

function decodeSignals(value: unknown): PortfolioSignals | null {
  if (!isObject(value) || !date(value.today) || !count(value.staleAfterDays) || typeof value.truncated !== "boolean") return null;
  const projects = list(value.projects, 100, (raw): PortfolioProjectSignal | null => {
    if (!isObject(raw) || !uuid(raw.id) || !text(raw.code, 48) || !text(raw.name, 160) ||
        !(raw.manager === null || text(raw.manager, 160)) || !rag(raw.reportedStatus) ||
        !(raw.calculatedStatus === "NOT_CHECKED" || rag(raw.calculatedStatus)) ||
        !(raw.assessedOn === null || date(raw.assessedOn)) || !count(raw.openBlockers) ||
        !(raw.contradiction === "NONE" || raw.contradiction === "REPORTED_BETTER" || raw.contradiction === "REPORTED_WORSE") ||
        !isObject(raw.update)) return null;
    const overdue = list(raw.overdue, 150, (item) => isObject(item) && text(item.name, 160) &&
      (item.dueOn === null || date(item.dueOn)) && count(item.daysOverdue)
      ? { name: item.name, dueOn: item.dueOn, daysOverdue: item.daysOverdue } : null);
    const agedBlockers = list(raw.agedBlockers, 50, (item) => isObject(item) && text(item.title, 160) &&
      date(item.openedOn) && count(item.ageDays)
      ? { title: item.title, openedOn: item.openedOn, ageDays: item.ageDays } : null);
    const { state, on, daysAgo, note } = raw.update;
    if (!overdue || !agedBlockers || !(state === "CURRENT" || state === "STALE" || state === "NONE") ||
        !(on === null || date(on)) || !(daysAgo === null || count(daysAgo)) || !(note === null || text(note, 2000))) return null;
    return { id: raw.id, code: raw.code, name: raw.name, manager: raw.manager, reportedStatus: raw.reportedStatus,
      calculatedStatus: raw.calculatedStatus, assessedOn: raw.assessedOn, contradiction: raw.contradiction,
      overdue, agedBlockers, openBlockers: raw.openBlockers, update: { state, on, daysAgo, note } };
  });
  return projects ? { today: value.today, staleAfterDays: value.staleAfterDays, truncated: value.truncated, projects } : null;
}

function decodePreview(value: unknown): PortfolioImportPreview | null {
  if (!isObject(value) || !date(value.today) || !(value.fileError === null || text(value.fileError, 400))) return null;
  const ignoredColumns = list(value.ignoredColumns, 64, (item) => (text(item, 80) ? item : null));
  const rows = list(value.rows, 100, (raw): PortfolioImportPreview["rows"][number] | null => {
    if (!isObject(raw) || !count(raw.line) || !text(raw.code, 48) || !text(raw.name, 160)) return null;
    const state = raw.state;
    if (!(state === "READY" || state === "INVALID" || state === "SKIPPED" || state === "EXISTS")) return null;
    const messages = list(raw.messages, 20, (item) => (text(item, 400) ? item : null));
    return messages ? { line: raw.line, code: raw.code, name: raw.name, state, messages } : null;
  });
  return ignoredColumns && rows ? { today: value.today, fileError: value.fileError, ignoredColumns, rows } : null;
}

function decodeRowResult(value: unknown): PortfolioImportRowResult | null {
  if (!isObject(value) || !count(value.line) || !text(value.code, 48) ||
      !(value.outcome === "IMPORTED" || value.outcome === "EXISTS") ||
      !(value.projectId === null || uuid(value.projectId))) return null;
  const warnings = list(value.warnings, 10, (item) => (text(item, 400) ? item : null));
  return warnings ? { line: value.line, code: value.code, outcome: value.outcome, projectId: value.projectId, warnings } : null;
}
const updateRequestOutcomes = ["REQUESTED", "SHADOW", "SWITCHED_OFF", "NO_OWNER", "OWNER_HAS_NO_MAILBOX", "OWNER_HAS_NO_ACCESS", "TOO_SOON"] as const;
function decodeUpdateRequest(value: unknown, projectId: string): PortfolioUpdateRequestResult | null {
  if (!isObject(value) || value.projectId !== projectId || !text(value.message, 400)) return null;
  const outcome = updateRequestOutcomes.find((item) => item === value.outcome);
  return outcome ? { projectId, outcome, message: value.message } : null;
}
const tone: Record<string, string> = {
  GREEN: "bg-green-100 text-green-900",
  AMBER: "bg-amber-100 text-amber-900",
  RED: "bg-red-100 text-red-900",
  UNKNOWN: "bg-slate-100 text-slate-700",
};
const label: Record<string, string> = { GREEN: "Green", AMBER: "Amber", RED: "Red", UNKNOWN: "Unknown" };
const days = (count: number) => (count === 1 ? "1 day" : `${count} days`);

function Status({ value }: { value: string }) {
  if (value === "NOT_CHECKED") return <span className="text-slate-500">Not checked</span>;
  return <span className={`inline-block rounded px-2 py-0.5 text-sm font-semibold ${tone[value] ?? tone.UNKNOWN}`}>{label[value] ?? value}</span>;
}

function flagsOf(project: PortfolioProjectSignal, staleAfterDays: number) {
  const flags: { key: string; kind: string; text: string }[] = [];
  if (project.contradiction === "REPORTED_BETTER")
    flags.push({ key: "contradiction", kind: "Contradiction", text: `Reported ${label[project.reportedStatus]}, but the dates say ${label[project.calculatedStatus] ?? "otherwise"}.` });
  for (const item of project.overdue)
    flags.push({ key: "overdue:" + item.name, kind: "Overdue", text: `${item.name} is ${days(item.daysOverdue)} late${item.dueOn ? ` (due ${item.dueOn})` : ""}.` });
  for (const item of project.agedBlockers)
    flags.push({ key: "blocker:" + item.title, kind: "Old blocker", text: `${item.title}: open ${days(item.ageDays)} (since ${item.openedOn}).` });
  if (project.update.state === "STALE" && project.update.daysAgo !== null)
    flags.push({ key: "stale", kind: "Stale", text: `No update for ${days(project.update.daysAgo)}; the limit is ${staleAfterDays}.` });
  return flags;
}

type Asked = { state: "ASKING" } | { state: "DONE"; sent: boolean; message: string } | { state: "FAILED" };

function SignalsTable({ signals, canUse, openProject, ask, asked }: {
  signals: PortfolioSignals;
  canUse: () => boolean;
  openProject: (projectId: string) => void;
  /** Present for a PMO administrator, who may ask a project's manager for an update. */
  ask?: (projectId: string) => void;
  asked: Record<string, Asked>;
}) {
  const counts = {
    contradiction: signals.projects.filter((project) => project.contradiction === "REPORTED_BETTER").length,
    overdue: signals.projects.filter((project) => project.overdue.length).length,
    blocker: signals.projects.filter((project) => project.agedBlockers.length).length,
    stale: signals.projects.filter((project) => project.update.state === "STALE").length,
  };
  return <>
    <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label="Portfolio summary">
      {[
        [signals.projects.length, "projects"],
        [counts.contradiction, "reported better than their dates"],
        [counts.overdue, "with something overdue"],
        [counts.blocker, "with an old blocker"],
        [counts.stale, "with a stale update"],
      ].map(([count, text]) => <li key={text} className="rounded bg-slate-100 px-3 py-1"><strong>{count}</strong> {text}</li>)}
    </ul>
    {signals.truncated && <Message>Only the first {signals.projects.length} projects are shown.</Message>}
    <div className="overflow-x-auto">
      {/* A fixed minimum width: a narrow window scrolls sideways instead of squeezing the columns. */}
      <table className="w-full min-w-[60rem] table-fixed text-left">
        <caption className="text-left">Dates compared with {signals.today}</caption>
        <colgroup>
          <col className="w-[22%]" /><col className="w-[9%]" /><col className="w-[12%]" />
          <col className="w-[35%]" /><col className="w-[22%]" />
        </colgroup>
        <thead><tr>{["Project", "Reported", "From the dates", "Flags", "Last update"].map((heading) =>
          <th className="p-2" scope="col" key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{signals.projects.map((project) => {
          const flags = flagsOf(project, signals.staleAfterDays);
          const request = asked[project.id];
          return <tr key={project.id} className="border-t align-top">
            <th className="p-2 space-y-1" scope="row">
              <p>{project.name}</p>
              <p className="font-normal">
                <a className="underline" href={`/?project=${project.id}`} onClick={(event) => {
                  if (!canUse()) { event.preventDefault(); return; }
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  openProject(project.id);
                }}>Open {project.code}</a>
                {project.manager ? ` · ${project.manager}` : ""}
              </p>
            </th>
            <td className="p-2"><Status value={project.reportedStatus} /></td>
            <td className="p-2 space-y-1">
              <Status value={project.calculatedStatus} />
              {project.contradiction === "REPORTED_WORSE" && <p className="text-sm">Nothing dated is late; the reported status is more cautious.</p>}
            </td>
            <td className="p-2">{flags.length
              ? <ul className="m-0 list-none space-y-1 p-0">{flags.map((flag) => <li key={flag.key}><strong>{flag.kind}.</strong> {flag.text}</li>)}</ul>
              : <span className="text-slate-500">None</span>}</td>
            <td className="p-2 space-y-1">
              {project.update.on
                ? <><p>{project.update.on}{project.update.daysAgo !== null ? ` (${days(project.update.daysAgo)} ago)` : ""}</p>
                  {project.update.note && <p className="text-sm">{project.update.note}</p>}</>
                : <span className="text-slate-500">No update date</span>}
              {ask && <div className="space-y-1" aria-live="polite">
                {!(request?.state === "DONE" && request.sent) &&
                  <Button className="secondary" aria-label={`Ask for an update on ${project.code}`}
                    disabled={request?.state === "ASKING"} onClick={() => ask(project.id)}>
                    {request?.state === "ASKING" ? "Asking…" : "Ask for an update"}
                  </Button>}
                {request?.state === "DONE" && <p className="text-sm">{request.message}</p>}
                {request?.state === "FAILED" && <p className="text-sm">The request could not be made. Try again.</p>}
              </div>}
            </td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}

/**
 * The app re-checks the account when the window regains focus, and requests
 * are refused while it does. Work started by a click waits for that check
 * instead of stopping, and always uses the newest request function.
 */
function useSettledRequest(request: RequestFn, isCurrent: () => boolean) {
  const live = useRef({ request, isCurrent });
  live.current = { request, isCurrent };
  const settled = useRef(async () => {
    for (let waited = 0; waited < 20_000 && !live.current.isCurrent(); waited += 250)
      await new Promise((resolve) => setTimeout(resolve, 250));
    return live.current.isCurrent();
  }).current;
  return { live, settled };
}

type ImportProgress = { done: number; total: number; imported: number; skipped: number; failed: string[]; warnings: string[]; finished: boolean; stopped: boolean };

function CsvImport({ portfolio, request, isCurrent, onImported }: {
  portfolio: Portfolio;
  request: RequestFn;
  isCurrent: () => boolean;
  onImported: () => void;
}) {
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<PortfolioImportPreview | null>(null);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<ImportProgress | null>(null);
  const ready = preview?.rows.filter((row) => row.state === "READY") ?? [];
  const { live, settled } = useSettledRequest(request, isCurrent);

  const downloadTemplate = async () => {
    setProblem("");
    try {
      if (!(await settled())) throw new Error();
      const raw = await live.current.request<unknown>(`/portfolios/${portfolio.id}/project-import-template`, {}, 1_048_576, undefined, undefined, live.current.isCurrent, 200);
      if (!isObject(raw) || !text(raw.csv, MAX_CSV_CHARACTERS)) throw new Error();
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([raw.csv], { type: "text/csv;charset=utf-8" }));
      link.download = "portfolio-template.csv";
      link.click();
      URL.revokeObjectURL(link.href);
    } catch { setProblem("The template could not be downloaded. Try again."); }
  };
  const choose = async (file: File | undefined) => {
    setPreview(null); setProgress(null); setProblem(""); setCsv(""); setFileName(file?.name ?? "");
    if (!file) return;
    let content: string;
    try { content = await file.text(); } catch { setProblem("The file could not be read."); return; }
    if (!content.trim()) { setProblem("The file is empty."); return; }
    if (content.length > MAX_CSV_CHARACTERS) { setProblem("The file is too large. Keep it under 90,000 characters, about 100 projects."); return; }
    setBusy(true);
    try {
      if (!(await settled())) throw new Error();
      const raw = await live.current.request<unknown>(`/portfolios/${portfolio.id}/project-import-previews`,
        { method: "POST", body: JSON.stringify({ csv: content }) }, 1_048_576, undefined, undefined, live.current.isCurrent, 200);
      const parsed = decodePreview(raw);
      if (!parsed) throw new Error();
      if (parsed.fileError) setProblem(parsed.fileError);
      else { setCsv(content); setPreview(parsed); }
    } catch { setProblem("The file could not be checked. Try again."); }
    finally { setBusy(false); }
  };
  const runImport = async () => {
    if (!preview || !ready.length || busy) return;
    setBusy(true);
    const state: ImportProgress = { done: 0, total: ready.length, imported: 0, skipped: 0, failed: [], warnings: [], finished: false, stopped: false };
    const show = () => setProgress({ ...state, failed: [...state.failed], warnings: [...state.warnings] });
    show();
    for (const row of ready) {
      if (!(await settled())) { state.stopped = true; break; }
      try {
        const raw = await live.current.request<unknown>(`/portfolios/${portfolio.id}/project-imports`,
          { method: "POST", body: JSON.stringify({ csv, line: row.line }) }, 65_536, undefined, undefined, live.current.isCurrent, 201);
        const result = decodeRowResult(raw);
        if (!result) throw new Error();
        if (result.outcome === "IMPORTED") state.imported += 1; else state.skipped += 1;
        for (const warning of result.warnings) state.warnings.push(`${row.code}: ${warning}`);
      } catch { state.failed.push(row.code); }
      state.done += 1;
      show();
    }
    state.finished = true;
    show();
    setBusy(false);
    onImported();
  };

  return <section className="panel space-y-3" aria-labelledby="portfolio-import-heading">
    <h2 id="portfolio-import-heading">Add projects from a CSV file</h2>
    <p>One row per project, into <strong>{portfolio.name}</strong>. The file is taken as the current list of open blockers for each project. Projects already in the workspace are not changed.</p>
    <div className="flex flex-wrap items-center gap-3">
      <Button className="secondary" onClick={() => { void downloadTemplate(); }}>Download CSV template</Button>
      <label className="flex items-center gap-2">
        <span>Tracker file</span>
        <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => { void choose(event.target.files?.[0]); }} />
      </label>
    </div>
    {busy && !progress && <Message>Checking {fileName}…</Message>}
    {problem && <Message error>{problem}</Message>}
    {preview && !progress && <>
      <p><strong>{ready.length}</strong> of {preview.rows.length} rows are ready to import.
        {preview.ignoredColumns.length ? ` Columns not used: ${preview.ignoredColumns.join(", ")}.` : ""}</p>
      {preview.rows.some((row) => row.state !== "READY") && <div className="overflow-x-auto">
        <table className="w-full text-left">
          <caption className="text-left">Rows that will not be imported</caption>
          <thead><tr>{["Row", "Project", "Reason"].map((heading) => <th className="p-2" scope="col" key={heading}>{heading}</th>)}</tr></thead>
          <tbody>{preview.rows.filter((row) => row.state !== "READY").map((row) => <tr key={row.line} className="border-t align-top">
            <td className="p-2">{row.line}</td>
            <td className="p-2">{row.code || "No code"}{row.name ? ` · ${row.name}` : ""}</td>
            <td className="p-2">{row.messages.join(" ")}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <Button className="primary" disabled={!ready.length || busy} onClick={() => { void runImport(); }}>
        Import {ready.length} {ready.length === 1 ? "project" : "projects"}
      </Button>
    </>}
    {progress && <div className="space-y-2" role="status">
      <p>{!progress.finished ? `Importing ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
        : progress.stopped ? `The import stopped after ${progress.done} of ${progress.total} rows because your sign-in could not be confirmed. Choose the file again to import the rest.`
        : "Import finished."}</p>
      {progress.finished && <p><strong>{progress.imported}</strong> imported
        {progress.skipped ? `, ${progress.skipped} already in the workspace` : ""}
        {progress.failed.length ? `, ${progress.failed.length} failed (${progress.failed.join(", ")})` : ""}.</p>}
      {progress.warnings.length > 0 && <ul className="list-disc pl-4">{progress.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
    </div>}
  </section>;
}

export function PortfolioTracker({ scope, portfolios, canImport, request, isCurrent, openProject, onImported }: {
  scope: string;
  portfolios: Portfolio[];
  canImport: boolean;
  request: RequestFn;
  isCurrent: () => boolean;
  openProject: (projectId: string) => void;
  onImported: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const portfolio = portfolios.find((item) => item.id === chosen) ?? portfolios[0];
  const client = useQueryClient();
  const key = ["portfolio-signals", scope, portfolio?.id] as const;
  const [checking, setChecking] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [asked, setAsked] = useState<Record<string, Asked>>({});
  const { live, settled } = useSettledRequest(request, isCurrent);
  const result = useQuery({
    queryKey: key, enabled: Boolean(portfolio), gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!(await settled())) throw new Error("The portfolio view is unavailable.");
      const raw = await live.current.request<unknown>(`/portfolios/${portfolio!.id}/signals`, { signal }, 4_194_304, undefined, undefined, live.current.isCurrent, 200);
      const parsed = decodeSignals(raw);
      if (!parsed) throw new Error("The portfolio view is unavailable.");
      return parsed;
    },
  });
  if (!portfolio) return <section className="panel"><p>No portfolio is shared with this account.</p></section>;
  const signals = result.isSuccess && isCurrent() ? result.data : undefined;
  const checkAgain = async () => {
    if (checking) return;
    setChecking(true); setCheckFailed(false);
    try {
      if (!(await settled())) throw new Error();
      const raw = await live.current.request<unknown>(`/portfolios/${portfolio.id}/signal-checks`, { method: "POST" }, 4_194_304, undefined, undefined, live.current.isCurrent, 200);
      const parsed = decodeSignals(raw);
      if (!parsed) throw new Error();
      client.setQueryData(key, parsed);
    } catch { setCheckFailed(true); }
    finally { setChecking(false); }
  };
  const ask = async (projectId: string) => {
    if (asked[projectId]?.state === "ASKING") return;
    const record = (value: Asked) => setAsked((current) => ({ ...current, [projectId]: value }));
    record({ state: "ASKING" });
    try {
      if (!(await settled())) throw new Error();
      const raw = await live.current.request<unknown>(`/portfolios/${portfolio.id}/update-requests`,
        { method: "POST", body: JSON.stringify({ projectId }) }, 65_536, undefined, undefined, live.current.isCurrent, 200);
      const parsed = decodeUpdateRequest(raw, projectId);
      if (!parsed) throw new Error();
      record({ state: "DONE", sent: parsed.outcome === "REQUESTED", message: parsed.message });
    } catch { record({ state: "FAILED" }); }
  };
  return <div className="space-y-4">
    <section className="panel space-y-3" aria-labelledby="portfolio-signals-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="portfolio-signals-heading">{portfolio.name}</h2>
        <div className="flex flex-wrap items-center gap-3">
          {portfolios.length > 1 && <label className="flex items-center gap-2"><span>Portfolio</span>
            <select value={portfolio.id} onChange={(event) => setChosen(event.target.value)}>
              {portfolios.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>}
          <Button className="secondary" disabled={checking || !signals?.projects.length} onClick={() => { void checkAgain(); }}>
            {checking ? "Checking…" : "Check again"}
          </Button>
        </div>
      </div>
      <p>Which projects have a stale update, something overdue, an old blocker, or a reported status better than their dates support.</p>
      {result.isFetching && !signals && <Message>Loading the portfolio…</Message>}
      {result.isError && <div><Message error>The portfolio view is unavailable.</Message>
        <Button className="secondary" onClick={() => { void result.refetch(); }}>Retry portfolio view</Button></div>}
      {checkFailed && <Message error>The check could not be run. Try again.</Message>}
      {signals && (signals.projects.length
        ? <SignalsTable signals={signals} canUse={isCurrent} openProject={openProject}
            ask={canImport ? (projectId) => { void ask(projectId); } : undefined} asked={asked} />
        : <p>This portfolio has no projects yet.{canImport ? " Add them from a CSV file below." : ""}</p>)}
    </section>
    {canImport && <CsvImport key={portfolio.id} portfolio={portfolio} request={request} isCurrent={isCurrent}
      onImported={() => { onImported(); void result.refetch(); }} />}
  </div>;
}
