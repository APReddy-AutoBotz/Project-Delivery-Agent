import {
  ProjectUpdateError,
  type Actor,
  type AuthorityRepository,
  type CanonicalProjectRepository,
  type PortfolioUpdateRequestResult,
  type ProjectUpdatePolicyChange,
  type ProjectUpdatePolicyView,
  type ProjectUpdateRepository,
} from "@pdaa/domain";

// Pilot track, day 5: "Ask for an update" on the portfolio view.
// Nothing here stores data of its own. The request, its email and the reply
// all go through the existing update-request code, so its checks (the owner's
// access, shadow mode, the issuance gate, the approved mailboxes) apply
// unchanged. This only prepares what that code needs: a reporting policy whose
// window makes an update due now, and a rule that a confirmed reply is trusted.

/** The two facts an owner's reply can be read for. */
export const UPDATE_REQUEST_FACTS = [
  { factType: "project.status", label: "Current status" },
  { factType: "project.forecast", label: "Forecast finish date" },
] as const;
/** How long a confirmed update counts as current, unless someone asks sooner. */
export const UPDATE_REQUEST_WINDOW_SECONDS = 7 * 24 * 3600;
/** A request cannot be asked for within this long of the last update or import. */
const MINIMUM_WINDOW_SECONDS = 60;
const POLICY_EFFECTIVE_AT = "2000-01-01T00:00:00.000Z";
// A confirmed reply stays the project's last known word until a newer one
// replaces it. The reporting window, not this, decides when an update is due.
const CONFIRMED_REPLY_VALIDITY_MS = 10 * 365 * 24 * 3_600_000;

export type UpdateRequestDependencies = {
  canonical: Pick<CanonicalProjectRepository, "detail">;
  authority: Pick<AuthorityRepository, "appendPolicy">;
  updates: Pick<ProjectUpdateRepository, "policy" | "setPolicy" | "assess" | "activateEngagement">;
};
export type UpdateRequestSettings = {
  /** False when the mail, time-zone or invitation settings are missing. */
  configured: boolean;
  /** True when shadow mode holds update-request email back. */
  shadowed: boolean;
  /** The time zone a new reporting policy is created in. */
  timeZone: string | null;
  hasMailbox(subject: string): boolean;
};

function fits(policy: ProjectUpdatePolicyView, owner: string) {
  return (
    policy.responsibleSubject === owner &&
    policy.scheduledScanEnabled &&
    (policy.emailStages ?? []).includes("REQUEST") &&
    UPDATE_REQUEST_FACTS.every(({ factType }) =>
      policy.requiredFacts.some((fact) => fact.factType === factType),
    )
  );
}

/**
 * Open an update request to the project's responsible owner. Asking again while
 * a request is open changes nothing and sends no second email.
 */
export async function askForProjectUpdate(
  deps: UpdateRequestDependencies,
  settings: UpdateRequestSettings,
  actor: Actor,
  projectId: string,
  correlationId: string,
): Promise<PortfolioUpdateRequestResult> {
  const result = (outcome: PortfolioUpdateRequestResult["outcome"], message: string) => ({
    projectId,
    outcome,
    message,
  });
  if (!settings.configured || !settings.timeZone)
    return result("SWITCHED_OFF", "Update requests are not switched on for this workspace.");
  const detail = await deps.canonical.detail(actor, projectId);
  const owner = detail.responsibilities.find((item) => item.role === "RESPONSIBLE_OWNER");
  if (!owner)
    return result("NO_OWNER", "This project has no project manager to ask. Add one, then ask again.");
  const name = owner.displayName.slice(0, 120);
  if (!settings.hasMailbox(owner.subject))
    return result(
      "OWNER_HAS_NO_MAILBOX",
      `${name} is not in the people list, so there is no mailbox to send to.`,
    );

  // A reply the reviewer confirms is recorded as a statement. Trust such a
  // statement for these two facts, so a confirmed reply satisfies the request.
  // A project that already has its own rule keeps it.
  for (const { factType } of UPDATE_REQUEST_FACTS)
    await deps.authority
      .appendPolicy(
        actor,
        {
          projectId,
          factType,
          expectedRevision: 0,
          idempotencyKey: "update-request-" + factType.slice("project.".length),
          effectiveAt: POLICY_EFFECTIVE_AT,
          definition: {
            tiers: [
              {
                selectors: [
                  {
                    sourceType: "human_statement",
                    instanceId: null,
                    requiredApproval: "NOT_REQUIRED",
                    validity: { basis: "observedAt", durationMs: CONFIRMED_REPLY_VALIDITY_MS },
                  },
                ],
              },
            ],
            conflictBehavior: "RETAIN_CONFLICT",
          },
        },
        { correlationId },
      )
      .catch(() => undefined);

  const change = (
    previous: ProjectUpdatePolicyView | null,
    freshnessWindowSeconds: number,
  ): ProjectUpdatePolicyChange => ({
    expectedRevision: previous?.revision ?? 0,
    freshnessWindowSeconds,
    timeZone: previous?.timeZone ?? settings.timeZone!,
    requiredFacts: [...UPDATE_REQUEST_FACTS],
    responsibleSubject: owner.subject,
    scheduledScanEnabled: true,
    reminderBusinessDayOffsets: [],
    escalationAfterBusinessDays: 0,
    escalationRecipientSubject: null,
    leadEscalation: null,
    emailStages: ["REQUEST"],
    quietHoursStartLocal: previous?.quietHoursStartLocal ?? null,
    quietHoursEndLocal: previous?.quietHoursEndLocal ?? null,
  });
  try {
    let policy = await deps.updates.policy(actor, projectId);
    if (!policy || !fits(policy, owner.subject))
      policy = await deps.updates.setPolicy(
        actor,
        projectId,
        change(policy, policy?.freshnessWindowSeconds ?? UPDATE_REQUEST_WINDOW_SECONDS),
        correlationId,
      );
    const assessment = await deps.updates.assess(actor, projectId, correlationId);
    if (assessment.freshness.state !== "STALE") {
      // An update is due only once the reporting window has passed. The person
      // asking wants one now, so the window becomes the time since the last
      // update (or since the project was added).
      const sinceSeconds = Math.floor(assessment.freshness.ageMilliseconds / 1000) - 1;
      if (sinceSeconds < MINIMUM_WINDOW_SECONDS)
        return result(
          "TOO_SOON",
          "This project was added or updated less than a minute ago. Ask again in a minute.",
        );
      policy = await deps.updates.setPolicy(
        actor,
        projectId,
        change(policy, Math.min(sinceSeconds, UPDATE_REQUEST_WINDOW_SECONDS)),
        correlationId,
      );
    }
    const engagement = await deps.updates.activateEngagement(
      actor,
      projectId,
      policy.revision,
      correlationId,
    );
    if (!engagement)
      return result("TOO_SOON", "The status and forecast are already up to date, so there is nothing to ask for.");
    if (engagement.mode === "SHADOW" || settings.shadowed)
      return result(
        "SHADOW",
        `An update request for ${name} is recorded, but email is in shadow mode, so nothing is sent.`,
      );
    return result(
      "REQUESTED",
      `${name} has been asked for an update. The email goes out within a few minutes, on a working day.`,
    );
  } catch (error) {
    // The owner holds the responsibility but no access grant that lets them open the request.
    if (error instanceof ProjectUpdateError && error.code === "DENIED")
      return result(
        "OWNER_HAS_NO_ACCESS",
        `${name} has no access to this project yet. Grant it on the Platform & access page, then ask again.`,
      );
    throw error;
  }
}
