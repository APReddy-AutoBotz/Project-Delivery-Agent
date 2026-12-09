-- The API can check a scoped witness without reading the private dispatch ledger.
CREATE FUNCTION public.valid_jira_comment_review_page(customer uuid, source uuid, project uuid, receipt uuid)
RETURNS boolean LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public."IngestionSyncReceiptProjectScope" scope
    JOIN public."ConnectorSyncGrant" grant_row
      ON (grant_row."customerId",grant_row."sourceId",grant_row."projectId",grant_row.id)
        =(scope."customerId",scope."sourceId",scope."projectId",scope."syncGrantId")
    WHERE (scope."customerId",scope."sourceId",scope."projectId",scope."receiptId")=(customer,source,project,receipt)
      AND grant_row.active
      AND public.valid_connector_page_dispatch(receipt) AND public.valid_ingestion_receipt(receipt)
  )
$$;
REVOKE ALL ON FUNCTION public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid) FROM PUBLIC;
DO $roles$
BEGIN
  IF to_regrole('pdaa_migrate') IS NOT NULL THEN
    ALTER FUNCTION public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid) OWNER TO pdaa_migrate;
    IF to_regrole('pdaa_api') IS NOT NULL THEN
      GRANT EXECUTE ON FUNCTION public.valid_jira_comment_review_page(uuid,uuid,uuid,uuid) TO pdaa_api;
    END IF;
  END IF;
END $roles$;
