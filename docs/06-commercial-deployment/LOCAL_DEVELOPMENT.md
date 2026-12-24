# Local foundation development

This increment runs synthetic data on one workstation. Node 24 and pnpm 11.19.0
are the only prerequisites. Docker is not needed: the local database is the
PostgreSQL 17 shipped by the `embedded-postgres` package, and the commands
below start and stop it themselves. It does not connect Jira, email or AI.

From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm setup:local
pnpm build
pnpm db:migrate
pnpm db:seed
pnpm dev
```

Open http://localhost:5173. Project manager and leadership accounts see Atlas;
the platform operator sees service health and access administration, and has no
implicit project access. All three are explicit synthetic development identities.
API reference: http://localhost:3001/api/docs (development only).

`pnpm dev` starts the database, API, worker and web together and stops them
together on Ctrl+C. `pnpm db:migrate`, `pnpm db:seed`, `pnpm test:integration`
and `pnpm demo:atlas` start the database when it is not already running and
stop it again when they finish. `pnpm db:start` runs the database alone. Its
data lives in `.postgres.local`, which Git ignores; delete that folder for a
clean database. A PostgreSQL 17 you already run on 127.0.0.1:55432 with the
`.env` user and password is used as it is.

The initial build generates the Prisma client. Restart `pnpm dev` after API or
worker changes and rebuild first; Vite reloads web changes. Local ports are 5173
(web), 3001 (API), and 55432 (PostgreSQL). They bind to loopback. The background
heartbeat runs every minute; health may show unavailable until its first run.

`setup:local` creates a private ignored `.env` with random secrets and preserves
an existing file. `PDAA_DATABASE_URL` is specific to this app; an ambient
`DATABASE_URL` is ignored. Local commands read the explicit `.env`, require
synthetic development, and reject remote hosts, alternate ports, database URL
options and unexpected database names before opening a connection. Do not share
the `.env`, test traces or credential-bearing environment dumps.

## Atlas approval demo

With `pnpm build` complete, run `pnpm demo:atlas`.
The harness creates a disposable synthetic database and prints the owner's
invitation URL on port 5174. Sign in as the Atlas contributor and record
“Access is still pending from Infrastructure.” Select **Access pending**
and choose **Confirm for PM review**. Sign out, open the app home page, and
sign in as the project manager. Select **Review Atlas comment** in the action
queue to review the ATLAS-248 comment. Edit the proposed text if needed, then
record the demo decision. After approval, select
**Record simulated comment** to see the receipt and fixture revision. Choose
a forecast confidence and select **Confirm API access caused the delay** to
record the PM assessment. Sign out, then sign in as Leadership to ask
**Why is Atlas delayed?** and inspect the cited schedule, late integration
start, synthetic Jira blocker, owner reply, captured PM escalation, simulated
comment receipt and PM assessment. Choose **Save draft snapshot** to freeze the
schedule, owner reply, comment receipt and PM assessment. Open **Leadership email preview** or choose
**Download editable PowerPoint** and check the shared snapshot ID. The draft
reopens for the same leadership user while the originating capture is accessible.
Choose **Request final approval**, sign out, and sign in as the Atlas project manager.
Open **Final report approval**, select **Approve final report**, then choose
**Distribute to Atlas Leadership**. Sign out, sign in as Leadership, and open
**Distributed report** to view the receipt and download the same approved
PowerPoint.

Stop the harness with Ctrl+C.

## Validation

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:integration
pnpm exec playwright install chromium
# Keep pnpm dev running in another terminal:
pnpm test:e2e
python scripts/validate_documentation.py
python -m unittest discover -s scripts -p "test_*.py"
pnpm audit --audit-level high
```

Integration checks create a fresh `pdaa_test_<timestamp>` database, apply the
migration twice, seed synthetic data and run live API tests. Databases remain
available for inspection. Test artifacts are ignored. The backup and restore
rehearsal and the container acceptance run are parked on the
`enterprise-packaging` branch.

Stop the development command with Ctrl+C; the database stops with it and keeps
its data. Revert a code
change through Git; recover database state into a separate database before
switching an application connection. No destructive down migration is supplied.

## Customer deployment prerequisites

The container images, Compose files and their acceptance checks are parked on
the `enterprise-packaging` branch. The notes below describe the configuration
that packaging expects.

Production OIDC mode validates issuer, audience, signature and required claims;
it maps only configured groups. Set `AUTH_MODE=oidc`, `NODE_ENV=production`,
`DATA_MODE=customer`, `CUSTOMER_ID`, `PDAA_DATABASE_URL`, `OIDC_ISSUER`,
`OIDC_JWKS_URI`, `OIDC_AUDIENCE`, `OIDC_CLIENT_ID`, `OIDC_GROUP_ROLE_MAP`,
`APP_ORIGIN`, `ENCRYPTION_KEY` and `SESSION_SECRET` through customer secret/config
management. Keep `SHADOW_MODE=true`. The encryption key is 32 random bytes encoded
as base64. The development identity secret is separate. OIDC endpoints and
production browser origin require HTTPS. The browser uses authorization code
with PKCE and keeps access tokens in memory; register `/auth/callback` at the
customer origin. Refresh is manual sign-in in this increment. Global roles and
scoped grants are separate; granting a scoped admin role does not confer global
administration.

This is configuration guidance, not a validated production package. Real IdP
interoperability, API-specific token scope configuration, ingress TLS, separate
migration/runtime DB roles, key rotation, hardened application containers,
resource limits, image scans and complete distribution notices remain required
before customer use. The local PostgreSQL owner account is for synthetic tests.
