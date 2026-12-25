import { describe, expect, it } from "vitest";
import {
  CanonicalProjectError,
  PORTFOLIO_CSV_COLUMNS,
  PortfolioCsvError,
  addDays,
  buildPortfolioProjectSignal,
  parsePortfolioCsv,
  parsePortfolioDate,
  portfolioCsvSample,
  portfolioImportPreviewSchema,
  portfolioSignalsSchema,
  type Actor,
} from "../packages/domain/dist/index.js";
import {
  importPortfolioRow,
  readPortfolioSignals,
  type PortfolioTrackerDependencies,
} from "../apps/api/src/portfolio-tracker-controller.js";

// Pilot track, day 4: portfolio tracker CSV import and the portfolio view.
const portfolioId = "20000000-0000-4000-8000-000000000001";
const today = "2026-12-24";
const options = { portfolioId, today };
const header = PORTFOLIO_CSV_COLUMNS.join(",");
const one = (cells: Partial<Record<(typeof PORTFOLIO_CSV_COLUMNS)[number], string>>) =>
  header + "\n" + PORTFOLIO_CSV_COLUMNS.map((column) => cells[column] ?? "").join(",") + "\n";

describe("portfolio CSV", () => {
  it("reads every row of the template sample as ready", () => {
    const { rows, ignoredColumns } = parsePortfolioCsv(portfolioCsvSample(today), options);
    expect(rows).toHaveLength(20);
    expect(rows.every((row) => row.state === "READY" && row.plan)).toBe(true);
    expect(ignoredColumns).toEqual([]);
    expect(new Set(rows.map((row) => row.code)).size).toBe(20);
  });

  it("turns a row into a project with a delivery milestone, a next milestone and a blocker", () => {
    const { rows } = parsePortfolioCsv(one({
      "Project code": "DWH-03", "Project name": "Data warehouse", "Reported status": "amber",
      "Project manager": "Meera Iyer", "Project manager email": "meera@example.com",
      "Planned end date": "2027-02-22", "Forecast end date": "09-Mar-2027",
      "Next milestone": "Historical load", "Next milestone due date": "2027/01/13",
      "Open blocker": "Source access pending", "Blocker raised date": "2026-11-30",
      "Last update date": "2026-12-19", "Last update note": "Waiting on access",
    }), options);
    const plan = rows[0]!.plan!;
    expect(rows[0]!.state).toBe("READY");
    expect(plan.project).toMatchObject({
      portfolioId, code: "DWH-03", reportedStatus: "AMBER", idempotencyKey: "portfolio-csv:DWH-03",
      dates: { plannedEnd: "2027-02-22", forecastEnd: "2027-03-09" },
    });
    expect(plan.project.milestones.map(({ key, name, dates }) => [key, name, dates.plannedEnd, dates.forecastEnd])).toEqual([
      ["DELIVERY", "Project delivery", "2027-02-22", "2027-03-09"],
      ["NEXT", "Historical load", "2027-01-13", null],
    ]);
    expect(plan.project.raidItems).toMatchObject([{ key: "BLOCKER", kind: "ISSUE", state: "OPEN", title: "Source access pending" }]);
    expect(plan.project.responsibilities.map((item) => [item.role, item.subject, item.displayName])).toEqual([
      ["PROJECT_MANAGER", "meera@example.com", "Meera Iyer"],
      ["RESPONSIBLE_OWNER", "meera@example.com", "Meera Iyer"],
    ]);
    expect(plan.lastUpdate).toEqual({ on: "2026-12-19", note: "Waiting on access" });
    expect(plan.blockerRaisedOn).toBe("2026-11-30");
    expect(plan.statement).toContain("Portfolio CSV row 2.");
  });

  it("accepts quoted values, a byte-order mark, semicolons and extra columns", () => {
    const csv = "\uFEFFProject code;Project name;Reported status;Budget\r\nA-1;\"Name; with \"\"quotes\"\"\";Green;100\r\n\r\n";
    const { rows, ignoredColumns } = parsePortfolioCsv(csv, options);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ line: 2, state: "READY", name: 'Name; with "quotes"' });
    expect(ignoredColumns).toEqual(["Budget"]);
  });

  it("reports row problems without stopping the file", () => {
    const csv = [
      "Project code,Project name,Reported status,Planned end date,Next milestone,Last update date,Open blocker,Blocker raised date",
      "X 1,,Purple,31/12/2026,UAT,2030-01-01,,2026-12-01",
      "OK-1,Finished,Closed,,,,,",
      "OK-2,Fine,Green,,,,,",
      "ok-2,Duplicate,Red,,,,,",
    ].join("\n");
    const { rows } = parsePortfolioCsv(csv, options);
    expect(rows.map((row) => row.state)).toEqual(["INVALID", "SKIPPED", "READY", "INVALID"]);
    expect(rows[0]!.messages).toHaveLength(7);
    expect(rows[0]!.plan).toBeNull();
    expect(rows[3]!.messages).toEqual(["This project code appears earlier in the file."]);
  });

  it("rejects a file it cannot use", () => {
    expect(() => parsePortfolioCsv("", options)).toThrow(PortfolioCsvError);
    expect(() => parsePortfolioCsv("Name,Status\nA,Green\n", options)).toThrow(/Project code, Project name, Reported status/u);
    expect(() => parsePortfolioCsv(header + "\n", options)).toThrow(/no project rows/u);
    expect(() => parsePortfolioCsv(header + "\n" + "A,\"open\n", options)).toThrow(/not closed/u);
    expect(() => parsePortfolioCsv("Project code,Project code,Project name,Reported status\nA,A,B,Green\n", options)).toThrow(/twice/u);
    const many = header + "\n" + Array.from({ length: 101 }, (_, index) => `P-${index},Name,Green` + ",".repeat(11)).join("\n");
    expect(() => parsePortfolioCsv(many, options)).toThrow(/at most 100/u);
  });

  it("reads only unambiguous dates", () => {
    expect(parsePortfolioDate("2027-01-05")).toBe("2027-01-05");
    expect(parsePortfolioDate("5 Jan 2027")).toBe("2027-01-05");
    expect(parsePortfolioDate("05-January-2027")).toBe("2027-01-05");
    expect(parsePortfolioDate("05/01/2027")).toBeNull();
    expect(parsePortfolioDate("2027-02-30")).toBeNull();
    expect(addDays("2026-12-24", 14)).toBe("2027-01-07");
  });
});

const project = {
  id: "30000000-0000-4000-8000-0000000000aa", code: "PAY-02", name: "Payments", reportedStatus: "GREEN" as const,
  manager: "Rahul Verma",
  milestones: [{ key: "NEXT", name: "Security review" }], workItems: [],
  raidItems: [{ key: "BLOCKER", title: "Vendor licence", state: "OPEN" }],
};
const assessment = (calculated: string, contradiction: boolean) => ({
  assessedAt: "2026-12-24T10:00:00.000Z",
  calculated: { status: calculated },
  ...(contradiction ? { contradiction: { kind: "REPORTED_CALCULATED_MISMATCH" } } : {}),
  objectiveSignals: [
    { kind: "OVERDUE_MILESTONE", targetType: "MILESTONE", targetKey: "NEXT", state: "ACTIVE",
      rule: { parameters: [{ name: "daysOverdue", value: 9 }] },
      sourceFacts: [{ field: "selectedDueDate", value: "2026-12-15" }] },
    { kind: "OVERDUE_MILESTONE", targetType: "MILESTONE", targetKey: "DELIVERY", state: "CLEAR",
      rule: { parameters: [] }, sourceFacts: [] },
  ],
  blockerAge: { assessments: [
    { targetKey: "BLOCKER", sourceDate: "2026-11-23", ageDays: 31, status: "AGED" },
    { targetKey: "OTHER", sourceDate: "2026-12-20", ageDays: 4, status: "WITHIN_THRESHOLD" },
  ] },
});

describe("portfolio project signal", () => {
  it("names overdue milestones, old blockers and a status better than the dates", () => {
    const signal = buildPortfolioProjectSignal({ today, project, assessment: assessment("RED", true), lastUpdate: { on: "2026-12-01", note: "Review open" } });
    expect(signal).toMatchObject({
      calculatedStatus: "RED", assessedOn: "2026-12-24", contradiction: "REPORTED_BETTER", openBlockers: 1,
      overdue: [{ name: "Security review", dueOn: "2026-12-15", daysOverdue: 9 }],
      agedBlockers: [{ title: "Vendor licence", openedOn: "2026-11-23", ageDays: 31 }],
      update: { state: "STALE", on: "2026-12-01", daysAgo: 23, note: "Review open" },
    });
  });

  it("does not flag a status that is more cautious than the dates", () => {
    const signal = buildPortfolioProjectSignal({ today, project: { ...project, reportedStatus: "AMBER" }, assessment: assessment("GREEN", true), lastUpdate: { on: "2026-12-10", note: null } });
    expect(signal.contradiction).toBe("REPORTED_WORSE");
    expect(signal.update).toMatchObject({ state: "CURRENT", daysAgo: 14 });
  });

  it("shows a project that was never checked without inventing a status", () => {
    const signal = buildPortfolioProjectSignal({ today, project, assessment: null, lastUpdate: null });
    expect(signal).toMatchObject({ calculatedStatus: "NOT_CHECKED", assessedOn: null, contradiction: "NONE", overdue: [], agedBlockers: [], update: { state: "NONE", on: null, daysAgo: null } });
  });
});

const actor: Actor = { subject: "pmo", roles: ["pmo_admin"], customerId: "10000000-0000-4000-8000-000000000001" };
function fakes(overrides: Partial<{ createProject: () => Promise<{ id: string }>; create: () => Promise<never>; retention: unknown }> = {}) {
  const calls: string[] = [];
  const projectId = "30000000-0000-4000-8000-0000000000bb";
  const deps = {
    projects: { listProjects: async () => [
      { id: projectId, portfolioId, code: "PAY-02", name: "Payments", description: "", reportedStatus: "GREEN" },
      { id: "30000000-0000-4000-8000-0000000000cc", portfolioId, code: "AAA-01", name: "Quiet", description: "", reportedStatus: "GREEN" },
      { id: "30000000-0000-4000-8000-0000000000dd", portfolioId: "20000000-0000-4000-8000-000000000002", code: "ZZZ-99", name: "Elsewhere", description: "", reportedStatus: "RED" },
    ] },
    canonical: {
      setup: async () => ({ truncated: false, portfolios: [] }),
      createProject: overrides.createProject ?? (async () => { calls.push("project"); return { id: projectId }; }),
      detail: async (_actor: Actor, id: string) => ({
        raidItems: id === projectId ? [{ id: "40000000-0000-4000-8000-0000000000EE", key: "BLOCKER", title: "Vendor licence", state: "OPEN" }] : [],
        milestones: [{ key: "NEXT", name: "Security review" }], workItems: [],
        responsibilities: [{ role: "PROJECT_MANAGER", displayName: "Rahul Verma" }],
      }),
    },
    facts: {
      appendHumanStatement: async (_actor: Actor, request: { factType: string; effectiveAt: string }) => { calls.push("fact:" + request.factType + "@" + request.effectiveAt.slice(0, 10)); return {}; },
      getHistory: async (_actor: Actor, request: { projectId: string }) => request.projectId === projectId
        ? { entries: [{ visibility: "available", content: { effectiveAt: "2026-12-01T00:00:00.000Z", value: { type: "text", value: "Review open" } } }], next: null }
        : null,
    },
    authority: { appendPolicy: async (_actor: Actor, request: { factType: string }) => { calls.push("policy:" + request.factType); return {}; } },
    health: {
      create: overrides.create ?? (async () => { calls.push("assess"); return {}; }),
      latest: async (_actor: Actor, id: string) => (id === projectId ? { result: assessment("RED", true) } : null),
      retention: async () => ("retention" in overrides ? overrides.retention : null),
      setRetention: async () => { calls.push("retention"); return {}; },
      blockerAgeThresholdPolicy: async () => null,
      setBlockerAgeThresholdPolicy: async () => { calls.push("threshold"); return {}; },
    },
  } as unknown as PortfolioTrackerDependencies;
  return { deps, calls, projectId };
}
const readyRow = () => {
  const row = parsePortfolioCsv(one({
    "Project code": "PAY-02", "Project name": "Payments", "Reported status": "Green",
    "Open blocker": "Vendor licence", "Blocker raised date": "2026-11-23", "Last update date": "2026-12-01",
  }), options).rows[0]!;
  return { line: row.line, plan: row.plan! };
};

describe("portfolio import", () => {
  it("creates the project, states what the file says, and runs the delivery check", async () => {
    const { deps, calls, projectId } = fakes();
    const result = await importPortfolioRow(deps, actor, readyRow(), "c-1");
    expect(result).toEqual({ line: 2, code: "PAY-02", outcome: "IMPORTED", projectId, warnings: [] });
    const blocker = "raid_item.40000000-0000-4000-8000-0000000000ee";
    expect(calls.map((call) => call.replace(/@\d{4}-\d{2}-\d{2}$/u, (date) => (date === "@2026-12-01" || date === "@2026-11-23" ? date : "@today")))).toEqual([
      "project",
      "fact:project.status_update@2026-12-01",
      "policy:project.open_blocker_inventory_complete",
      "fact:project.open_blocker_inventory_complete@today",
      `policy:${blocker}.blocks_delivery`,
      `fact:${blocker}.blocks_delivery@today`,
      `policy:${blocker}.opened_at`,
      `fact:${blocker}.opened_at@2026-11-23`,
      "retention",
      "threshold",
      "assess",
    ]);
  });

  it("leaves an existing project unchanged", async () => {
    const { deps, calls } = fakes({ createProject: async () => { throw new CanonicalProjectError("CONFLICT"); } });
    expect(await importPortfolioRow(deps, actor, readyRow(), "c-1")).toEqual({ line: 2, code: "PAY-02", outcome: "EXISTS", projectId: null, warnings: [] });
    expect(calls).toEqual([]);
  });

  it("reports a step that failed instead of losing the project", async () => {
    const { deps } = fakes({ create: async () => { throw new Error("down"); }, retention: {} });
    const result = await importPortfolioRow(deps, actor, readyRow(), "c-1");
    expect(result.outcome).toBe("IMPORTED");
    expect(result.warnings).toEqual(["The delivery check could not be run. Use Check again on the portfolio view."]);
  });
});

describe("portfolio view", () => {
  it("lists one portfolio's projects with the flagged ones first", async () => {
    const { deps, calls } = fakes();
    const view = await readPortfolioSignals(deps, actor, portfolioId, null);
    expect(portfolioSignalsSchema.safeParse(view).success).toBe(true);
    expect(view.projects.map((item) => item.code)).toEqual(["PAY-02", "AAA-01"]);
    expect(view.projects[0]).toMatchObject({ manager: "Rahul Verma", contradiction: "REPORTED_BETTER", update: { on: "2026-12-01", note: "Review open" } });
    expect(view.projects[1]).toMatchObject({ calculatedStatus: "NOT_CHECKED", update: { state: "NONE" } });
    expect(calls).toEqual([]);
  });

  it("runs the delivery check for every project when asked to check again", async () => {
    const { deps, calls } = fakes({ retention: {} });
    await readPortfolioSignals(deps, actor, portfolioId, { correlationId: "c-2" });
    expect(calls.filter((call) => call === "assess")).toHaveLength(2);
  });

  it("keeps the preview response within its contract", () => {
    expect(portfolioImportPreviewSchema.safeParse({ today, fileError: null, ignoredColumns: [], rows: [{ line: 2, code: "A", name: "B", state: "EXISTS", messages: [] }] }).success).toBe(true);
  });
});
