import { z } from "zod";
import {
  canonicalDateSchema,
  canonicalKeySchema,
  canonicalProjectCreateSchema,
  emptyCanonicalDates,
  type CanonicalProjectCreate,
} from "./canonical-project.js";

// Pilot track, day 4: a portfolio tracker exported as CSV, one row per
// project. Parsing is pure. The API turns each ready row into the existing
// project-creation, fact-statement and health-assessment calls.

export const PORTFOLIO_CSV_COLUMNS = [
  "Project code",
  "Project name",
  "Description",
  "Reported status",
  "Project manager",
  "Project manager email",
  "Planned end date",
  "Forecast end date",
  "Next milestone",
  "Next milestone due date",
  "Open blocker",
  "Blocker raised date",
  "Last update date",
  "Last update note",
] as const;
export type PortfolioCsvColumn = (typeof PORTFOLIO_CSV_COLUMNS)[number];
export const PORTFOLIO_CSV_REQUIRED_COLUMNS: readonly PortfolioCsvColumn[] = [
  "Project code",
  "Project name",
  "Reported status",
];
export const PORTFOLIO_CSV_MAX_ROWS = 100;
// The JSON request limit is 100 kB; leave room for the envelope.
export const PORTFOLIO_CSV_MAX_CHARACTERS = 90_000;
/** A project's last update is called stale after this many days. */
export const PORTFOLIO_STALE_UPDATE_DAYS = 14;
/** Default age, in days, after which an open blocker is called aged. */
export const PORTFOLIO_BLOCKER_AGE_DAYS = 14;
export const PORTFOLIO_STATUS_UPDATE_FACT = "project.status_update";
export const PORTFOLIO_DELIVERY_MILESTONE_KEY = "DELIVERY";
export const PORTFOLIO_NEXT_MILESTONE_KEY = "NEXT";
export const PORTFOLIO_BLOCKER_KEY = "BLOCKER";

export class PortfolioCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PortfolioCsvError";
  }
}

const day = 86_400_000;
const utcDay = (date: string) => Date.parse(date + "T00:00:00.000Z");
export const daysBetween = (from: string, to: string) =>
  Math.round((utcDay(to) - utcDay(from)) / day);
export const addDays = (date: string, days: number) =>
  new Date(utcDay(date) + days * day).toISOString().slice(0, 10);

function parseGrid(input: string): string[][] {
  const text = input.replace(/^\uFEFF/u, "");
  const firstLine = text.split(/\r?\n/u, 1)[0] ?? "";
  const delimiter =
    !firstLine.includes(",") && firstLine.includes(";") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
    started = false;
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"' && !started && cell === "") {
      quoted = true;
      started = true;
    } else if (char === delimiter) endCell();
    else if (char === "\n") endRow();
    else if (char === "\r") {
      if (text[index + 1] === "\n") index += 1;
      endRow();
    } else {
      cell += char;
      started = true;
    }
  }
  if (quoted) throw new PortfolioCsvError("A quoted value is not closed.");
  if (cell !== "" || row.length) endRow();
  return rows.filter((cells) => cells.some((value) => value.trim() !== ""));
}

const months: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};
/** Only unambiguous dates: 2027-01-05, 2027/01/05, 05-Jan-2027, 5 Jan 2027. */
export function parsePortfolioDate(value: string): string | null {
  const text = value.trim();
  let candidate: string | null = null;
  let match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/u.exec(text);
  if (match)
    candidate = `${match[1]}-${match[2]!.padStart(2, "0")}-${match[3]!.padStart(2, "0")}`;
  match = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{4})$/u.exec(text);
  if (match && months[match[2]!.toLowerCase()])
    candidate = `${match[3]}-${months[match[2]!.toLowerCase()]}-${match[1]!.padStart(2, "0")}`;
  return candidate && canonicalDateSchema.safeParse(candidate).success
    ? candidate
    : null;
}

const statuses: Record<string, "GREEN" | "AMBER" | "RED" | "UNKNOWN"> = {
  green: "GREEN", g: "GREEN", "on track": "GREEN",
  amber: "AMBER", a: "AMBER", yellow: "AMBER", "at risk": "AMBER",
  red: "RED", r: "RED", "off track": "RED", delayed: "RED",
  unknown: "UNKNOWN", "": "UNKNOWN",
};
const closedStatuses = new Set([
  "complete", "completed", "closed", "done", "cancelled", "canceled",
]);
// eslint-disable-next-line no-control-regex -- imported labels must not carry control characters.
const control = /[\u0000-\u001f\u007f]/u;
const clean = (value: string) => value.replace(/\s+/gu, " ").trim();

export type PortfolioCsvPlan = {
  project: CanonicalProjectCreate;
  lastUpdate: { on: string; note: string } | null;
  blockerRaisedOn: string | null;
  /** The row as written, kept as the original statement behind each fact. */
  statement: string;
};
export type PortfolioCsvRow = {
  line: number;
  code: string;
  name: string;
  state: "READY" | "INVALID" | "SKIPPED";
  messages: string[];
  plan: PortfolioCsvPlan | null;
};
export type PortfolioCsvParse = {
  rows: PortfolioCsvRow[];
  ignoredColumns: string[];
};

/**
 * Read a portfolio CSV. File-level problems throw PortfolioCsvError; row-level
 * problems are reported on the row so the rest of the file can still be used.
 */
export function parsePortfolioCsv(
  csv: string,
  options: {
    portfolioId: string;
    today: string;
    /**
     * Known people, as lower-case email address to the account ID they sign in
     * with. A project manager whose email is listed is stored by that account
     * ID, so the person can be sent an update request and open it.
     */
    people?: ReadonlyMap<string, string>;
  },
): PortfolioCsvParse {
  if (typeof csv !== "string" || !csv.trim())
    throw new PortfolioCsvError("The file is empty.");
  if (csv.length > PORTFOLIO_CSV_MAX_CHARACTERS)
    throw new PortfolioCsvError("The file is too large. Keep it under 90,000 characters.");
  if (/[\0\p{Surrogate}]/u.test(csv))
    throw new PortfolioCsvError("The file is not plain UTF-8 text. Save it as CSV UTF-8.");
  if (!canonicalDateSchema.safeParse(options.today).success)
    throw new PortfolioCsvError("Today's date is unavailable.");
  const grid = parseGrid(csv);
  const header = (grid[0] ?? []).map((value) => clean(value));
  const columnOf = new Map<PortfolioCsvColumn, number>();
  const ignoredColumns: string[] = [];
  header.forEach((name, index) => {
    const column = PORTFOLIO_CSV_COLUMNS.find(
      (candidate) => candidate.toLowerCase() === name.toLowerCase(),
    );
    if (!column) {
      if (name) ignoredColumns.push(name.slice(0, 80));
    } else if (columnOf.has(column))
      throw new PortfolioCsvError(`The column "${column}" appears twice.`);
    else columnOf.set(column, index);
  });
  const missing = PORTFOLIO_CSV_REQUIRED_COLUMNS.filter(
    (column) => !columnOf.has(column),
  );
  if (missing.length)
    throw new PortfolioCsvError(
      `The first row must name these columns: ${missing.join(", ")}.`,
    );
  const body = grid.slice(1);
  if (!body.length) throw new PortfolioCsvError("The file has no project rows.");
  if (body.length > PORTFOLIO_CSV_MAX_ROWS)
    throw new PortfolioCsvError(
      `The file has ${body.length} project rows. Import at most ${PORTFOLIO_CSV_MAX_ROWS} at a time.`,
    );
  const seen = new Set<string>();
  const rows = body.map((cells, index): PortfolioCsvRow => {
    const line = index + 2;
    const read = (column: PortfolioCsvColumn) => {
      const position = columnOf.get(column);
      return position === undefined ? "" : clean(cells[position] ?? "");
    };
    const messages: string[] = [];
    const code = read("Project code");
    const name = read("Project name");
    const row = (state: PortfolioCsvRow["state"], plan: PortfolioCsvPlan | null = null) => ({
      line, code: code.slice(0, 48), name: name.slice(0, 160), state, messages, plan,
    });
    const statusText = read("Reported status").toLowerCase();
    if (closedStatuses.has(statusText)) {
      messages.push("Closed projects are not imported.");
      return row("SKIPPED");
    }
    if (!canonicalKeySchema.safeParse(code).success)
      messages.push("Project code must be 1 to 48 letters, digits, dots, dashes or underscores, starting with a letter or digit.");
    else if (seen.has(code.toLowerCase()))
      messages.push("This project code appears earlier in the file.");
    seen.add(code.toLowerCase());
    if (!name || name.length > 160 || control.test(name))
      messages.push("Project name is required, up to 160 characters.");
    const reportedStatus = statuses[statusText];
    if (!reportedStatus)
      messages.push("Reported status must be Green, Amber, Red or Unknown.");
    const date = (column: PortfolioCsvColumn, notAfterToday = false) => {
      const text = read(column);
      if (!text) return null;
      const parsed = parsePortfolioDate(text);
      if (!parsed) {
        messages.push(`${column} must be a date such as 2027-01-31 or 31-Jan-2027.`);
        return null;
      }
      if (notAfterToday && parsed > options.today) {
        messages.push(`${column} cannot be in the future.`);
        return null;
      }
      return parsed;
    };
    const plannedEnd = date("Planned end date");
    const forecastEnd = date("Forecast end date");
    const milestoneName = read("Next milestone");
    const milestoneDue = date("Next milestone due date");
    if (milestoneName && (milestoneName.length > 160 || control.test(milestoneName)))
      messages.push("Next milestone must be up to 160 characters.");
    if (milestoneName && !read("Next milestone due date"))
      messages.push("Next milestone due date is required when Next milestone is filled.");
    if (!milestoneName && read("Next milestone due date"))
      messages.push("Next milestone is required when Next milestone due date is filled.");
    const blocker = read("Open blocker");
    const blockerRaisedOn = date("Blocker raised date", true);
    if (blocker.length > 2000 || control.test(blocker))
      messages.push("Open blocker must be up to 2,000 characters.");
    if (!blocker && read("Blocker raised date"))
      messages.push("Open blocker is required when Blocker raised date is filled.");
    const lastUpdateOn = date("Last update date", true);
    const note = read("Last update note");
    if (note.length > 2000 || control.test(note))
      messages.push("Last update note must be up to 2,000 characters.");
    if (note && !read("Last update date"))
      messages.push("Last update date is required when Last update note is filled.");
    const description = read("Description");
    if (description.length > 4000)
      messages.push("Description must be up to 4,000 characters.");
    const manager = read("Project manager");
    const email = read("Project manager email");
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))
      messages.push("Project manager email is not an email address.");
    if (manager.length > 160 || email.length > 200 || control.test(manager))
      messages.push("Project manager must be up to 160 characters and the email up to 200.");
    if (messages.length || !reportedStatus) return row("INVALID");

    const subject = options.people?.get(email.toLowerCase()) ?? (email || manager);
    const person = subject
      ? { subject, displayName: manager || email }
      : null;
    const milestones: CanonicalProjectCreate["milestones"] = [];
    if (plannedEnd || forecastEnd)
      milestones.push({
        key: PORTFOLIO_DELIVERY_MILESTONE_KEY,
        name: "Project delivery",
        state: "OPEN",
        dates: { ...emptyCanonicalDates(), plannedEnd, forecastEnd },
      });
    if (milestoneName)
      milestones.push({
        key: PORTFOLIO_NEXT_MILESTONE_KEY,
        name: milestoneName,
        state: "OPEN",
        dates: { ...emptyCanonicalDates(), plannedEnd: milestoneDue },
      });
    const project = canonicalProjectCreateSchema.safeParse({
      portfolioId: options.portfolioId,
      programmeId: null,
      code,
      name,
      description,
      reportedStatus,
      dates: { ...emptyCanonicalDates(), plannedEnd, forecastEnd },
      responsibilities: person
        ? [
            { role: "PROJECT_MANAGER", ...person },
            { role: "RESPONSIBLE_OWNER", ...person },
          ]
        : [],
      sprints: [],
      milestones,
      workItems: [],
      requiredWorkItems: [],
      raidItems: blocker
        ? [
            {
              key: PORTFOLIO_BLOCKER_KEY,
              kind: "ISSUE",
              title: blocker.length > 160 ? blocker.slice(0, 157) + "..." : blocker,
              description: blocker,
              state: "OPEN",
              ownerSubject: null,
            },
          ]
        : [],
      sourceMappings: [],
      idempotencyKey: "portfolio-csv:" + code,
    });
    if (!project.success) {
      messages.push("This row has a value the workspace cannot store. Check for unusual characters.");
      return row("INVALID");
    }
    const statement = PORTFOLIO_CSV_COLUMNS.map((column) => [column, read(column)] as const)
      .filter(([, value]) => value)
      .map(([column, value]) => `${column}: ${value}`)
      .join("; ")
      .slice(0, 8000);
    return row("READY", {
      project: project.data,
      lastUpdate: lastUpdateOn ? { on: lastUpdateOn, note } : null,
      blockerRaisedOn: blocker ? blockerRaisedOn : null,
      statement: `Portfolio CSV row ${line}. ${statement}`,
    });
  });
  return { rows, ignoredColumns };
}

const quote = (value: string) =>
  /[",\r\n]/u.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;

/**
 * The template with 20 sample projects. Dates are placed around `today`, so
 * the sample always shows the same mix of current, stale, overdue and
 * contradicting projects.
 */
export function portfolioCsvSample(today: string): string {
  const at = (offset: number | null) => (offset === null ? "" : addDays(today, offset));
  // code, name, status, manager, planned end, forecast end, milestone, due,
  // blocker, raised, last update, note (offsets are days from today)
  const projects: [string, string, string, string, number | null, number | null, string, number | null, string, number | null, number | null, string][] = [
    ["CRM-01", "CRM rollout for retail client", "Green", "Asha Menon", 45, 45, "UAT sign-off", 12, "", null, -3, "UAT scripts approved; on plan."],
    ["PAY-02", "Payments gateway upgrade", "Green", "Rahul Verma", 30, 30, "Security review", -9, "", null, -4, "Security review still open."],
    ["DWH-03", "Data warehouse migration", "Amber", "Meera Iyer", 60, 75, "Historical load", 20, "Source system access pending", -24, -5, "Waiting on access from client IT."],
    ["MOB-04", "Mobile app release 3", "Green", "Karthik Rao", -12, null, "", null, "", null, -30, "Final testing in progress."],
    ["ERP-05", "ERP finance module", "Red", "Sunita Shah", 20, 48, "Cutover rehearsal", -6, "Vendor licence not issued", -31, -2, "Escalated to vendor account manager."],
    ["HRM-06", "HR onboarding portal", "Green", "Vikram Nair", 90, 90, "Design approval", 15, "", null, -1, "Designs with client for approval."],
    ["API-07", "Partner API platform", "Green", "Divya Pillai", 25, 25, "Load test", 6, "Test environment unstable", -19, -6, "Load test planned for next week."],
    ["SEC-08", "Identity and access review", "Amber", "Arjun Das", 15, 22, "Role mapping", 4, "", null, -21, "Role mapping half complete."],
    ["BI-09", "Sales reporting dashboards", "Green", "Neha Kapoor", 40, 40, "Pilot with sales team", 10, "", null, -2, "Pilot users identified."],
    ["CLD-10", "Cloud landing zone", "Green", "Imran Sheikh", 70, 70, "Network design", -15, "", null, -18, "Network design under review."],
    ["WEB-11", "Customer website redesign", "Amber", "Pooja Reddy", 35, 50, "Content freeze", 8, "Brand assets delayed by agency", -10, -3, "New assets promised this week."],
    ["INT-12", "Warehouse system integration", "Green", "Sanjay Gupta", 55, 55, "Interface build", 18, "", null, -7, "Two of five interfaces built."],
    ["QA-13", "Test automation framework", "Green", "Lakshmi Krishnan", 28, 28, "Regression suite", 9, "", null, -40, "Framework chosen."],
    ["SUP-14", "Support desk transition", "Red", "Nikhil Joshi", -5, 14, "Knowledge transfer", -5, "Outgoing vendor not sharing runbooks", -27, -1, "Escalated to client sponsor."],
    ["DOC-15", "Document management rollout", "Green", "Farah Khan", 80, 80, "Taxonomy sign-off", 25, "", null, -4, "Taxonomy workshop held."],
    ["NET-16", "Branch network refresh", "Amber", "Rohit Bansal", 42, 60, "Site surveys", 3, "", null, -9, "Seven of twelve surveys done."],
    ["AI-17", "Invoice extraction pilot", "Green", "Ananya Bose", 33, 33, "Accuracy review", 11, "", null, -5, "Accuracy at target on sample set."],
    ["LEG-18", "Legacy billing retirement", "Green", "Manoj Pandey", 21, 21, "Data archive", -3, "Archive storage not approved", -16, -8, "Awaiting storage approval."],
    ["TRN-19", "Training platform launch", "Unknown", "Kavya Menon", 65, null, "Course upload", 30, "", null, null, ""],
    ["OPS-20", "Monitoring and alerting setup", "Green", "Deepak Arora", 18, 18, "Alert rules", 5, "", null, -2, "Alert rules drafted."],
  ];
  const lines = projects.map(([code, name, status, manager, planned, forecast, milestone, due, blocker, raised, updated, note]) =>
    [
      code, name, "", status, manager,
      manager.toLowerCase().replace(" ", ".") + "@example.com",
      at(planned), at(forecast), milestone, at(due), blocker, at(raised), at(updated), note,
    ].map(quote).join(","),
  );
  return [PORTFOLIO_CSV_COLUMNS.join(","), ...lines].join("\r\n") + "\r\n";
}

// ---- Wire contracts -------------------------------------------------------

const csvText = z.string().min(1).max(PORTFOLIO_CSV_MAX_CHARACTERS);
export const portfolioImportTemplateSchema = z.strictObject({ csv: csvText });
export const portfolioImportPreviewRequestSchema = z.strictObject({ csv: csvText });
export const portfolioImportRowRequestSchema = z.strictObject({
  csv: csvText,
  line: z.number().int().min(2).max(PORTFOLIO_CSV_MAX_ROWS + 1),
});
const message = z.string().max(400);
export const portfolioImportPreviewSchema = z.strictObject({
  today: canonicalDateSchema,
  /** A problem with the file as a whole; when set, there are no rows. */
  fileError: z.string().max(400).nullable(),
  ignoredColumns: z.array(z.string().max(80)).max(64),
  rows: z
    .array(
      z.strictObject({
        line: z.number().int().min(2),
        code: z.string().max(48),
        name: z.string().max(160),
        state: z.enum(["READY", "INVALID", "SKIPPED", "EXISTS"]),
        messages: z.array(message).max(20),
      }),
    )
    .max(PORTFOLIO_CSV_MAX_ROWS),
});
export type PortfolioImportPreview = z.infer<typeof portfolioImportPreviewSchema>;
export const portfolioImportRowResultSchema = z.strictObject({
  line: z.number().int().min(2),
  code: z.string().max(48),
  outcome: z.enum(["IMPORTED", "EXISTS"]),
  projectId: z.uuid().nullable(),
  warnings: z.array(message).max(10),
});
export type PortfolioImportRowResult = z.infer<typeof portfolioImportRowResultSchema>;

// Pilot track, day 5: a PMO administrator asks a project's owner for an update.
export const portfolioUpdateRequestSchema = z.strictObject({ projectId: z.uuid() });
export const portfolioUpdateRequestResultSchema = z.strictObject({
  projectId: z.uuid(),
  /**
   * REQUESTED: a request is open and its email goes out. SHADOW: a request is
   * open but email is held back by shadow mode. The others say why nothing was
   * asked.
   */
  outcome: z.enum([
    "REQUESTED",
    "SHADOW",
    "SWITCHED_OFF",
    "NO_OWNER",
    "OWNER_HAS_NO_MAILBOX",
    "OWNER_HAS_NO_ACCESS",
    "TOO_SOON",
  ]),
  /** Written for the person who pressed the button; names no address or account ID. */
  message,
});
export type PortfolioUpdateRequestResult = z.infer<typeof portfolioUpdateRequestResultSchema>;

const rag = z.enum(["GREEN", "AMBER", "RED", "UNKNOWN"]);
export const portfolioSignalsSchema = z.strictObject({
  today: canonicalDateSchema,
  staleAfterDays: z.number().int().min(1),
  truncated: z.boolean(),
  projects: z
    .array(
      z.strictObject({
        id: z.uuid(),
        code: z.string().max(48),
        name: z.string().max(160),
        manager: z.string().max(160).nullable(),
        reportedStatus: rag,
        /** NOT_CHECKED until a delivery check has been run and can be read. */
        calculatedStatus: z.enum(["GREEN", "AMBER", "RED", "UNKNOWN", "NOT_CHECKED"]),
        assessedOn: canonicalDateSchema.nullable(),
        /**
         * How the reported status compares with the status calculated from
         * dated records. REPORTED_BETTER is the one that needs attention.
         */
        contradiction: z.enum(["NONE", "REPORTED_BETTER", "REPORTED_WORSE"]),
        overdue: z
          .array(
            z.strictObject({
              name: z.string().max(160),
              dueOn: canonicalDateSchema.nullable(),
              daysOverdue: z.number().int().min(0),
            }),
          )
          .max(150),
        agedBlockers: z
          .array(
            z.strictObject({
              title: z.string().max(160),
              openedOn: canonicalDateSchema,
              ageDays: z.number().int().min(0),
            }),
          )
          .max(50),
        openBlockers: z.number().int().min(0),
        update: z.strictObject({
          state: z.enum(["CURRENT", "STALE", "NONE"]),
          on: canonicalDateSchema.nullable(),
          daysAgo: z.number().int().min(0).nullable(),
          note: z.string().max(2000).nullable(),
        }),
      }),
    )
    .max(PORTFOLIO_CSV_MAX_ROWS),
});
export type PortfolioSignals = z.infer<typeof portfolioSignalsSchema>;
export type PortfolioProjectSignal = PortfolioSignals["projects"][number];

const parameter = z.object({ name: z.string(), value: z.unknown() });
const assessedResult = z.object({
  assessedAt: z.string(),
  calculated: z.object({ status: rag }),
  contradiction: z.unknown().optional(),
  objectiveSignals: z
    .array(
      z.object({
        kind: z.string(),
        targetType: z.string(),
        targetKey: z.string(),
        state: z.string(),
        rule: z.object({ parameters: z.array(parameter) }),
        sourceFacts: z.array(z.object({ field: z.string(), value: z.unknown() })),
      }),
    )
    .default([]),
  blockerAge: z
    .object({
      assessments: z
        .array(
          z.object({
            targetKey: z.string(),
            sourceDate: z.string(),
            ageDays: z.number(),
            status: z.string(),
          }),
        )
        .default([]),
    })
    .optional(),
});

const severity: Record<string, number> = { GREEN: 0, AMBER: 1, RED: 2 };

/** Turn one project's stored records into the row the portfolio view shows. */
export function buildPortfolioProjectSignal(input: {
  today: string;
  project: {
    id: string;
    code: string;
    name: string;
    reportedStatus: "GREEN" | "AMBER" | "RED" | "UNKNOWN";
    manager: string | null;
    milestones: { key: string; name: string }[];
    workItems: { key: string; title: string }[];
    raidItems: { key: string; title: string; state: string }[];
  };
  /** The `result` of the latest health assessment, if one can be read. */
  assessment: unknown;
  lastUpdate: { on: string; note: string | null } | null;
}): PortfolioProjectSignal {
  const { project, today } = input;
  const parsed = assessedResult.safeParse(input.assessment);
  const result = parsed.success ? parsed.data : null;
  const nameOf = (type: string, key: string) =>
    (type === "MILESTONE"
      ? project.milestones.find((item) => item.key === key)?.name
      : project.workItems.find((item) => item.key === key)?.title) ?? key;
  const overdue = (result?.objectiveSignals ?? [])
    .filter((signal) => signal.state === "ACTIVE" && signal.kind.startsWith("OVERDUE_"))
    .map((signal) => {
      const days = signal.rule.parameters.find((item) => item.name === "daysOverdue")?.value;
      const due = signal.sourceFacts.find((item) => item.field === "selectedDueDate")?.value;
      return {
        name: nameOf(signal.targetType, signal.targetKey).slice(0, 160),
        dueOn: typeof due === "string" && canonicalDateSchema.safeParse(due).success ? due : null,
        daysOverdue: typeof days === "number" && days >= 0 ? Math.round(days) : 0,
      };
    });
  const agedBlockers = (result?.blockerAge?.assessments ?? [])
    .filter((item) => item.status === "AGED" && canonicalDateSchema.safeParse(item.sourceDate).success)
    .map((item) => ({
      title: (project.raidItems.find((raid) => raid.key === item.targetKey)?.title ?? item.targetKey).slice(0, 160),
      openedOn: item.sourceDate,
      ageDays: Math.max(0, Math.round(item.ageDays)),
    }));
  const daysAgo = input.lastUpdate
    ? Math.max(0, daysBetween(input.lastUpdate.on, today))
    : null;
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    manager: project.manager,
    reportedStatus: project.reportedStatus,
    calculatedStatus: result?.calculated.status ?? "NOT_CHECKED",
    assessedOn: result ? result.assessedAt.slice(0, 10) : null,
    contradiction:
      !result?.contradiction || !(project.reportedStatus in severity) ||
      !(result.calculated.status in severity)
        ? "NONE"
        : severity[project.reportedStatus]! < severity[result.calculated.status]!
          ? "REPORTED_BETTER"
          : "REPORTED_WORSE",
    overdue,
    agedBlockers,
    openBlockers: project.raidItems.filter(
      (raid) => raid.state === "OPEN" || raid.state === "IN_PROGRESS",
    ).length,
    update: {
      state:
        daysAgo === null
          ? "NONE"
          : daysAgo > PORTFOLIO_STALE_UPDATE_DAYS
            ? "STALE"
            : "CURRENT",
      on: input.lastUpdate?.on ?? null,
      daysAgo,
      note: input.lastUpdate?.note ? input.lastUpdate.note.slice(0, 2000) : null,
    },
  };
}

/** How many flags a project carries; the portfolio view lists the most first. */
export const portfolioSignalWeight = (signal: PortfolioProjectSignal) =>
  (signal.contradiction === "REPORTED_BETTER" ? 4 : 0) +
  (signal.overdue.length ? 2 : 0) +
  (signal.agedBlockers.length ? 2 : 0) +
  (signal.update.state === "STALE" ? 1 : 0);
