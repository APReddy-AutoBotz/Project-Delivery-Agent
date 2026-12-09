-- FR-ESC-002: channel selections belong to a cadence revision.
ALTER TABLE public."ProjectUpdatePolicyRevision"
  ADD COLUMN "emailStages" text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD CONSTRAINT "ProjectUpdatePolicyRevision_emailStages_check" CHECK (
    cardinality("emailStages") <= 11 AND array_position("emailStages", NULL) IS NULL
  );
