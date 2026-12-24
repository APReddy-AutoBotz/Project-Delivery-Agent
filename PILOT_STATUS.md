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
| 3 (hosting) | Live on free plans: Render web service `delivery-agent-pilot` (Singapore), Neon PostgreSQL 17 project `project-delivery-agent-pilot` (Singapore, database `pdaa`), Microsoft Entra sign-in through the app registrations "Delivery Agent API" and "Delivery Agent Web" made by `scripts/azure-entra-setup.sh`. Steps in `docs/06-commercial-deployment/PILOT_ENTRA_SUPABASE.md`, last section. | 2026-12-24 | Deploy of `76e600f` succeeded: all 57 migrations applied on Neon over verified TLS, `pnpm pilot:setup` reported the customer, the portfolio and 1 PMO administrator grant, and the worker and API started on the free instance. `https://delivery-agent-pilot.onrender.com/api/health/ready` returned ok. The owner's Microsoft account signed in through the browser, the Create project form offered the "Client delivery" portfolio, and Platform & access showed the database connected, the worker running and shadow mode on. |
| 4 | Real data in. A PMO administrator opens **Portfolio**, downloads a CSV template, imports one row per project, and sees every project with its flags: reported status better than the dates support, overdue milestones, old blockers and stale updates. No new tables; each row goes through the existing project, fact, authority and health-assessment code. Columns and rules are in `docs/06-commercial-deployment/PILOT_MODE.md`, "Portfolio CSV". | 2026-12-24 | On `https://delivery-agent-pilot.onrender.com`, signed in with Microsoft: the 20-project sample was previewed (20 of 20 ready) and imported (20 imported, about one a second), and the Portfolio page showed 20 projects, 4 contradictions, 6 with something overdue, 5 with an old blocker and 4 with a stale update. **Check again** re-ran the checks. 15 new unit tests; 196 test files (2,553 tests) pass; CI on pull request #417 passed, browser tests included. |

CI on pull request #413 (Node 24, no Docker) ran the parts that could not run
in the first workspace: `pnpm db:migrate` through Prisma, `pnpm db:seed` and
`pnpm test:integration`, the browser tests and the Atlas browser story all pass
on the embedded database.

## Next

**Day 5: real messages out.** Email for update requests, and the AI reply
reader connected. Decided by the owner on 24 December 2026: email goes out
through Azure Communication Services in the owner's Azure subscription, and an
OpenAI key reads the replies. No bring-your-own-key option for now.

What the code needs (none of it is built yet). The update-request path was
traced on 24 December 2026; these are the gates it has to pass, in order:

1. **Settings.** `packages/platform/src/config.ts` reads five JSON files:
   `PROJECT_UPDATE_TASK_KEYS_FILE`, `PROJECT_UPDATE_ZONES_FILE`,
   `PROJECT_UPDATE_CAPTURE_FILE`, `PROJECT_UPDATE_SMTP_FILE`, and a reply
   provider catalogue (`PDAA_REPLY_PROVIDER_CATALOG_FILE`). It also needs
   `PROJECT_UPDATE_SERVICE_SUBJECT` and `INTERNAL_API_URL` (loopback HTTP is
   already allowed in pilot mode). Simplest route: `scripts/pilot-start.mjs`
   writes those files into a private temporary folder from a few environment
   settings (SMTP host, port, username, from address, password; AI endpoint,
   model, key; a people list) and derives the task key from `ENCRYPTION_KEY`.
2. **Shadow mode.** Email is sent only when `SHADOW_MODE=false`. Set
   `PDAA_SHADOW_CONNECTORS=jira` with it so Jira stays in shadow
   (`packages/platform/src/outbound.ts`).
3. **Issuance gate.** `ProjectUpdateIssuanceGate` must be enabled (revision
   above 0 with an audit event), and the capture file's `issuanceEpoch` must
   equal the gate's. `scripts/pilot-setup.mjs` creates the row but does not
   enable it.
4. **People.** The emailed link asks the recipient to sign in, and the owner of
   a request is a subject, which in the pilot is a Microsoft account ID. The
   CSV names a project manager by email. A people list (email, account ID,
   time zone) should drive three things: the owner subject stored at import,
   the SMTP file's approved recipients, and the recipient time zones.
5. **Recipient rights.** The owner must hold the `RESPONSIBLE_OWNER`
   responsibility on the project, an access grant on it with a role the
   request accepts (`updateRecipientGrantRoles` in
   `packages/data/src/project-updates.ts`), and an app role in Entra.
6. **A due update.** A request is created only for an open obligation:
   `activateEngagement` assesses the project and returns nothing unless an
   update is due. Human statements count from when they were recorded, so a
   newly imported project is not due until its freshness window has passed.
   The "ask for an update" action needs a policy whose window makes the
   project due now.
7. **Sending.** The worker calls the API every minute
   (`project_update_engagement_dispatch`), and the API sends through
   `createProjectUpdateMailSender`. Stage timing follows business days, quiet
   hours and the recipient's time zone.
8. **Reply reader.** `customerReplyRuntime` in
   `packages/platform/src/reply-interpreter.ts` must allow pilot mode. Customer
   data goes through the provider catalogue and a provider chosen on the
   Platform & access page. The reader sends the model only lines that already
   state a status or forecast explicitly.

Test it first on a developer machine against a fake mail server, with the
pilot harness (TLS PostgreSQL and a local key endpoint), before touching Render.

Azure side, created on 24 December 2026 with `scripts/azure-email-setup.sh` in
resource group `delivery-agent-pilot`: communication service
`delivery-agent-pilot-c29823b1`, email service
`delivery-agent-pilot-email-c29823b1`, and the app registration "Delivery Agent
Mail". The mail settings are: host `smtp.azurecomm.net`, port 587 with
STARTTLS, username `delivery-agent-pilot`, from address
`DoNotReply@71c3772c-ed0a-4ac7-a549-4bef7d52f583.azurecomm.net`. The password
is a client secret of "Delivery Agent Mail" that the owner makes and pastes
into Render; none exists yet. No email has been sent through it. The
Azure-provided sender domain allows 5 emails a minute and 10 an hour.

Known gaps to close on the way (found on day 4):

- Importing a file again does not update projects that already exist. A weekly
  tracker export needs that.
- The imported update dates and blocker statements can be read only by the
  person who imported them. A leadership sign-in needs to see them too.
- The project manager is stored by email address, but people sign in by their
  Microsoft account ID. Update requests need the two matched.
- The sample Atlas story runs only in local sample mode. The hosted demo shows
  the Portfolio page and the imported projects.

Hosting facts to remember:

- Render deploys the branch `pilot/portfolio-csv` (changed from
  `pilot/entra-supabase` on 24 December 2026). It reads the public repository
  by URL, so a new commit needs **Manual Deploy** on the `delivery-agent-pilot`
  service. After the pull requests merge, point the service at `main`.
- The free instance sleeps after 15 minutes without visitors and takes about a
  minute to wake. Render's free hours are shared across the workspace.
- Settings live on the Render service. `PDAA_DATABASE_URL` and `ENCRYPTION_KEY`
  are secrets the owner entered; they are in no file.
- More people: assign them an app role on "Delivery Agent API" in Entra, then
  grant a project or portfolio on the Platform & access page.
- The hosted workspace holds the 20 sample projects (codes `CRM-01` to
  `OPS-20`). There is no delete or reset yet; that is day 6.

## After that

| Day | Step | Done when |
| --- | --- | --- |
| 5 | Real messages out: email for update requests, AI reply reader connected | An owner gets the email, replies on the link, and the PM sees proposed facts |
| 6 | Demo polish: demo workspace, reset button, three demo sign-ins, plain wording | Someone new follows the story without help |
| 7 | Dry run on the hosted link, fix what breaks, record the three-minute video | The video is recorded from the hosted link |

Jira reading follows when the first pilot asks for it. It needs OD-013 and
OD-014 in `docs/00-governance/OPEN_DECISIONS.md` closed first.

## Open decisions for the owner

- Which inbox receives the test update requests (day 5).
- A short product name for outreach.

## Known leftovers

- `scripts/acceptance/` still holds test helpers mixed with a few container-era
  scripts. Tests import many of them, so they stay until they can be sorted.
- `THIRD_PARTY_NOTICES.md` and several documents under `docs/` still describe
  the container packaging. They are accurate for the `enterprise-packaging` branch.
- Excel import only works inside the parked container sandbox. CSV import is the
  supported path.
