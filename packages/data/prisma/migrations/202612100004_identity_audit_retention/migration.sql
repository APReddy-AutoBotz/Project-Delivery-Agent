-- FR-ADM-008, FR-AUD-007, NFR-PRV-004. Configure expiry for new authentication and access audit records.
SELECT pg_catalog.set_config('lock_timeout', '2s', true),
       pg_catalog.set_config('statement_timeout', '20s', true);

ALTER TABLE public."AuditEvent"
  ADD CONSTRAINT "AuditEvent_identity_deadline"
    CHECK (NOT (detail ? 'identityRetentionDeadlineMs') OR (
      event IN (
        'auth.oidc.verified', 'auth.development.issued', 'auth.application.sign_out_requested',
        'access.granted', 'access.revoked'
      )
      AND jsonb_typeof(detail->'identityRetentionDeadlineMs') IS NOT DISTINCT FROM 'number'
      AND (detail->>'identityRetentionDeadlineMs') ~ '^[1-9][0-9]{0,15}$'
      AND (detail->'identityRetentionDeadlineMs') <= to_jsonb(9007199254740991::bigint)
      AND (detail->'identityRetentionDeadlineMs') > to_jsonb(extract(epoch FROM ("occurredAt" AT TIME ZONE 'UTC')) * 1000)
    ));
CREATE INDEX "AuditEvent_identity_expiry_idx" ON public."AuditEvent" ("customerId",(detail->'identityRetentionDeadlineMs'),id)
  WHERE jsonb_typeof(detail->'identityRetentionDeadlineMs')='number';

CREATE FUNCTION public.set_identity_audit_deadline()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  retention text := nullif(current_setting('pdaa.identity_audit_retention_hours',true),'');
BEGIN
  IF jsonb_typeof(NEW.detail)='object' THEN
    NEW.detail := NEW.detail - 'identityRetentionDeadlineMs';
  END IF;
  IF retention IS NOT NULL AND NEW.event IN (
    'auth.oidc.verified', 'auth.development.issued', 'auth.application.sign_out_requested',
    'access.granted', 'access.revoked'
  ) THEN
    IF (CASE WHEN retention ~ '^[1-9][0-9]{0,4}$' THEN retention::integer > 87600 ELSE true END) THEN
      RAISE EXCEPTION 'Invalid identity audit retention window' USING ERRCODE='22023';
    END IF;
    IF jsonb_typeof(NEW.detail) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Identity audit detail must be an object' USING ERRCODE='22023';
    END IF;
    NEW.detail := NEW.detail || jsonb_build_object('identityRetentionDeadlineMs',
      (extract(epoch FROM ((NEW."occurredAt" AT TIME ZONE 'UTC') + make_interval(hours=>retention::integer))) * 1000)::bigint);
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER identity_audit_deadline BEFORE INSERT ON public."AuditEvent"
  FOR EACH ROW EXECUTE FUNCTION public.set_identity_audit_deadline();

CREATE OR REPLACE FUNCTION public.reject_audit_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP = 'DELETE'
    AND session_user = 'pdaa_worker'
    AND current_user <> session_user
    AND (
      (current_user = 'pdaa_migrate'
        AND (
          (jsonb_typeof(OLD.detail->'aiRetentionDeadlineMs')='number'
            AND (OLD.detail->'aiRetentionDeadlineMs') <= to_jsonb(extract(epoch FROM clock_timestamp()) * 1000))
          OR (jsonb_typeof(OLD.detail->'identityRetentionDeadlineMs')='number'
            AND (OLD.detail->'identityRetentionDeadlineMs') <= to_jsonb(extract(epoch FROM clock_timestamp()) * 1000))
        ))
      OR (OLD.event IN ('health.assessment.created','health.assessment.redacted')
        AND OLD.detail ? 'healthAssessmentId')
      OR (
        OLD.event = 'health.assessment.retention.changed'
        AND CASE
          WHEN jsonb_typeof(OLD.detail->'auditRetentionHours') = 'number'
            AND OLD.detail->>'auditRetentionHours' ~ '^[0-9]{1,5}$'
          THEN (OLD.detail->>'auditRetentionHours')::integer BETWEEN 1 AND 87600
            AND OLD."occurredAt"
              + make_interval(hours => (OLD.detail->>'auditRetentionHours')::integer)
              <= clock_timestamp()
          ELSE false
        END
      )
      OR (
        OLD.event = 'health.blocker_age.threshold.changed'
        AND OLD.detail->>'objectType' = 'BlockerAgeThresholdPolicy'
        AND OLD.detail->>'objectId' = OLD."customerId"::text
        AND CASE
          WHEN jsonb_typeof(OLD.detail->'revision') = 'number'
            AND OLD.detail->>'revision' ~ '^[1-9][0-9]{0,9}$'
            AND jsonb_typeof(OLD.detail->'minimumBlockerAgeDays') = 'number'
            AND OLD.detail->>'minimumBlockerAgeDays' ~ '^[0-9]{1,4}$'
            AND jsonb_typeof(OLD.detail->'auditRetentionHours') = 'number'
            AND OLD.detail->>'auditRetentionHours' ~ '^[0-9]{1,5}$'
          THEN (OLD.detail->>'revision')::numeric BETWEEN 1 AND 2147483647
            AND (OLD.detail->>'minimumBlockerAgeDays')::integer BETWEEN 1 AND 3650
            AND (OLD.detail->>'auditRetentionHours')::integer BETWEEN 1 AND 87600
            AND OLD."occurredAt"
              + make_interval(hours => (OLD.detail->>'auditRetentionHours')::integer)
              <= clock_timestamp()
          ELSE false
        END
      )
    )
  THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'Audit records are immutable';
END $$;

CREATE FUNCTION public.purge_expired_identity_audit_events(target_customer uuid, job_id text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE
  cutoff timestamptz := date_trunc('milliseconds',clock_timestamp());
  purged_count integer;
BEGIN
  IF session_user <> 'pdaa_worker' THEN
    RAISE EXCEPTION 'identity audit retention worker role required' USING ERRCODE='42501';
  END IF;
  IF target_customer IS NULL OR job_id IS NULL OR job_id !~ '^[1-9][0-9]{0,18}$' THEN
    RAISE EXCEPTION 'Invalid identity audit retention job' USING ERRCODE='22023';
  END IF;

  WITH expired AS (
    SELECT a.id FROM public."AuditEvent" a
    WHERE a."customerId"=target_customer AND jsonb_typeof(a.detail->'identityRetentionDeadlineMs')='number'
      AND (a.detail->'identityRetentionDeadlineMs') <= to_jsonb(extract(epoch FROM cutoff) * 1000)
    ORDER BY a.detail->'identityRetentionDeadlineMs',a.id LIMIT 500 FOR UPDATE OF a SKIP LOCKED
  )
  DELETE FROM public."AuditEvent" a USING expired
  WHERE a."customerId"=target_customer AND a.id=expired.id;
  GET DIAGNOSTICS purged_count = ROW_COUNT;

  IF purged_count > 0 THEN
    INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),target_customer,'identity_audit_retention_worker',
        'identity.audit.retention_purged','identity-audit-retention:' || job_id,
        jsonb_build_object('actorKind','worker','jobId',job_id,'purgedCount',purged_count),cutoff);
  END IF;
  RETURN purged_count;
END $$;

REVOKE ALL ON FUNCTION public.set_identity_audit_deadline(), public.purge_expired_identity_audit_events(uuid,text) FROM PUBLIC;
DO $identity_audit_retention_acl$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER FUNCTION public.set_identity_audit_deadline() OWNER TO pdaa_migrate;
    ALTER FUNCTION public.purge_expired_identity_audit_events(uuid,text) OWNER TO pdaa_migrate;
  END IF;
  IF to_regrole('pdaa_worker') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.purge_expired_identity_audit_events(uuid,text) TO pdaa_worker;
  END IF;
END $identity_audit_retention_acl$;
