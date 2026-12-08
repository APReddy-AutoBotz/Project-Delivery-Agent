-- FR-ADM-008 / FR-AUD-007 / NFR-PRV-004. Keep shorter installed deadlines.
CREATE OR REPLACE FUNCTION public.guard_health_assessment_mutation()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF session_user='pdaa_worker' AND current_user<>session_user THEN
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  -- Only the table owner, including the policy trigger, can shorten a
  -- deadline. Content, audit links and all other fields stay immutable.
  IF TG_OP='UPDATE' AND current_user::regrole::oid=(SELECT relowner FROM pg_class WHERE oid=TG_RELID) THEN
    IF TG_RELID='public."HealthAssessment"'::regclass THEN
      IF NEW."contentExpiresAt"<=OLD."contentExpiresAt" AND NEW."auditExpiresAt"<=OLD."auditExpiresAt"
        AND (to_jsonb(NEW)-ARRAY['contentExpiresAt','auditExpiresAt'])=(to_jsonb(OLD)-ARRAY['contentExpiresAt','auditExpiresAt']) THEN
        RETURN NEW;
      END IF;
    ELSIF TG_RELID='public."HealthAssessmentCommandReceipt"'::regclass THEN
      IF NEW."expiresAt"<=OLD."expiresAt" AND (to_jsonb(NEW)-'expiresAt')=(to_jsonb(OLD)-'expiresAt') THEN
        RETURN NEW;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'Health assessment history is append-only';
END $$;
REVOKE ALL ON FUNCTION public.guard_health_assessment_mutation() FROM PUBLIC;

CREATE FUNCTION public.shorten_health_retention_deadlines(
  target_customer uuid, before_birth timestamptz, content_hours integer, audit_hours integer, receipt_hours integer
) RETURNS void
LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
  UPDATE public."HealthAssessment" a
  SET "contentExpiresAt"=LEAST(a."contentExpiresAt",a."assessedAt"+make_interval(hours=>content_hours)),
      "auditExpiresAt"=LEAST(a."auditExpiresAt",a."assessedAt"+make_interval(hours=>audit_hours))
  WHERE a."customerId"=target_customer AND a."assessedAt"<before_birth
    AND (a."contentExpiresAt">a."assessedAt"+make_interval(hours=>content_hours)
      OR a."auditExpiresAt">a."assessedAt"+make_interval(hours=>audit_hours));

  UPDATE public."HealthAssessmentCommandReceipt" r
  SET "expiresAt"=r."createdAt"+make_interval(hours=>receipt_hours)
  WHERE r."customerId"=target_customer AND r."createdAt"<before_birth
    AND r."expiresAt">r."createdAt"+make_interval(hours=>receipt_hours);
$$;
REVOKE ALL ON FUNCTION public.shorten_health_retention_deadlines(uuid,timestamptz,integer,integer,integer) FROM PUBLIC;

CREATE FUNCTION public.apply_health_retention_policy_deadlines() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM public.shorten_health_retention_deadlines(NEW."customerId",'infinity'::timestamptz,
    LEAST(OLD."contentRetentionHours",NEW."contentRetentionHours"),
    LEAST(OLD."auditRetentionHours",NEW."auditRetentionHours"),
    LEAST(OLD."idempotencyRetentionHours",NEW."idempotencyRetentionHours"));
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.apply_health_retention_policy_deadlines() FROM PUBLIC;

CREATE TRIGGER "HealthAssessmentRetentionPolicy_deadlines"
  AFTER UPDATE OF "contentRetentionHours","auditRetentionHours","idempotencyRetentionHours"
  ON public."HealthAssessmentRetentionPolicy"
  FOR EACH ROW
  WHEN ((OLD."contentRetentionHours",OLD."auditRetentionHours",OLD."idempotencyRetentionHours")
    IS DISTINCT FROM (NEW."contentRetentionHours",NEW."auditRetentionHours",NEW."idempotencyRetentionHours"))
  EXECUTE FUNCTION public.apply_health_retention_policy_deadlines();

-- On upgrade, preserve the current cap and recover earlier caps that still
-- have reviewed ledger metadata. Older records have no precise ordering
-- within one recorded millisecond, so only use changes strictly after birth.
DO $legacy_health_retention$
DECLARE
  policy record;
BEGIN
  FOR policy IN
    SELECT "customerId","contentRetentionHours" AS content,"auditRetentionHours" AS audit,
      "idempotencyRetentionHours" AS receipt FROM public."HealthAssessmentRetentionPolicy"
  LOOP
    PERFORM public.shorten_health_retention_deadlines(policy."customerId",'infinity'::timestamptz,
      policy.content,policy.audit,policy.receipt);
  END LOOP;

  FOR policy IN
    WITH history AS MATERIALIZED (
      SELECT e."customerId",e."occurredAt" AT TIME ZONE 'UTC' AS "occurredAt",
        CASE WHEN jsonb_typeof(e.detail->'contentRetentionHours')='number'
          AND e.detail->>'contentRetentionHours' ~ '^[1-9][0-9]{0,4}$'
          THEN (e.detail->>'contentRetentionHours')::integer END AS content,
        CASE WHEN jsonb_typeof(e.detail->'auditRetentionHours')='number'
          AND e.detail->>'auditRetentionHours' ~ '^[1-9][0-9]{0,4}$'
          THEN (e.detail->>'auditRetentionHours')::integer END AS audit,
        CASE WHEN jsonb_typeof(e.detail->'idempotencyRetentionHours')='number'
          AND e.detail->>'idempotencyRetentionHours' ~ '^[1-9][0-9]{0,4}$'
          THEN (e.detail->>'idempotencyRetentionHours')::integer END AS receipt
      FROM public."AuditEvent" e
      WHERE e.event='health.assessment.retention.changed'
        AND (e."occurredAt" AT TIME ZONE 'UTC')<=clock_timestamp()
    )
    SELECT * FROM history WHERE content<=audit AND audit<=receipt AND receipt<=87600
  LOOP
    PERFORM public.shorten_health_retention_deadlines(policy."customerId",policy."occurredAt",
      policy.content,policy.audit,policy.receipt);
  END LOOP;
END $legacy_health_retention$;
