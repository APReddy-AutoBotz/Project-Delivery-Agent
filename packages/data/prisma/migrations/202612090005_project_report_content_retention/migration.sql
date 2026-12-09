-- FR-ADM-008, FR-AUD-007, FR-RPT-009, NFR-PRV-004.
-- Retain audit and receipt identity independently from stored report content.
CREATE TABLE public."ProjectReportContent" (
  "snapshotId" uuid PRIMARY KEY,
  "customerId" uuid NOT NULL,
  "projectId" uuid NOT NULL,
  draft jsonb NOT NULL,
  "expiresAt" timestamptz(3),
  CONSTRAINT "ProjectReportContent_snapshot_fkey" FOREIGN KEY ("customerId","snapshotId")
    REFERENCES public."AuditEvent" ("customerId",id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "ProjectReportContent_project_fkey" FOREIGN KEY ("customerId","projectId")
    REFERENCES public."Project" ("customerId",id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (jsonb_typeof(draft)='object' AND draft->>'projectId' IS NOT DISTINCT FROM "projectId"::text)
);

CREATE INDEX "ProjectReportContent_expiry_idx"
  ON public."ProjectReportContent" ("customerId","expiresAt","snapshotId") WHERE "expiresAt" IS NOT NULL;

CREATE FUNCTION public.purge_expired_project_report_content(target_customer uuid, job_id text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp SET TimeZone='UTC' AS $$
DECLARE
  cutoff timestamptz := date_trunc('milliseconds',clock_timestamp());
  purged_count integer;
BEGIN
  IF session_user <> 'pdaa_worker' THEN
    RAISE EXCEPTION 'Report retention worker role required' USING ERRCODE='42501';
  END IF;
  IF target_customer IS NULL OR job_id IS NULL OR job_id !~ '^[1-9][0-9]{0,18}$' THEN
    RAISE EXCEPTION 'Invalid report retention job' USING ERRCODE='22023';
  END IF;

  WITH expired AS (
    SELECT c."snapshotId" FROM public."ProjectReportContent" c
    WHERE c."customerId"=target_customer AND c."expiresAt"<=cutoff
    ORDER BY c."expiresAt",c."snapshotId" LIMIT 500 FOR UPDATE OF c SKIP LOCKED
  )
  DELETE FROM public."ProjectReportContent" c USING expired
  WHERE c."customerId"=target_customer AND c."snapshotId"=expired."snapshotId";
  GET DIAGNOSTICS purged_count = ROW_COUNT;

  IF purged_count > 0 THEN
    INSERT INTO public."AuditEvent" (id,"customerId",actor,event,"correlationId",detail,"occurredAt")
      VALUES (gen_random_uuid(),target_customer,'project_report_retention_worker',
        'project_report.content.purged','report-retention:' || job_id,
        jsonb_build_object('actorKind','worker','jobId',job_id,'purgedCount',purged_count),cutoff);
  END IF;
  RETURN purged_count;
END $$;

REVOKE ALL ON TABLE public."ProjectReportContent" FROM PUBLIC;
REVOKE ALL ON FUNCTION public.purge_expired_project_report_content(uuid,text) FROM PUBLIC;
DO $report_retention_acl$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER TABLE public."ProjectReportContent" OWNER TO pdaa_migrate;
    ALTER FUNCTION public.purge_expired_project_report_content(uuid,text) OWNER TO pdaa_migrate;
  END IF;
  IF to_regrole('pdaa_api') IS NOT NULL THEN
    GRANT SELECT,INSERT ON TABLE public."ProjectReportContent" TO pdaa_api;
  END IF;
  IF to_regrole('pdaa_worker') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.purge_expired_project_report_content(uuid,text) TO pdaa_worker;
  END IF;
END $report_retention_acl$;
