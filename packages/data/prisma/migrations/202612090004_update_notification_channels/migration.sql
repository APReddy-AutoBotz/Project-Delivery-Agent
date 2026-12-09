-- FR-ESC-002: channel selections belong to a cadence revision.
ALTER TABLE public."ProjectUpdatePolicyRevision"
  ADD COLUMN "emailStages" text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT "ProjectUpdatePolicyRevision_emailStages_check" CHECK (
    cardinality("emailStages") <= 11 AND array_position("emailStages", NULL) IS NULL
  );

CREATE OR REPLACE FUNCTION public.guard_update_capture_birth()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE stage public."ProjectUpdateStage"%ROWTYPE; assessment public."ProjectUpdateAssessment"%ROWTYPE;
BEGIN
  PERFORM * FROM public.lock_update_issuance_gate(NEW."customerId");
  SELECT * INTO stage FROM public."ProjectUpdateStage" WHERE "customerId"=NEW."customerId"
    AND "projectId"=NEW."projectId" AND id=NEW."stageId";
  SELECT * INTO assessment FROM public."ProjectUpdateAssessment" WHERE "customerId"=NEW."customerId"
    AND "projectId"=NEW."projectId" AND id=NEW."sourceAssessmentId";
  IF coalesce(shobj_description((SELECT oid FROM pg_database WHERE datname=current_database()),'pg_database'),'')
      LIKE 'pdaa.restore.quarantine.%'
    OR stage.id IS NULL OR assessment.id IS NULL OR stage.mode NOT IN ('CAPTURE','EMAIL')
    OR NEW."recipientSubject"<>stage."recipientSubject"
    OR assessment."policyRevisionId"<>stage."policyRevisionId"
    OR NEW.dependencies IS DISTINCT FROM assessment.dependencies
    OR NEW."capturedAt"<assessment."assessedAt" OR NEW."capturedAt">clock_timestamp()
    OR NOT EXISTS (SELECT 1 FROM public."ProjectUpdateIssuanceGate" g WHERE g."customerId"=NEW."customerId"
      AND g."issuanceEnabled" AND g."issuanceEpoch"=NEW."issuanceEpoch")
    OR NOT EXISTS (SELECT 1 FROM public."ProjectUpdateEngagement" e JOIN public."ProjectUpdateObligation" o
      ON o."customerId"=e."customerId" AND o."projectId"=e."projectId" AND o.id=e."obligationId"
      JOIN public."ProjectUpdatePolicy" p ON p."customerId"=e."customerId" AND p."projectId"=e."projectId"
      WHERE e."customerId"=stage."customerId" AND e."projectId"=stage."projectId" AND e.id=stage."engagementId"
      AND e.state='ACTIVE' AND e.generation=stage.generation AND o.state='OPEN' AND p.revision=stage."policyRevision")
    OR NOT EXISTS (SELECT 1 FROM public."ProjectUpdateOutbox" o WHERE o."customerId"=stage."customerId"
      AND o."projectId"=stage."projectId" AND o."stageId"=stage.id AND o.state='CLAIMED'
      AND o."handoffAt" IS NULL AND o."leaseUntil">clock_timestamp())
    OR cardinality(NEW."reviewerSubjects")>32
    OR cardinality(NEW."reviewerSubjects")<>(SELECT count(DISTINCT s) FROM unnest(NEW."reviewerSubjects") s)
    OR EXISTS (SELECT 1 FROM unnest(NEW."reviewerSubjects") s WHERE s IS NULL OR char_length(s) NOT BETWEEN 1 AND 200
      OR s ~ '[[:cntrl:]]|^[[:space:]]|[[:space:]]$')
    OR (SELECT array_agg(r->>'factType' ORDER BY r->>'factType') FROM jsonb_array_elements(NEW."requiredFacts") r)
      IS DISTINCT FROM (SELECT array_agg(f ORDER BY f) FROM unnest(stage."factTypes") f)
    OR EXISTS (SELECT 1 FROM jsonb_array_elements(NEW."requiredFacts") r WHERE NOT EXISTS (
      SELECT 1 FROM public."ProjectUpdatePolicyRevision" p,jsonb_array_elements(p."requiredFacts") f
      WHERE p."customerId"=stage."customerId" AND p."projectId"=stage."projectId"
      AND p.id=stage."policyRevisionId" AND f=r))
  THEN RAISE EXCEPTION 'Invalid captured request lineage' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.require_update_capture_complete()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE request_id uuid;
BEGIN
  IF TG_TABLE_NAME='ProjectUpdateResponse' THEN
    IF NOT EXISTS (SELECT 1 FROM public."ProjectUpdateResponseContent" c
      WHERE c."customerId"=NEW."customerId" AND c."projectId"=NEW."projectId" AND c."responseId"=NEW.id)
    THEN RAISE EXCEPTION 'Response requires committed content' USING ERRCODE='55000'; END IF;
    RETURN NULL;
  ELSIF TG_TABLE_NAME='ProjectUpdateOutbox' THEN
    IF NEW.state NOT IN ('CAPTURED','HANDED_OFF') THEN RETURN NULL; END IF;
    SELECT r.id INTO request_id FROM public."ProjectUpdateCapturedRequest" r
      WHERE r."customerId"=NEW."customerId" AND r."projectId"=NEW."projectId" AND r."stageId"=NEW."stageId";
  ELSE request_id:=NEW.id;
  END IF;

  IF request_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public."ProjectUpdateCapturedRequest" r
    JOIN public."ProjectUpdateInvitation" i ON i."customerId"=r."customerId" AND i."projectId"=r."projectId" AND i."requestId"=r.id
    JOIN public."ProjectUpdateRequestContent" c ON c."customerId"=r."customerId" AND c."projectId"=r."projectId" AND c."requestId"=r.id
    JOIN public."ProjectUpdateOutbox" o ON o."customerId"=r."customerId" AND o."projectId"=r."projectId" AND o."stageId"=r."stageId"
    JOIN public."ProjectUpdateDispatchAttempt" a ON a."customerId"=o."customerId" AND a."projectId"=o."projectId"
      AND a."outboxId"=o.id AND a."claimGeneration"=o."claimGeneration" AND a.event=o.state
    WHERE r."customerId"=NEW."customerId" AND r."projectId"=NEW."projectId" AND r.id=request_id
      AND ((o.state='CAPTURED' AND o."handoffAt" IS NULL)
        OR (o.state='HANDED_OFF' AND o."handoffAt" IS NOT NULL)))
  THEN RAISE EXCEPTION 'Capture requires committed invitation, content and receipt' USING ERRCODE='55000'; END IF;
  RETURN NULL;
END $$;
