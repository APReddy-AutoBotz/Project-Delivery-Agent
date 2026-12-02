import assert from "node:assert/strict";

// Carry forward only the verified sign-in event. Keep the earlier projection
// as the reference for every other field and row.
export function verifySignInAudit(before, after, response, customerId, subject) {
  assert.equal(response.status(), 204);
  const correlationId = response.headers()["x-request-id"];
  assert.match(correlationId, /^[a-f0-9-]{36}$/);
  const matches = after.AuditEvent.filter((row) => row.correlationId === correlationId);
  assert.equal(matches.length, 1);
  const { id, occurredAt, ...event } = matches[0];
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert(Number.isFinite(Date.parse(occurredAt)));
  assert.deepEqual(event, {
    customerId,
    actor: subject,
    event: "auth.oidc.verified",
    correlationId,
    detail: { actorKind: "human" },
  });
  assert.deepEqual({
    ...after,
    AuditEvent: after.AuditEvent.filter((row) => row.id !== id),
  }, before);
  return after;
}
