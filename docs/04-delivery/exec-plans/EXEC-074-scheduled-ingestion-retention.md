# Scheduled ingestion content retention

Issue [#14](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/issues/14), STORY-034, FR-AUD-007, FR-ADM-008 and NFR-PRV-004. This covers ingestion proposal content under AC-PRV-002.

The ingestion retention policy already controls when proposal content stops being available. The hourly Graphile job will also redact the expired content for the installation's configured customer. Use the same policy and one-way tombstone as the administrator and restore paths. Leave the existing receipts, projections, revision identity and proposal hashes available to the existing authorized read paths.

The worker receives execute access to one PostgreSQL routine. It locks the current policy, selects up to 1,000 expired rows using row locks and skips rows in use. It writes one audit event for the batch with the worker identity, job ID and row count. The existing redaction guard validates expiry and the deferred trigger validates that the audit and tombstones agree. A repeated job touches only still-present eligible content.

Extend the native ingestion scenario to cover live and expired content, worker and API privileges, scope, retries and audit correlation. Validate the additive migration on the existing clean and upgrade paths. Recovery stops the worker or reverts the schedule while retaining the applied migration and audit history. A configured redaction is permanent. Restore retains the existing quarantine and expiry handling.
