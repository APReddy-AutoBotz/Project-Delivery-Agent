import assert from "node:assert/strict";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function validateSignInAudit(row) {
  assert.deepEqual(Object.keys(row).sort(), ["actor", "correlationId", "customerId", "detail", "event", "id", "occurredAt"]);
  for (const key of ["id", "correlationId", "customerId"]) assert.match(row[key], uuid);
  assert(typeof row.actor === "string" && row.actor.length > 0);
  assert.equal(row.event, "auth.oidc.verified");
  assert.deepEqual(row.detail, { actorKind: "human" });
  assert.equal(new Date(row.occurredAt).toISOString(), row.occurredAt);
  return row;
}

// Preserve the earlier projection as the reference for every other row.
export function verifySignInAudit(before, after, response, customerId, subject) {
  assert.equal(response.status(), 204);
  const correlationId = response.headers()["x-request-id"];
  assert.match(correlationId, uuid);
  const matches = after.AuditEvent.filter((row) => row.correlationId === correlationId);
  assert.equal(matches.length, 1);
  const { aiExpiresAt, ...receipt } = matches[0];
  assert.equal(aiExpiresAt, null);
  const row = validateSignInAudit(receipt);
  assert.equal(row.customerId, customerId);
  assert.equal(row.actor, subject);
  assert.deepEqual({
    ...after,
    AuditEvent: after.AuditEvent.filter((item) => item.id !== row.id),
  }, before);
  return row;
}

export function includeSignInAuditInBackup(beforeRemapping, verifiedRow) {
  const row = validateSignInAudit(verifiedRow);
  assert.equal(beforeRemapping.Customer.length, 1);
  assert.equal(beforeRemapping.Customer[0].id, row.customerId);
  assert(!beforeRemapping.AuditEvent.some((item) =>
    item.id === row.id || item.correlationId === row.correlationId));
  return {
    ...beforeRemapping,
    AuditEvent: [...beforeRemapping.AuditEvent, { ...row, aiExpiresAt: null }].sort((a, b) => a.id.localeCompare(b.id)),
  };
}
