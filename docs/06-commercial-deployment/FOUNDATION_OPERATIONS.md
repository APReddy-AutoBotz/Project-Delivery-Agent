# Foundation operations and recovery

Requirements: TR-DEP-001/003/004, NFR-AVL-001/002, NFR-SEC-003/004/005.
Decision: ADR-013. Issue: #5, supporting STORY-003. This is a reference operations
package, not approval to distribute or activate a customer installation. STORY-004
image/license/signing gates and customer identity registration remain required.

## Deployment settings

Use `deploy/customer/compose.yaml` with an external PostgreSQL 17 database that has
pgvector available, or add `deploy/customer/bundled-database.yaml` for a persistent
bundled database with no published database port. The bundled administrator is
`postgres`. Set `PDAA_ADMIN_USER=postgres` and set `PDAA_DATABASE_IMAGE` to the
reviewed immutable bundled database image. Use one customer per dedicated cluster:
the four `pdaa_*` role names are cluster-wide and must not already exist on first
provisioning. Create the target from `template0`, with no application objects or
extensions besides plpgsql. Provisioning installs vector and the worker schema.

Copy the non-secret settings from `deploy/customer/customer.env.example` to an
operator-controlled location outside Git. Resolve images to reviewed immutable
digests. The database certificate must cover `PDAA_DB_HOST`. The ingress certificate
must cover the registered `APP_ORIGIN`; the bundled database uses separate
`database.crt`/`database.key` files. `identity-ca.crt` holds the issuer trust bundle.
The web image serves HTTPS and proxies only `/api/*`; it contains no test identity
provider route. Register the OIDC callback and logout origin as described in
`deploy/README.md`. Customer configuration creates no demonstration projects.

`PDAA_SECRET_DIR` contains separate admin, migration, API, worker and backup password
files; `encryption-key` and `backup-key` each contain independently generated base64
32-byte keys. Keep the database, identity and ingress certificates there as well.
No password or key goes in the env file or command line. Local Compose file secrets
retain host file permissions: arrange read access for the receiving container UID
1000 without exposing the directory to other host users. Backups need a private,
existing filesystem directory writable by UID 1000 with atomic hard-link support.
The restore container requires a size-appropriate `/tmp` tmpfs; decrypted archives
exist only there and are removed after success or failure. Encrypt host swap or
disable swap if policy forbids memory-backed pages reaching disk.

The commands below use an explicit project and env file; add the bundled database
overlay to every command when using that option. Validate with `config --quiet`
first. Do not use `down --volumes` on a customer deployment.

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml config --quiet
# Bundled option: add -f deploy/customer/bundled-database.yaml and start database first.
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml run --rm operations provision
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml up -d api worker web
```

Provision requires an administrator able to create roles/extensions and set owners.
It verifies the explicit `host:port/database` confirmation, customer, role safety and
existing passwords; it never rotates passwords silently. Repeating on the owned
customer is supported, including resuming a partially initialized marked database.
API and worker use restricted accounts; the migration owner and administrator
remain maintenance-only. Database comments distinguish owned and quarantined targets.

API health reports readiness within three seconds of a failed database probe.
Readiness may be unhealthy during maintenance while liveness remains available.
The worker exits on unhandled failures or 180 seconds without a successful scheduled
heartbeat. Container restart policies recover process exits; Docker's unhealthy
state alone does not restart a container. Monitor readiness and worker progress,
and alert on repeated restarts. The local development supervisor restarts a failed
worker independently so its failure no longer takes down API/web.

## Captured update requests and issuance control

FR-UPD-006, NFR-SEC-005 and NFR-REL-002: CAPTURE records authenticated requests
and unconfirmed replies inside the customer installation. It sends no email and
makes no Jira changes. New provisioning seeds issuance disabled. Public Jira
OAuth onboarding remains disabled under OD-013.

Use the maintenance operations image with the same explicit customer target and
mounted credentials as provisioning. Run `update-issuance-status` to obtain the
current revision and epoch. Prepare an operator-controlled JSON file outside Git,
mounted read-only at `PROJECT_UPDATE_CAPTURE_FILE` in both API and operations.
Add `-f deploy/customer/update-capture.yaml` to the composition. Set
`PDAA_INTERNAL_API_URL` to the private HTTPS gateway that forwards the signed
`/internal/project-updates/scan`, `/internal/project-updates/process` and
`/internal/project-updates/purge` requests to the API. The worker must trust
its certificate and hostname. Set `PDAA_UPDATE_SERVICE_SUBJECT` to the scoped
service identity used for project reads and source access. Set
`PDAA_UPDATE_TASK_KEYS_FILE` and `PDAA_UPDATE_ZONES_FILE` to absolute paths of
operator-owned JSON files. The key ring contains `currentKeyId` and `keys`.
Use a dedicated random key of at least 32 bytes, encoded as base64url, for
signed update tasks. The zones file contains `customerId`,
`customerTimeZone` and `recipientTimeZones` entries with `subject` and
`timeZone`. Use named IANA zones and an empty array when no individual time
zones are configured.

Set `PDAA_UPDATE_CAPTURE_FILE` to the absolute host path of this file:

```json
{
  "customerId": "10000000-0000-4000-8000-000000000001",
  "mode": "CAPTURE",
  "invitationLifetimeSeconds": 3600,
  "contentRetentionSeconds": 86400,
  "issuanceEpoch": "20000000-0000-4000-8000-000000000001",
  "responseReviewerSubjects": ["configured-pmo-subject"],
  "responseChoices": ["Status: On track.", "Status: Blocked. More detail is needed."]
}
```

Replace the illustrative IDs and reviewer with the actual customer, returned
epoch and explicitly approved OIDC subjects. Reviewers need current scoped PMO
authorization and source access. Set `PDAA_UPDATE_ISSUANCE_EXPECTED_REVISION` and
`PDAA_UPDATE_ISSUANCE_EXPECTED_EPOCH` to the status values, then run
`enable-update-issuance`. Enable requires a disabled gate, matching configuration,
expected revision/epoch and a nonquarantined owned database. Recreate the API with
the reviewed file and explicit `SHADOW_MODE=false`; configuration reload
alone cannot enable issuance. PMO approval of a new capture generation remains a
separate application action.

Optionally set `responseChoices` to one to 12 distinct single-line replies
of 200 characters or fewer. Current authorized recipients can select one or
write their own response, including when correcting an earlier reply. A
selection records the configured wording as unconfirmed and uses the same
access, retention and review rules as free text. Update the mounted configuration
consistently across the API replicas when changing choices. Existing recorded
replies retain their wording.

For emergency disable, read status, set the expected revision/epoch and run
`disable-update-issuance`. This atomically disables issuance, rotates the epoch
and records an immutable audit. Existing invitation links and response retries
become invalid. After any rotation, obtain status again and update the mounted
configuration before explicit enable. A PMO must explicitly replace pending
stages from the prior epoch to create a fresh request; prior receipts remain.

## Email update notifications

Add `-f deploy/customer/update-email.yaml` alongside the capture overlay
after the customer approves the relay, sender and recipient mapping. Set
`PDAA_UPDATE_SMTP_FILE` to the absolute host path of the operator-controlled
secret file. The overlay mounts the file only in the API.

```json
{
  "customerId": "10000000-0000-4000-8000-000000000001",
  "host": "smtp.example.invalid",
  "port": 587,
  "encryption": "STARTTLS",
  "from": "delivery-updates@example.invalid",
  "recipients": [
    { "subject": "configured-owner-subject", "address": "configured-owner@example.invalid" }
  ]
}
```

Use `TLS` for implicit TLS. Add an `authentication` object with `username` and
`password` when the relay requires credentials. The API verifies the relay
certificate. Configure the approved HTTPS application origin and match each
recipient's current identity subject to one approved mailbox. Keep the file
outside Git. The cadence editor selects email for individual stages.
Existing in-app stages use the capture path.

The workflow audit records relay acceptance or an unresolved handoff. To
investigate uncertainty, search the approved relay logs with the audit
outbox ID using the Message-ID format
`<update-{outboxId}@{application-origin-host}>`. The worker quarantines an
expired handoff and never resends that attempt. A temporary relay rejection
or a confirmed stop before handoff can retry after five minutes while the
invitation remains valid, with at most three handoff attempts. The
authenticated recipient can still use an active invitation. Use installation
or project shadow to stop further mail while investigating.

## Scheduled management drafts

Add `-f deploy/customer/report-schedule.yaml` to the composition and set
`PDAA_REPORT_SCHEDULE_FILE` and `PDAA_REPORT_TASK_KEYS_FILE` to read-only,
operator-owned JSON files. Set `PDAA_INTERNAL_API_URL` to the customer-controlled
private HTTPS gateway that forwards the signed `/internal/project-reports/*`
requests to the API. The worker must trust the gateway certificate and its
hostname. Use a report task key ring with keys dedicated to this job.

For the reference-load deployment, direct scheduled connector and reporting
requests from the private gateway to a separate instance of the API image.
Use the same customer database and configured API credentials. Dashboard
traffic uses the interactive API instance.

The schedule file specifies `customerId`, `portfolioId`, `serviceSubject`,
`dayOfMonth` (1–28) and `hourUtc` (0–23). Grant the service subject scoped
leadership access to the configured projects and the required evidence. The
worker prepares monthly drafts and records the frozen fact set, PowerPoint
checksum and size under the service actor. An authorized leadership user can
preview the latest completed draft with `GET /api/projects/{id}/management-draft?snapshotId=scheduled`.
The API renders that preview from the frozen facts. The checksum records the
worker's render. To request approval and distribution, generate and save a
live report from the project.

Set `PDAA_REPORT_RETENTION_HOURS` to a whole number from 1 to 87600
to limit the availability of newly saved manual and scheduled report
bodies. Use the same setting on every API replica and recreate the API
containers after a change. The worker records completed purges under
**Scheduled cleanup history**. Approval and delivery audit records keep
their original snapshot IDs. See the [report retention and upgrade
notes](../04-delivery/exec-plans/EXEC-074-scheduled-ingestion-retention.md#project-report-content-retention).

Graphile attempts each project render up to three times. After resolving an
exhausted job's access or service error, a worker-schema operator can reset that
job for the current reporting month while its frozen content is still
available. An expired draft cannot be recreated by resetting the job.
Replace the key with the exact project ID and reporting month. The query
targets only that exhausted, unlocked render.

```sql
SELECT id FROM graphile_worker.reschedule_jobs(
  ARRAY(
    SELECT id FROM graphile_worker.jobs
    WHERE task_identifier = 'render_scheduled_project_report'
      AND key = 'project-report:<project-uuid>:<yyyy-mm>'
      AND attempts = max_attempts
      AND locked_at IS NULL
  ),
  run_at => clock_timestamp(),
  attempts => 0
);
```

The worker resumes the saved fact set and checks the current project and source
access. Completion records one receipt for that report run.

Restore disables issuance and rotates its epoch before runtime connections can
resume. Enabling issuance does not promote a quarantined restore target; follow
the separate recovery procedure first. Old invitation epochs are retained and
never rewritten. Authorized retained history can remain readable after explicit
enable, subject to current recipient, reader and source access and retention.
The signed retention task purges at most 50 request and 50 response bodies per
batch. Expired bodies are withheld even while a backlog remains.

## Original evidence statement retention

Set `PDAA_FACT_STATEMENT_RETENTION_HOURS` to a whole number from 1 to 87600
and restart the API and worker after applying the matching migration. New
original statements receive a deadline when recorded. The worker clears
expired statements hourly and records the count in **Scheduled cleanup
history**. Changing the setting affects new writes. Existing rows without
a deadline follow their earlier policy. Normalized facts, evidence references
and mutation receipts retain their own lifecycle, including normalized text
values that contain the same wording. Customer backup and export policies
govern copies outside the application.

## AI activity audit retention

Set `PDAA_AI_AUDIT_RETENTION_HOURS` to whole hours from 1 to 87600 on each
API replica for new reply interpretation, leadership draft and provider check
audit records. Recreate the API containers after changing the setting.
The worker reports deleted batches under **Scheduled cleanup history**.
Recorded deadlines and prior audit entries keep their saved retention.
[AI audit retention and upgrade notes](../04-delivery/exec-plans/EXEC-074-scheduled-ingestion-retention.md#ai-activity-audit)

## Identity audit retention

Set `PDAA_IDENTITY_AUDIT_RETENTION_HOURS` to whole hours from 1 to 87600 in the
customer Compose environment. The window applies to new sign-in, sign-out and
grant or revocation audit records. Existing deadlines remain in effect after
configuration changes. **Scheduled cleanup history** records the worker job and
number of expired identity audit entries removed.
[Identity audit retention and upgrade notes](../04-delivery/exec-plans/EXEC-074-scheduled-ingestion-retention.md#identity-audit-retention)

## XLSX source provisioning

The `provision-xlsx` maintenance command uses the migration login against an
initialized customer database. Supply an approved manifest with the customer
and source IDs, an HTTPS origin, the live PMO subject, project IDs and reader
subjects, and the exact workbook mapping and parser profile.

```json
{
  "binding": {
    "customerId": "10000000-0000-4000-8000-000000000001",
    "sourceId": "20000000-0000-4000-8000-000000000001",
    "sourceType": "xlsx",
    "origin": "https://worksheets.example.com"
  },
  "changedBy": "configured-pmo-subject",
  "projects": [
    {
      "projectId": "30000000-0000-4000-8000-000000000001",
      "readers": ["configured-pmo-subject"]
    }
  ],
  "mapping": {
    "kind": "XLSX",
    "sheet": "Portfolio",
    "parserContract": "portable-v1",
    "identityColumn": "Key",
    "projectColumn": "Project",
    "fields": [
      {"column": "Status", "factType": "project.status", "type": "text", "required": false}
    ]
  }
}
```

Use the configured customer project, volume path and operations image.

```bash
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml \
  run --rm -e PDAA_DB_USER=pdaa_migrate \
  -e PDAA_DB_PASSWORD_FILE=/run/secrets/migration-password \
  -v /srv/pdaa/xlsx-source.json:/run/xlsx-source.json:ro \
  operations provision-xlsx /run/xlsx-source.json
```

The command checks the PMO subject's current grants across every listed project
and writes the source, sealed first configuration, comparison head and audit
event atomically. An exact retry returns the original configuration. A changed
manifest for the same source ID returns a conflict. A quarantined restore
target must complete the recovery procedure before accepting provisioning.
Provisioned sources are available to the internal catalogue subject to
live project grants and source-reader membership. Browser activation is
independently gated.

## OIDC configuration and role mapping

FR-ADM-001/002: set `OIDC_ISSUER`, `OIDC_JWKS_URI`, `OIDC_CLIENT_ID`,
`OIDC_AUDIENCE`, `OIDC_SCOPE` and `OIDC_GROUP_ROLE_MAP` in the operator environment
file. The group map is JSON from identity-provider group names to application-role
arrays, for example `{"operators":["system_admin"]}`. Unknown application roles
and malformed JSON fail configuration validation. Keep credentials in the separate
mounted secret files.

After editing a mapping, validate the composition and recreate the API using the
same reviewed image. Add the bundled-database overlay when applicable, as above:

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml config --quiet
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml up -d --no-deps --force-recreate api
```

Confirm API readiness and the intended identity's administrative access. The API
applies the new role mapping to subsequent requests, including requests with an
existing valid token. This is API recreation, not hot reload. Changing group
membership at the IdP is distinct: issued tokens retain their existing claims
until renewed or expired. Administrative roles do not grant project/portfolio
business access. Restore the prior environment mapping and recreate the API to
reverse a mapping change. See [the acceptance scope](../05-quality/OIDC_CONFIGURATION_VALIDATION.md).

If Jira OAuth is configured in a future customer deployment, keep the client ID in
non-secret runtime configuration and mount the client secret as a read-only file
available to the API. Set `JIRA_OAUTH_CLIENT_SECRET_FILE` to its path; production
rejects `JIRA_OAUTH_CLIENT_SECRET` supplied directly through the environment. Do not
put the client secret in the operator env file or command line. This setting does
not activate a live Jira connection, approve additional scopes, or enable Jira writes.

## Internal milestone reconciliation

FR-EVD-004/009/012, FR-MOD-002, FR-ADM-005, NFR-SEC-001/004/005 and
NFR-REL-001/002; Issue #6. Stage 3 merged through
[PR #51](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/51),
with [verified evidence](../05-quality/MILESTONE_CONSISTENCY_VALIDATION.md).
This is not customer activation or full story acceptance. Generic scalar conflicts
still display reconciliation-needed without creating a request; that separate
FAIL-009 path and all customer release gates remain open.

In a canonical project's milestone workspace, a scoped PMO administrator can
review the milestone and required-work metadata and explicitly bind each target's
state to a fact. Creating a binding records a HUMAN_CONFIRMED statement; it never
turns configured state into SYSTEM_VERIFIED evidence. Authority policies and
source-reader access remain separate controls. Missing or ambiguous evidence
cannot establish a contradiction.

An identity with a matching project or inherited portfolio grant and the
`project_manager`, `portfolio_manager` or `pmo_admin` role can run a check and
view the management queue. A fresh check captures its own immutable proof.
Complete milestones with resolved Open/In-progress mandatory work can create an
internal OPEN reconciliation request. The same exact contributing evidence reuses
the existing request and original proof; changed contributors can create a new
request. A later disabled or non-conflicting check does not close an older request.

Routing requires exactly one configured project manager before checking that
person's scope grant. Missing, ambiguous or inaccessible recipients leave an
explicit unassigned request. Assignment refresh is an explicit, revision-checked
action that reevaluates configuration and grants; it does not accept an arbitrary
recipient. After an uncertain response, retry the same command key. Replaying an
older refresh returns its original assignment receipt, while the live queue shows
the latest assignment.

Only the currently assigned, sole configured PM with the `project_manager` role,
matching scope and access to every original proof source can use the PM saved-link
endpoint to read the full proof. The proof retains its original as-of time,
provenance, freshness and conflict dimensions. Loss of access to any original
source withholds the whole proof, including noncontributing required-work sources.
Losing recipient identity or scope makes
the saved resource unavailable. The browser revalidates on refresh/focus and
periodically; server checks apply on every read. Do not treat a previously loaded
page as continuing authorization.

There is no sent/read acknowledgement, email, external message, automatic
follow-up, resolution, closure or approval action in this increment. A successful
GET or queue entry does not attest that a person read or acted on a request.

## Project-local schedule overdue policy

A PMO administrator with access to the project can configure its schedule-health
timezone, default overdue threshold, and optional milestone/work-item overrides
from the project health assessment panel. Thresholds count local calendar days
after the selected date-only due date. The evaluator uses forecast end when
present and planned end otherwise; a missing date remains unassessable. It reads
only the sealed canonical schedule and never treats spreadsheet/import proposals
as schedule facts.

Existing projects receive a versioned UTC/one-day default during migration.
New projects without an explicit user policy use implicit SYSTEM_DEFAULT revision 0 with the same effective values. Policy edits append a
new revision and audit event; they affect new assessments only. Saved assessments
and idempotent replays retain their recorded policy revision and rule inputs.
The policy is independent of the project-update freshness timezone. It does not
activate Jira/OAuth onboarding, connector reads, or external writes.

The schedule policy is introduced by the additive migration
202609290001_schedule_health_policy. Follow the normal maintenance preflight and
backup procedure before applying the release. If the application image must be
rolled back, retain the additive table and widened assessment constraints. The
prior evaluator ignores non-default revisions and resumes UTC/one-day behavior.
If any non-default policy exists, keep the API service offline during rollback and
do not restore assessment traffic to the prior evaluator. Resume only after
compatible evaluator code is deployed or a forward fix is in place. Restore through
the encrypted recovery process and validate database integrity before resuming
services. Do not delete policy history or rewrite saved health assessments.

## Backup and upgrade

The canonical project increment adds the explicit `portfolio_manager` role.
Map an approved OIDC group to `portfolio_manager` or `pmo_admin` and assign the
matching portfolio grant before enabling project creation for that identity.
A project-only grant cannot create sibling projects, and responsibility labels
do not assign application roles. See the [canonical workflow](../05-quality/CANONICAL_PROJECT_VALIDATION.md).

Its fourth migration adds ten immutable canonical tables (31 business tables in
total) and preserves all three released migration files. It also caches two arrays
inside the existing authority integrity predicate without changing its checks.
The current API grants add SELECT/INSERT and only the canonical seal column UPDATE;
the worker gains no new business access. Apply the migration and finite grants
through the maintenance operation below before starting the new application image.

The milestone persistence release adds five tables in migration5 (36 business
tables). The merged Stage 3 increment adds three reconciliation history tables in
migration6 (39 total), mutual check/capture ownership constraints, and a nonunique
`ProjectFactVersion_source_temporal_idx` index. All five released migration files
remain byte-for-byte unchanged. The new index uses ordinary transactional creation,
which blocks writes while building. Keep API/worker stopped during maintenance;
size the window using representative data, not the small synthetic upgrade fixture.
Runtime grants remain finite and the worker gains no reconciliation access.
Restore validates all new histories and retains runtime CONNECT quarantine.

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml run --rm backup
```

Run this one-shot job through the customer's scheduler at its approved RPO cadence,
before every upgrade, and alert on nonzero exit. No scheduler or customer automation
is installed by this repository. Copy completed `backup-*.pdaa` files to approved
off-host storage, retain them under the customer's retention policy, and verify
restores regularly. Do not delete the previous known-good backup until the new one
has passed a restore drill. Keep both keys separately from the archives, with
controlled recovery access; the archive key cannot decrypt stored connector secrets.

The backup role reads all first-party/Graphile tables and sequences but cannot write
them. Graphile tables have an explicit backup-only SELECT policy; the dump enables
row security after rejecting unreviewed filtering policies. No BYPASSRLS grant is
needed. The job holds the release/Prisma migration locks and exports one repeatable-read
snapshot for metadata and pg_dump. AES-256-GCM authenticates the envelope and metadata;
only a completed ciphertext is published atomically. Fixed errors omit SQL, secrets
and raw PostgreSQL diagnostics. The operations image contains PostgreSQL 17 clients,
Node and the reviewed operations closure; Prisma CLI/Studio is development-only.

For upgrades, review the release notes and migration set, back up, stop API/worker,
and run `operations migrate` with `PDAA_DB_USER=pdaa_migrate` and
`PDAA_DB_PASSWORD_FILE=/run/secrets/migration-password`. Use the new release images
only after the job passes. The job uses the existing Prisma ledger, rejects unknown,
unfinished or changed migrations, serializes concurrent adapters and applies each
complete SQL file transactionally. Nontransactional migrations require a separate
approved recovery design. Use the reviewed release's complete migration set and
preserve every released migration byte string. There is no automatic SQL down path.

Use explicit `run -e` options for the migration account; assigning `PDAA_DB_USER`
in the host shell does not override the service's configured administrator. For
the external database profile, the concrete maintenance sequence is:

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml run --rm --no-deps backup
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml stop -t 20 api worker
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml run --rm --no-deps \
  -e PDAA_DB_USER=pdaa_migrate -e PDAA_DB_PASSWORD_FILE=/run/secrets/migration-password operations migrate
```

Check each exit status before continuing. If backup fails, stop the procedure
before stopping services. If migration fails, keep API/worker stopped, inspect
the fixed diagnostic and follow the recovery procedure. A failed one-shot job
does not restart the runtime. After successful migration, start the reviewed
release and require healthy services and advancing worker progress:

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml up -d --wait --wait-timeout 120 api worker web
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml ps
```

Add `-f deploy/customer/bundled-database.yaml` to every command for the bundled
profile. Keep the same project name, env file and database volume. API requests
are unavailable while API/worker are stopped; the static web shell can remain
available. Plan the downtime from the actual migration duration and reference
load; the acceptance timeout is not a customer SLA.

An initial customer installation contains its customer record and operational
schema, with no demonstration portfolios, projects or access grants. Sign in using
the configured OIDC operator group to view platform settings. Operators have no
implicit project access; grant business scopes only to the intended user. Business
project ingestion/setup belongs to subsequent product increments. Keep secrets
in their files and use the nonsecret env file with `--env-file`, not shell `source`.

The controlled customer-composition acceptance uses these shipped files unchanged
with separate fixture identity services and identical application images in both
database profiles. It rehearses the current release's stop/migrate/recreate path,
including failed target confirmation, data/history preservation, audited grants
and revocation, encrypted backup and quarantined restore. A future release with
new migrations must supply its own upgrade evidence. See
CUSTOMER_COMPOSITION_VALIDATION.md under `docs/05-quality/` for scope and evidence.

The additive project-fact migration extends the database to fourteen business
tables. Release migration reapplies finite business-table privileges as
`pdaa_migrate`; an unchanged schema still requires that ownership. Preserve the
original migration file and use the reviewed release's complete migration list.
Source/evidence history rejects mutation, while access revisions advance whenever
source readers change. PROJECT_FACT_PERSISTENCE_VALIDATION.md describes the
separate populated-foundation upgrade and extended recovery checks.

## Restore drill and recovery

Stop any clients of the restore target. On the same dedicated cluster, create a new
empty database from `template0` through the customer's database administration
process. Retain the original source database. Use its reviewed existing restricted
roles; cross-cluster role reconstruction is not automated in this increment.

```sh
docker compose --env-file /srv/pdaa/customer.env -p pdaa-customer -f deploy/customer/compose.yaml run --rm \
  -e PDAA_DB_NAME=pdaa_restore -e PDAA_OPS_TARGET=database:5432/pdaa_restore \
  operations restore backup-REPLACE.pdaa
```

The job authenticates the entire archive before any target SQL, checks customer and
release metadata, rejects existing target objects, revokes PUBLIC/API/worker CONNECT
and checks for surviving sessions. It never terminates another client's session.
Restoration uses one pg_restore transaction, repairs table/function/type ownership
and grants, verifies customer/history, and keeps application connections denied.
The outbound guard also checks the database's quarantine marker and suppresses
dispatch while the marker is present.
If a single PostgreSQL autovacuum worker remains after the bounded final wait,
restore rolls back ownership and integrity validation, waits for zero other
sessions and retries that validation once. The already restored archive stays
in place under quarantine. Commit still requires a fresh zero-session check.
Any failure after quarantine leaves the target quarantined. Inspect and replace
only that failed drill target through the DBA process; never reset the source.
Provision/migrate cannot remove restore quarantine.

Verify row integrity, append-only audit, connector-secret decryption using the
separately retained key, Graphile ownership and absence of application sessions.
Do not start a worker on restored queue contents automatically. Promotion requires
the customer's incident/change procedure, explicit source/target choice, credential
review and later external-action reconciliation (STORY-036). There is deliberately
no automatic promotion command. A code-only rollback may use previous reviewed
API/worker/web images only after their compatibility with the retained schema is
explicitly validated. Keep operations tooling compatible with that schema: after
migration6, the previous five-migration/36-table operations image is not a valid
replacement for the current six-migration/39-table tooling. To recover the complete
previous image set after a data upgrade, retain the source and restore the
pre-upgrade archive into a separate quarantined target with its matching release;
promotion still requires the customer's explicit recovery procedure.

Limits: PostgreSQL 17 only; no point-in-time recovery or cross-cluster bootstrap;
backup jobs have a five-minute PostgreSQL client deadline and restore capacity is
bounded by the configured tmpfs. Validate capacity/RPO with customer-sized data.
