import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import type { JiraCommentReview } from "@pdaa/domain";
import { Button, Message, TextField } from "./components.js";
import type { RequestFn } from "./request-types.js";
import { useExpiryClock } from "./use-expiry-clock.js";
import { decodeJiraCommentReview, jiraCommentDecisionReasonLabels } from "./project-update-invitation-decoder.js";

export function JiraCommentReviewPanel({ projectId, request, isCurrent }: {
  projectId: string; request: RequestFn; isCurrent: () => boolean;
}) {
  const [issueKey, setIssueKey] = useState("");
  const [factType, setFactType] = useState<JiraCommentReview["factType"]>("project.status");
  const [includeReplyDate, setIncludeReplyDate] = useState(false);
  const [decisionReason, setDecisionReason] = useState("");
  const path = `/projects/${projectId}/jira-comment-review`;
  const review = useMutation({
    mutationFn: async () => {
      if (!isCurrent()) return null;
      const target = { issueKey: issueKey.trim().toUpperCase(), factType };
      const raw = await request<unknown>(`${path}?${new URLSearchParams(target)}`, undefined, 65536,
        undefined, undefined, isCurrent);
      if (raw === null) return null;
      const comparison = decodeJiraCommentReview(raw);
      if (!comparison || comparison.issueKey !== target.issueKey || comparison.factType !== target.factType)
        throw new Error("Jira review did not match the requested issue and fact");
      return comparison;
    },
  });
  const save = useMutation({
    mutationFn: async (decision: "APPROVED" | "REJECTED") => {
      const current = review.data;
      if (!current || !isCurrent() || Date.parse(current.expiresAt) <= Date.now())
        throw new Error("Jira review expired");
      const { issueKey, factType, comparisonDigest } = current;
      const editedComment = decision === "APPROVED" && includeReplyDate ? current.datedComment : undefined;
      const reason = decisionReason || undefined;
      const raw = await request<unknown>(path, {
        method: "POST", body: JSON.stringify({ issueKey, factType, comparisonDigest, decision,
          ...(editedComment && { editedCommentDigest: editedComment.payloadDigest }), ...(reason && { reason }) }),
      }, 65536, undefined, undefined, isCurrent);
      const decided = decodeJiraCommentReview(raw);
      if (decided?.comparisonDigest !== comparisonDigest || decided.decision?.choice !== decision ||
          decided.decision.reason !== reason ||
          decided.proposedComment !== (editedComment?.text ?? current.proposedComment))
        throw new Error("Jira decision did not match the reviewed comparison");
      return decided;
    },
  });
  const comparison = save.data ?? review.data;
  const deadline = comparison ? Date.parse(comparison.expiresAt) : Number.NaN;
  const expires = useExpiryClock([deadline]);
  const visible = comparison && deadline > expires;
  const busy = review.isPending || save.isPending;
  if (!isCurrent()) return null;
  return <section className="panel" aria-label="Jira comment review">
    <h2>Jira comment review</h2>
    <form onSubmit={(event) => {
      event.preventDefault();
      save.reset();
      setIncludeReplyDate(false);
      setDecisionReason("");
      review.mutate();
    }}>
      <TextField label="Jira issue key" value={issueKey} required maxLength={128} disabled={busy}
        onChange={(event) => { setIssueKey(event.target.value); review.reset(); save.reset(); }} />
      <label>Confirmed fact
        <select value={factType} disabled={busy} onChange={(event) => {
          setFactType(event.target.value === "project.forecast" ? "project.forecast" : "project.status");
          review.reset();
          save.reset();
        }}>
          <option value="project.status">Project status</option>
          <option value="project.forecast">Forecast finish</option>
        </select>
      </label>
      <Button type="submit" disabled={busy || !issueKey.trim()}>Load review</Button>
    </form>
    {review.isError && <Message error>Could not load the Jira review.</Message>}
    {review.isSuccess && !review.data && <Message>No review is available for this issue and confirmed fact.</Message>}
    {comparison && !visible && <Message>The review has expired. Load a new review to check for newer evidence.</Message>}
    {visible && <div>
      <h3><a className="underline" href={`${comparison.origin}/browse/${encodeURIComponent(comparison.issueKey)}`}
        target="_blank" rel="noopener noreferrer">{comparison.issueKey}</a> · {comparison.origin}</h3>
      <p>Locally synced Jira status <strong>{comparison.currentStatus}</strong> · Revision <time dateTime={comparison.sourceRevision}>
        {comparison.sourceRevision}
      </time></p>
      <p>The project update workflow proposed this comment because {comparison.confirmedBy} confirmed the
        {comparison.factType === "project.status" ? " project status" : " forecast finish"} from the owner’s reply.</p>
      <p>Proposed comment</p>
      {comparison.datedComment && <label>
        <input type="checkbox" checked={includeReplyDate} disabled={busy || save.isError}
          onChange={(event) => setIncludeReplyDate(event.target.checked)} />
        Include the owner’s reply date
      </label>}
      <blockquote className="whitespace-pre-wrap">
        {(includeReplyDate ? comparison.datedComment?.text : undefined) ?? comparison.proposedComment}
      </blockquote>
      <details>
        <summary>Source reply and evidence references</summary>
        <dl>
          <dt>Update request</dt><dd>{comparison.requestId}</dd>
          <dt>Owner reply</dt><dd>{comparison.responseId}</dd>
          <dt>Fact confirmation</dt><dd>{comparison.confirmationId}</dd>
          <dt>Evidence</dt><dd>{comparison.evidenceId}</dd>
        </dl>
      </details>
      <p>Material change requiring project manager approval. Required approver <strong>{comparison.approver}</strong> · Expires {comparison.expiresAt}</p>
      <p>The proposed action adds one comment and leaves the Jira status and fields as they are.
        Shadow mode records the decision here. Posting to Jira is disabled.</p>
      {comparison.decision
        ? <><p>Recorded {comparison.decision.choice.toLowerCase()} · {comparison.decision.decidedAt}</p>
          {comparison.decision.reason && <p>Decision reason · {jiraCommentDecisionReasonLabels[comparison.decision.reason]}</p>}</>
        : <><label>Decision reason (optional)
          <select value={decisionReason} disabled={busy || save.isError} onChange={(event) => setDecisionReason(event.target.value)}>
            <option value="">Choose a reason</option>
            {Object.entries(jiraCommentDecisionReasonLabels).map(([reason, label]) =>
              <option key={reason} value={reason}>{label}</option>)}
          </select>
        </label>
        <Button className="primary" disabled={busy || save.isError} onClick={() => save.mutate("APPROVED")}>
          Approve in shadow mode
        </Button>
        <Button disabled={busy || save.isError} onClick={() => save.mutate("REJECTED")}>Reject</Button></>}
      {save.isError && <Message error>Could not record the decision. Load the review again before deciding.</Message>}
    </div>}
  </section>;
}
