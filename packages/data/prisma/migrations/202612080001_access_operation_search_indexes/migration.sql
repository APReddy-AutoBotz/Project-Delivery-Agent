-- Keep both indexes and their build deadlines inside the migration transaction.
SELECT pg_catalog.set_config('lock_timeout', '2s', true),
       pg_catalog.set_config('statement_timeout', '20s', true);

CREATE INDEX "AuditEvent_access_operation_page_idx"
  ON public."AuditEvent" ("customerId", event COLLATE "C", "occurredAt" DESC, id DESC)
  WHERE event COLLATE "C" IN ('access.granted', 'access.revoked');

-- Never put the unbounded actor text directly into the B-tree. The search
-- rechecks exact, case-sensitive equality after looking up the digest.
CREATE INDEX "AuditEvent_access_operation_actor_page_idx"
  ON public."AuditEvent" ("customerId", event COLLATE "C", (pg_catalog.md5(actor) COLLATE "C"), "occurredAt" DESC, id DESC)
  WHERE event COLLATE "C" IN ('access.granted', 'access.revoked');
