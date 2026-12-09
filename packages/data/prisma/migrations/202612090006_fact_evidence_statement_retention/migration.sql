-- FR-ADM-008, FR-AUD-007, FR-EVD-001/002/003/004/009, NFR-PRV-004.
ALTER TABLE public."FactEvidence"
  ADD COLUMN "statementExpiresAt" timestamptz(3),
  DROP CONSTRAINT "FactEvidence_origin_shape",
  ADD CONSTRAINT "FactEvidence_origin_shape" CHECK (
    ("providedBy" IS NULL AND "originalStatement" IS NULL AND "statementExpiresAt" IS NULL) OR
    ("providedBy" IS NOT NULL AND ("originalStatement" IS NOT NULL OR "statementExpiresAt" IS NOT NULL))
  ),
  ADD CONSTRAINT "FactEvidence_statement_deadline" CHECK ("statementExpiresAt">"observedAt");

CREATE INDEX "FactEvidence_statement_expiry_idx"
  ON public."FactEvidence" ("customerId","statementExpiresAt",id)
  WHERE "statementExpiresAt" IS NOT NULL AND "originalStatement" IS NOT NULL;

CREATE FUNCTION public.set_fact_evidence_statement_deadline()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  retention text := nullif(current_setting('pdaa.fact_statement_retention_hours',true),'');
BEGIN
  NEW."statementExpiresAt" := NULL;
  IF NEW."providedBy" IS NOT NULL THEN
    IF NEW."originalStatement" IS NULL THEN
      RAISE EXCEPTION 'Human evidence requires an original statement' USING ERRCODE='23514';
    END IF;
    IF retention IS NOT NULL THEN
      IF (CASE WHEN retention ~ '^[1-9][0-9]{0,4}$' THEN retention::integer > 87600 ELSE true END) THEN
        RAISE EXCEPTION 'Invalid evidence statement retention window' USING ERRCODE='22023';
      END IF;
      NEW."statementExpiresAt" := NEW."observedAt" + make_interval(hours=>retention::integer);
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER fact_evidence_statement_deadline BEFORE INSERT ON public."FactEvidence"
  FOR EACH ROW EXECUTE FUNCTION public.set_fact_evidence_statement_deadline();

CREATE FUNCTION public.guard_fact_evidence_statement_redaction()
RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND session_user='pdaa_worker' AND current_user='pdaa_migrate' AND
     OLD."statementExpiresAt"<=clock_timestamp() AND OLD."originalStatement" IS NOT NULL AND NEW."originalStatement" IS NULL AND
     to_jsonb(NEW)-'originalStatement'=to_jsonb(OLD)-'originalStatement' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Fact history is immutable';
END $$;

DROP TRIGGER fact_evidence_immutable ON public."FactEvidence";
CREATE TRIGGER fact_evidence_immutable BEFORE UPDATE OR DELETE ON public."FactEvidence"
  FOR EACH ROW EXECUTE FUNCTION public.guard_fact_evidence_statement_redaction();

CREATE FUNCTION public.purge_expired_fact_evidence_statements(target_customer uuid, job_id text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE
  cutoff timestamptz := date_trunc('milliseconds',clock_timestamp());
  purged_count integer;
BEGIN
  IF session_user <> 'pdaa_worker' THEN
    RAISE EXCEPTION 'Evidence retention worker role required' USING ERRCODE='42501';
  END IF;
  IF target_customer IS NULL OR job_id IS NULL OR job_id !~ '^[1-9][0-9]{0,18}$' THEN
    RAISE EXCEPTION 'Invalid evidence retention job' USING ERRCODE='22023';
  END IF;

  WITH expired AS (
    SELECT e.id FROM public."FactEvidence" e
    WHERE e."customerId"=target_customer AND e."statementExpiresAt"<=cutoff AND e."originalStatement" IS NOT NULL
    ORDER BY e."statementExpiresAt",e.id LIMIT 500 FOR UPDATE OF e SKIP LOCKED
  )
  UPDATE public."FactEvidence" e SET "originalStatement"=NULL FROM expired
  WHERE e."customerId"=target_customer AND e.id=expired.id;
  GET DIAGNOSTICS purged_count = ROW_COUNT;

  IF purged_count > 0 THEN
    INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),target_customer,'fact_evidence_retention_worker',
        'fact.evidence_statements.purged','evidence-retention:' || job_id,
        jsonb_build_object('actorKind','worker','jobId',job_id,'purgedCount',purged_count),cutoff);
  END IF;
  RETURN purged_count;
END $$;

REVOKE ALL ON FUNCTION public.set_fact_evidence_statement_deadline(), public.guard_fact_evidence_statement_redaction(),
  public.purge_expired_fact_evidence_statements(uuid,text) FROM PUBLIC;
DO $evidence_retention_acl$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER FUNCTION public.set_fact_evidence_statement_deadline() OWNER TO pdaa_migrate;
    ALTER FUNCTION public.guard_fact_evidence_statement_redaction() OWNER TO pdaa_migrate;
    ALTER FUNCTION public.purge_expired_fact_evidence_statements(uuid,text) OWNER TO pdaa_migrate;
  END IF;
  IF to_regrole('pdaa_worker') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.purge_expired_fact_evidence_statements(uuid,text) TO pdaa_worker;
  END IF;
END $evidence_retention_acl$;
