import type { AtlasLeadershipAnswer, ProjectLeadershipAnswer } from "@pdaa/domain";
import { z } from "zod";

export type LeadershipDraft = (available: readonly string[]) => Promise<unknown>;
export type LeadershipView = "project" | "atlas";
export type LeadershipAnswer = ProjectLeadershipAnswer | AtlasLeadershipAnswer;

const draftSchema = z.strictObject({ order: z.array(z.string().max(96)).max(24) });

export function wantsLeadershipStream(accept: string | undefined) {
  return accept?.trim().toLowerCase() === "text/event-stream";
}

export function leadershipClaims(view: LeadershipView, answer: LeadershipAnswer) {
  const claims: { slot: string; claim: { claimText: string; evidenceIds: string[] } }[] = [];
  const add = (slot: string, claim?: { claimText: string; evidenceIds: string[] } | null) => {
    if (claim) claims.push({ slot, claim });
  };
  if (view === "project") {
    const project = answer as ProjectLeadershipAnswer;
    if (project.state === "ANSWERED") {
      add("schedule", project.scheduleClaim);
      if (project.cause === "HUMAN_CONFIRMED") add("delay-cause", project.delayCause.claim);
      else add("delay-clarification", project.delayClarificationClaim);
      add("update-freshness", project.updateClaim);
    } else if (project.state === "COMPARISON") {
      for (const claim of project.comparisonClaims) add("comparison " + claim.field, claim);
    }
  } else {
    const atlas = answer as AtlasLeadershipAnswer;
    for (const claim of atlas.receiptClaims ?? []) add(claim.kind, claim);
    for (const claim of atlas.detailClaims ?? []) add(claim.kind, claim);
    add("jira-blocker", atlas.jiraBlocker?.claim);
    add("update-freshness", atlas.updateClaim);
    add("delay-clarification", atlas.delayClarificationClaim);
    for (const claim of atlas.comparisonClaims ?? []) add("comparison " + claim.field, claim);
  }
  return claims;
}

export function validateLeadershipDraft(value: unknown, available: readonly string[]) {
  const draft = draftSchema.safeParse(value);
  if (!draft.success) return undefined;
  const { order } = draft.data;
  const allowed = new Set(available);
  return order.length === available.length && new Set(order).size === order.length && order.every(slot => allowed.has(slot))
    ? order : undefined;
}

export function formatLeadershipStream(view: LeadershipView, answer: LeadershipAnswer, order: string[] | undefined) {
  const claims = leadershipClaims(view, answer);
  const validOrder = validateLeadershipDraft({ order }, claims.map(({ slot }) => slot));
  const bySlot = new Map(claims.map(entry => [entry.slot, entry]));
  const ordered = validOrder ? validOrder.map(slot => bySlot.get(slot)!) : claims;
  const events = ordered.map(entry => `event: claim\ndata: ${JSON.stringify(entry)}\n\n`).join("");
  return events + `event: answer\ndata: ${JSON.stringify(answer)}\n\n`;
}
