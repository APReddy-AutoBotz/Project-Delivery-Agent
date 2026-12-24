# Pilot status

One file that says where the pilot track stands. Update it with every merged
step: move the step to "Done" with its date and one line of evidence, and keep
"Next" pointing at the single next step.

**Goal:** a hosted demo a company can try (the Atlas sample story plus "upload
your own CSV"), then the first three pilots.
**Decided by the product owner on 24 December 2026:** container packaging is
parked on the `enterprise-packaging` branch; CSV is the first real data source;
live Jira comes later; the product stays separate from Avala OS for now.

## Done

| Day | Step | Date | Evidence |
| --- | --- | --- | --- |
| 1 | Local development and CI no longer need Docker. `pnpm dev` starts PostgreSQL 17 (from the `embedded-postgres` package), the API, the worker and the web app, and stops them together. | 2026-12-24 | All 57 migrations applied to the embedded database; seed ran; `pnpm dev` served the web app, `/api/health/ready` returned ok, and the Atlas project manager signed in and listed projects. Lint, typecheck, build, architecture, contract, dependency and documentation checks pass; 193 unit-test files (2,526 tests) pass. |
| 1 | Container packaging parked. `enterprise-packaging` holds `main` as it was at `20194b0`. On this track the deploy folder, distribution and notice scripts, the Excel sandbox, the recovery rehearsal, the production acceptance run and their 14 test files are removed, and CI is two jobs. | 2026-12-24 | Same checks as above. |
| 2 | Pilot mode: `DEPLOYMENT_MODE=pilot` runs the service on real data with one database URL (TLS always verified), secrets from the environment, OIDC sign-in, and roles from a groups claim or from `PILOT_ROLE_MAP`. `pnpm pilot:setup` prepares a new database. See `docs/06-commercial-deployment/PILOT_MODE.md` and `.env.pilot.example`. | 2026-12-24 | Run in production mode against a TLS-only PostgreSQL and an HTTPS key endpoint: migrations applied, setup ran twice without change, the API and worker started, a signed token for a listed subject got its roles, a verified email got its role, an unlisted person got none, a missing or forged token got 401, and the development sign-in answered 404. 8 new unit tests. |
| 3 (code) | One service on one address: in pilot mode the API serves the built web app, and `pnpm pilot:start` runs the API and the worker. Hosting commands are in `docs/06-commercial-deployment/PILOT_MODE.md`. | 2026-12-24 | Started with only `PORT` set, against the TLS-only database: `/` and page routes returned the web app, hashed assets were cacheable, a missing asset and path-traversal attempts got 404, `/api/health/ready` was ok, a signed token got its roles, and the worker heartbeat showed as running. 2 new unit tests. |
| 3 (code) | Chosen setup: Microsoft Entra sign-in and a Supabase database. People are identified by their Entra object ID (`OIDC_SUBJECT_CLAIM=oid`), roles come from Entra app roles, and `pnpm pilot:setup` removes the Supabase public API roles' access to the tables. Steps in `docs/06-commercial-deployment/PILOT_ENTRA_SUPABASE.md`. | 2026-12-24 | All 57 migrations apply as a database owner without superuser rights, as on Supabase. The access-closing statements took 658 grants to the public API roles down to 0, and a new table got none. 1 new unit test for object-ID sign-in with app roles. |

CI on pull request #413 (Node 24, no Docker) ran the parts that could not run
in the first workspace: `pnpm db:migrate` through Prisma, `pnpm db:seed` and
`pnpm test:integration`, the browser tests and the Atlas browser story all pass
on the embedded database.

Still open for day 2: nobody has signed in through a browser yet. That is the
last step of day 3 below.

## Next

**Day 3, hosting.** Decided on 24 December 2026: free plans only. Microsoft
Entra for sign-in, Render for the service, Neon for the database (the Supabase
free plan had no project slot left, and Supabase cannot run the Node service).

Set up so far:

| Part | What exists |
| --- | --- |
| Service | Render free web service `delivery-agent-pilot` in Singapore, at `https://delivery-agent-pilot.onrender.com`. Builds branch `pilot/entra-supabase` with `pnpm install --frozen-lockfile --prod=false && pnpm run build`, starts with `pnpm pilot:migrate && pnpm pilot:setup && pnpm pilot:start`, health check `/api/health/ready`. Render reads the public repository by URL, so a new commit needs **Manual Deploy**. |
| Database | Neon free project `project-delivery-agent-pilot` in Singapore, PostgreSQL 17, database `pdaa`. |
| Sign-in | Entra app registrations "Delivery Agent API" and "Delivery Agent Web", created by `scripts/azure-entra-setup.sh` in Azure Cloud Shell. The owner's account holds `system_admin` and `pmo_admin`. |
| Settings | The mode, address, portfolio and sign-in settings are saved on the Render service. The sign-in address answers with the expected issuer. |

Still to do, in order:

1. The owner adds two secret settings on the Render service: `PDAA_DATABASE_URL`
   (Neon's direct connection string, pooling off) and `ENCRYPTION_KEY`
   (32 random bytes, base64).
2. Manual Deploy, then read the logs. Not yet known: whether the build and the
   service fit the free instance (512 MB, 0.1 CPU), and whether Neon's
   certificate verifies with Node's default authorities.
3. Open the address, check the health page, and sign in with Microsoft.

Done when the public HTTPS link opens, the health check is green, and a real
person signs in and sees the pilot portfolio. The first deploy stopped at
`Pilot database requires PDAA_DATABASE_URL`, as expected before step 1.

Free-plan limits to remember: the Render service sleeps after 15 minutes
without visitors and takes about a minute to wake, so open the link a minute
before a demo. Render's free hours are shared across the workspace.

## After that

| Day | Step | Done when |
| --- | --- | --- |
| 4 | Real data in: CSV template and import on the hosted app | A 20-project CSV shows stale, overdue and contradiction flags |
| 5 | Real messages out: email for update requests, AI reply reader connected | An owner gets the email, replies on the link, and the PM sees proposed facts |
| 6 | Demo polish: demo workspace, reset button, three demo sign-ins, plain wording | Someone new follows the story without help |
| 7 | Dry run on the hosted link, fix what breaks, record the three-minute video | The video is recorded from the hosted link |

Jira reading follows when the first pilot asks for it. It needs OD-013 and
OD-014 in `docs/00-governance/OPEN_DECISIONS.md` closed first.

## Open decisions for the owner

- AI model for reading replies, with a monthly spend cap, and the sending email domain (day 5).
- A short product name for outreach.

## Known leftovers

- `scripts/acceptance/` still holds test helpers mixed with a few container-era
  scripts. Tests import many of them, so they stay until they can be sorted.
- `THIRD_PARTY_NOTICES.md` and several documents under `docs/` still describe
  the container packaging. They are accurate for the `enterprise-packaging` branch.
- Excel import only works inside the parked container sandbox. CSV import is the
  supported path.
