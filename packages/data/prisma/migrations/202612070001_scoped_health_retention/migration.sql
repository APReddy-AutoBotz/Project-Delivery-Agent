-- FR-ADM-008 / FR-AUD-007 / NFR-PRV-004. One customer and one audit per changed batch.
CREATE FUNCTION public.purge_expired_health_retention(target_customer uuid, job_id text)
RETURNS TABLE(
  redacted_count integer,
  purged_assessment_count integer,
  purged_receipt_count integer,
  purged_policy_audit_count integer,
  purged_threshold_audit_count integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE
  policy public."HealthAssessmentRetentionPolicy"%ROWTYPE;
  cutoff timestamptz;
  item record;
  correlation_id text := 'health-retention:' || job_id;
BEGIN
  IF session_user <> 'pdaa_worker' THEN
    RAISE EXCEPTION 'Health retention worker role required' USING ERRCODE='42501';
  END IF;
  IF target_customer IS NULL OR job_id IS NULL OR job_id !~ '^[1-9][0-9]{0,18}$' THEN
    RAISE EXCEPTION 'Invalid health retention job' USING ERRCODE='22023';
  END IF;

  -- Stabilize the policy through its pointer update and the assessment/receipt
  -- batches. LEAST ignores the NULL policy-derived deadline when no policy exists.
  SELECT * INTO policy FROM public."HealthAssessmentRetentionPolicy" p
    WHERE p."customerId"=target_customer FOR UPDATE;
  cutoff := date_trunc('milliseconds', clock_timestamp());
  redacted_count := 0;
  purged_assessment_count := 0;
  purged_policy_audit_count := 0;

  FOR item IN
    SELECT a.id,a."projectId" FROM public."HealthAssessment" a
    WHERE a."customerId"=target_customer AND a."redactedAt" IS NULL
      AND LEAST(a."contentExpiresAt",
        a."assessedAt"+make_interval(hours=>policy."contentRetentionHours"))<=cutoff
    ORDER BY a."contentExpiresAt",a.id
    LIMIT 500 FOR UPDATE OF a SKIP LOCKED
  LOOP
    UPDATE public."HealthAssessment" SET input=NULL,result=NULL,"redactedAt"=cutoff
      WHERE id=item.id AND "customerId"=target_customer;
    INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),target_customer,'health_assessment_retention_worker',
        'health.assessment.redacted',correlation_id,jsonb_build_object(
          'actorKind','worker','jobId',job_id,'healthAssessmentId',item.id::text,
          'projectId',item."projectId"::text,'redactedAt',cutoff),cutoff);
    redacted_count := redacted_count + 1;
  END LOOP;

  FOR item IN
    SELECT a.id FROM public."HealthAssessment" a
    WHERE a."customerId"=target_customer
      AND LEAST(a."auditExpiresAt",
        a."assessedAt"+make_interval(hours=>policy."auditRetentionHours"))<=cutoff
    ORDER BY a."auditExpiresAt",a.id
    LIMIT 500 FOR UPDATE OF a SKIP LOCKED
  LOOP
    DELETE FROM public."AuditEvent" e
      WHERE e."customerId"=target_customer
        AND e.event IN ('health.assessment.created','health.assessment.redacted')
        AND e.detail->>'healthAssessmentId'=item.id::text;
    DELETE FROM public."HealthAssessment" WHERE id=item.id AND "customerId"=target_customer;
    purged_assessment_count := purged_assessment_count + 1;
  END LOOP;

  -- An event's own captured window controls policy audit expiry.
  FOR item IN
    SELECT e.id FROM public."AuditEvent" e
    WHERE e."customerId"=target_customer AND e.event='health.assessment.retention.changed'
      AND CASE
        WHEN jsonb_typeof(e.detail->'auditRetentionHours')='number'
          AND e.detail->>'auditRetentionHours' ~ '^[0-9]{1,5}$'
        THEN (e.detail->>'auditRetentionHours')::integer BETWEEN 1 AND 87600
          AND e."occurredAt" + make_interval(hours=>(e.detail->>'auditRetentionHours')::integer)<=cutoff
        ELSE false
      END
    ORDER BY e."occurredAt",e.id
    LIMIT 500 FOR UPDATE OF e SKIP LOCKED
  LOOP
    UPDATE public."HealthAssessmentRetentionPolicy" SET "auditEventId"=NULL
      WHERE "customerId"=target_customer AND "auditEventId"=item.id;
    DELETE FROM public."AuditEvent" WHERE "customerId"=target_customer AND id=item.id;
    purged_policy_audit_count := purged_policy_audit_count + 1;
  END LOOP;

  WITH expired AS (
    SELECT r."projectId",r."commandKeyHash"
    FROM public."HealthAssessmentCommandReceipt" r
    WHERE r."customerId"=target_customer
      AND LEAST(r."expiresAt",r."createdAt"+make_interval(hours=>policy."idempotencyRetentionHours"))<=cutoff
    ORDER BY r."expiresAt",r."commandKeyHash",r."projectId"
    LIMIT 1000 FOR UPDATE OF r SKIP LOCKED
  )
  DELETE FROM public."HealthAssessmentCommandReceipt" r USING expired e
    WHERE r."customerId"=target_customer AND r."projectId"=e."projectId"
      AND r."commandKeyHash"=e."commandKeyHash";
  GET DIAGNOSTICS purged_receipt_count = ROW_COUNT;

  WITH expired AS (
    SELECT e.id FROM public."AuditEvent" e
    WHERE e."customerId"=target_customer AND e.event='health.blocker_age.threshold.changed'
      AND e.detail->>'objectType'='BlockerAgeThresholdPolicy'
      AND e.detail->>'objectId'=target_customer::text
      AND CASE
        WHEN jsonb_typeof(e.detail->'revision')='number'
          AND e.detail->>'revision' ~ '^[1-9][0-9]{0,9}$'
          AND jsonb_typeof(e.detail->'minimumBlockerAgeDays')='number'
          AND e.detail->>'minimumBlockerAgeDays' ~ '^[0-9]{1,4}$'
          AND jsonb_typeof(e.detail->'auditRetentionHours')='number'
          AND e.detail->>'auditRetentionHours' ~ '^[0-9]{1,5}$'
        THEN (e.detail->>'revision')::numeric BETWEEN 1 AND 2147483647
          AND (e.detail->>'minimumBlockerAgeDays')::integer BETWEEN 1 AND 3650
          AND (e.detail->>'auditRetentionHours')::integer BETWEEN 1 AND 87600
          AND e."occurredAt" + make_interval(hours=>(e.detail->>'auditRetentionHours')::integer)<=cutoff
        ELSE false
      END
    ORDER BY e."occurredAt",e.id
    LIMIT 500 FOR UPDATE OF e SKIP LOCKED
  )
  DELETE FROM public."AuditEvent" e USING expired x
    WHERE e."customerId"=target_customer AND e.id=x.id;
  GET DIAGNOSTICS purged_threshold_audit_count = ROW_COUNT;

  IF redacted_count + purged_assessment_count + purged_receipt_count
    + purged_policy_audit_count + purged_threshold_audit_count > 0 THEN
    INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),target_customer,'health_assessment_retention_worker',
        'health.retention.purged',correlation_id,jsonb_build_object(
          'actorKind','worker','jobId',job_id,'redactedCount',redacted_count,
          'purgedAssessmentCount',purged_assessment_count,'purgedReceiptCount',purged_receipt_count,
          'purgedPolicyAuditCount',purged_policy_audit_count,
          'purgedThresholdAuditCount',purged_threshold_audit_count),cutoff);
  END IF;
  RETURN NEXT;
END $$;

REVOKE ALL ON FUNCTION public.purge_expired_health_retention(uuid,text) FROM PUBLIC;
DO $health_retention_acl$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER FUNCTION public.purge_expired_health_retention(uuid,text) OWNER TO pdaa_migrate;
  END IF;
  IF to_regrole('pdaa_worker') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.purge_expired_health_retention(uuid,text) TO pdaa_worker;
  END IF;
END $health_retention_acl$;

DROP FUNCTION public.purge_expired_health_assessments();
DROP FUNCTION public.purge_expired_blocker_age_threshold_audit_events();
