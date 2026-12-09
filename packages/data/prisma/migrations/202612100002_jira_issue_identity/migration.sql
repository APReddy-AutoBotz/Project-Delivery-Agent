-- Preserve the remote ID on each immutable outcome of a Jira sync.
ALTER TABLE public."IngestionRowOutcome" ADD COLUMN "externalRecordId" varchar(128);
ALTER TABLE public."IngestionRowOutcome" ADD CONSTRAINT "IngestionRowOutcome_external_record_id"
  CHECK ("externalRecordId" IS NULL OR (state='ACCEPTED' AND "recordId" IS NOT NULL
    AND "externalRecordId" COLLATE "C" ~ '^[1-9][0-9]{0,127}$'));
