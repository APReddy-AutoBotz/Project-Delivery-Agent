-- FR-ESC-004: lead escalation is opt-in on an immutable cadence revision.
ALTER TABLE public."ProjectUpdatePolicyRevision"
  ADD COLUMN "leadEscalationAfterBusinessDays" smallint,
  ADD COLUMN "leadEscalationRecipientSubject" varchar(256),
  ADD CONSTRAINT "ProjectUpdatePolicyRevision_lead_check" CHECK (
    ("leadEscalationAfterBusinessDays" IS NULL AND "leadEscalationRecipientSubject" IS NULL)
    OR ("leadEscalationAfterBusinessDays" IS NOT NULL AND "leadEscalationRecipientSubject" IS NOT NULL
      AND "escalationAfterBusinessDays">0 AND "leadEscalationAfterBusinessDays" BETWEEN "escalationAfterBusinessDays"+1 AND 90
      AND char_length("leadEscalationRecipientSubject") BETWEEN 1 AND 200
      AND "leadEscalationRecipientSubject" !~ '[[:cntrl:]]|^[[:space:]]|[[:space:]]$')
  );

ALTER TABLE public."ProjectUpdateStage"
  DROP CONSTRAINT "ProjectUpdateStage_recipientRole_check",
  ADD CONSTRAINT "ProjectUpdateStage_recipientRole_check"
    CHECK ("recipientRole" IN ('OWNER','PROJECT_MANAGER','TEAM_LEAD'));

CREATE OR REPLACE FUNCTION public.guard_update_stage_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE engagement public."ProjectUpdateEngagement"%ROWTYPE; obligation public."ProjectUpdateObligation"%ROWTYPE;
BEGIN
  SELECT * INTO engagement FROM public."ProjectUpdateEngagement"
    WHERE "customerId"=NEW."customerId" AND "projectId"=NEW."projectId" AND id=NEW."engagementId" FOR SHARE;
  SELECT * INTO obligation FROM public."ProjectUpdateObligation"
    WHERE "customerId"=NEW."customerId" AND "projectId"=NEW."projectId" AND id=NEW."obligationId" FOR SHARE;
  IF NOT FOUND OR engagement.id IS NULL OR engagement.state<>'ACTIVE'
    OR obligation.state<>'OPEN' OR NEW.generation<>engagement.generation
    OR (NEW."recipientRole"='OWNER' AND NEW."recipientSubject"<>engagement."ownerSubject")
    OR (NEW."recipientRole"='PROJECT_MANAGER' AND NOT EXISTS (
      SELECT 1 FROM public."ProjectUpdatePolicyRevision" p WHERE p.id=NEW."policyRevisionId"
        AND p."customerId"=NEW."customerId" AND p."projectId"=NEW."projectId"
        AND p.revision=NEW."policyRevision" AND p."escalationAfterBusinessDays">0
        AND p."escalationRecipientSubject"=NEW."recipientSubject"
    ))
    OR NOT EXISTS (
      SELECT 1 FROM public."ProjectUpdatePolicyRevision" p WHERE p.id=NEW."policyRevisionId"
        AND p."customerId"=NEW."customerId" AND p."projectId"=NEW."projectId" AND p.revision=NEW."policyRevision"
        AND (NEW.kind='REQUEST'
          OR (NEW.kind='REMINDER' AND NEW.ordinal=ANY(p."reminderBusinessDayOffsets"))
          OR (NEW.kind='ESCALATION' AND (
            (NEW."recipientRole"<>'TEAM_LEAD' AND NEW.ordinal=p."escalationAfterBusinessDays")
            OR (NEW.ordinal=p."leadEscalationAfterBusinessDays"
              AND (NEW."recipientRole"<>'TEAM_LEAD' OR NEW."recipientSubject"=p."leadEscalationRecipientSubject"))
          )))
    )
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=NEW."timeZone")

    OR NEW."localAt"<>to_char(NEW."scheduledAt" AT TIME ZONE NEW."timeZone",'YYYY-MM-DD"T"HH24:MI:SS')
    OR extract(epoch FROM ((NEW."scheduledAt" AT TIME ZONE NEW."timeZone") -
      (NEW."scheduledAt" AT TIME ZONE 'UTC'))) <>
      (CASE WHEN left(NEW."utcOffset",1)='-' THEN -1 ELSE 1 END) *
      (substring(NEW."utcOffset",2,2)::integer*3600 + substring(NEW."utcOffset",5,2)::integer*60)
    OR (NEW."replacesStageId" IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public."ProjectUpdateStage" s WHERE s.id=NEW."replacesStageId"
        AND s."customerId"=NEW."customerId" AND s."projectId"=NEW."projectId"
        AND s."engagementId"=NEW."engagementId" AND s.kind=NEW.kind AND s.ordinal=NEW.ordinal
        AND s."recipientRole"=NEW."recipientRole" AND s.generation<NEW.generation
    ))
    OR cardinality(NEW."factTypes") NOT BETWEEN 1 AND 100
    OR array_ndims(NEW."factTypes")<>1 OR array_lower(NEW."factTypes",1)<>1
    OR EXISTS (SELECT 1 FROM unnest(NEW."factTypes") f WHERE f IS NULL OR NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(obligation."requiredFacts") r WHERE r->>'factType'=f
    ))
    OR cardinality(NEW."factTypes")<>(SELECT count(DISTINCT f) FROM unnest(NEW."factTypes") f)
    OR cardinality(NEW."deferralReasons")>3
    OR EXISTS (SELECT 1 FROM unnest(NEW."deferralReasons") r WHERE r IS NULL
      OR r NOT IN ('WEEKEND','QUIET_HOURS','DST_GAP'))
    OR cardinality(NEW."deferralReasons")<>(SELECT count(DISTINCT r) FROM unnest(NEW."deferralReasons") r)
    OR (NEW."scheduledAt">NEW."candidateAt" AND cardinality(NEW."deferralReasons")=0)
    OR (NEW."scheduledAt"=NEW."candidateAt" AND EXISTS (
      SELECT 1 FROM unnest(NEW."deferralReasons") r WHERE r<>'DST_GAP'
    )) THEN
    RAISE EXCEPTION 'Invalid engagement stage snapshot' USING ERRCODE='55000';
  END IF;
  RETURN NEW;
END $$;
