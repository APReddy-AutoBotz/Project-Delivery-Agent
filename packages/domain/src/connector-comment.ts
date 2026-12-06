// FR-CON-011: an internal write capability for a single scoped comment action.
export type ConnectorCommentTarget = Readonly<{
  customerId: string;
  projectId: string;
  sourceId: string;
  origin: string;
  externalProjectId: string;
  externalRecordId: string;
}>;

type SourceRevision = string | number;

export type ConnectorCommentBase<Revision extends SourceRevision = string> = Readonly<{
  revision: Revision;
  sourceContentHash: string;
  currentComment: string | null;
}>;

export type ProposedConnectorComment<Revision extends SourceRevision = string> = Readonly<{
  target: ConnectorCommentTarget;
  base: ConnectorCommentBase<Revision>;
  text: string;
}>;

export type ApprovedConnectorComment<Revision extends SourceRevision = string> = Readonly<{
  proposal: ProposedConnectorComment<Revision>;
  approvalId: string;
  decisionId: string;
  marker: string;
  payloadDigest: string;
  expiresAt: string;
}>;

export type PendingConnectorComment<Revision extends SourceRevision = string> = Readonly<{
  approval: ApprovedConnectorComment<Revision>;
  attemptId: string;
}>;

export type ConnectorCommentEffect<Revision extends SourceRevision = string> = Readonly<{
  externalId: string;
  revision: Revision;
}>;

export type ConnectorCommentReconciliation<Revision extends SourceRevision = string> =
  | { state: "VERIFIED"; effect: ConnectorCommentEffect<Revision> }
  | { state: "UNVERIFIED"; reason: "MATCH_NOT_FOUND" | "AMBIGUOUS_MATCH" | "EFFECT_MISMATCH" };

// Callers authorize the target, claim the approved action and check the current
// policy before dispatch. Reconciling a pending attempt only observes effects.
export interface ConnectorCommentWriter<
  Revision extends SourceRevision = string,
  Attempt extends PendingConnectorComment<Revision> = PendingConnectorComment<Revision>,
> {
  proposeWrite(proposal: ProposedConnectorComment<Revision>): Promise<ConnectorCommentBase<Revision>>;
  executeWrite(attempt: Attempt): Promise<ConnectorCommentEffect<Revision>>;
  reconcileWrite(attempt: Attempt): Promise<ConnectorCommentReconciliation<Revision>>;
}

export function sameConnectorCommentTarget(left: ConnectorCommentTarget, right: ConnectorCommentTarget): boolean {
  return left.customerId === right.customerId && left.projectId === right.projectId && left.sourceId === right.sourceId && left.origin === right.origin &&
    left.externalProjectId === right.externalProjectId && left.externalRecordId === right.externalRecordId;
}
