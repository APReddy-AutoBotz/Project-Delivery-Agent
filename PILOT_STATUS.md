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
| 5 (code) | Real messages out. On **Portfolio**, a PMO administrator presses **Ask for an update**; the project manager gets one email with a sign-in link and replies on the page; the administrator sees the reply on the project page with the facts the AI reader proposes, and confirms them. Switched on by host settings (`PILOT_MAIL_*`, `PILOT_PEOPLE`, `PILOT_TIME_ZONE`, `PILOT_AI_*`, `SHADOW_MODE=false` with `PDAA_SHADOW_CONNECTORS=jira`); `pnpm pilot:setup` opens the issuance gate and `pnpm pilot:start` writes the settings files. No new tables. See `docs/06-commercial-deployment/PILOT_MODE.md`, "Update requests by email". | 2026-12-24 | `pnpm pilot:rehearse` on a developer machine, in pilot mode against a TLS-only PostgreSQL, a local key endpoint, a fake mail server (STARTTLS, sign-in required) and a fake AI endpoint: 30 checks passed. Two owners were asked and got one email each, with a link and no project details; a reply was read into a status and a forecast, the reader was sent those two lines only, both were confirmed and the request closed; one person acted as administrator, owner and reviewer; a second request a minute later showed the earlier answer; asking twice sent nothing extra. 16 new unit tests; 197 test files (2,569 tests) pass, with lint, typecheck, build and the architecture, contract and documentation checks. The Ask for an update button was checked in a browser in local sample mode. **Not done yet: nothing has been sent through Azure, and the hosted service still runs the day 4 build.** |

CI on pull request #413 (Node 24, no Docker) ran the parts that could not run
in the first workspace: `pnpm db:migrate` through Prisma, `pnpm db:seed` and
`pnpm test:integration`, the browser tests and the Atlas browser story all pass
on the embedded database.

## Next

**Day 5, hosted: switch update requests on at Render and send one real email.**
The code is on `pilot/portfolio-csv`. These steps need the owner's accounts:

1. Azure portal, app registration "Delivery Agent Mail", Certificates & secrets:
   make a client secret and copy its value. That is the mail password.
2. Render, service `delivery-agent-pilot`, Environment. Add all of these in
   one save, and only once both secrets are in hand: with some mail settings
   present and others missing, the service refuses to start.
   - `PILOT_MAIL_HOST=smtp.azurecomm.net`, `PILOT_MAIL_PORT=587`,
     `PILOT_MAIL_USERNAME=delivery-agent-pilot`,
     `PILOT_MAIL_FROM=DoNotReply@71c3772c-ed0a-4ac7-a549-4bef7d52f583.azurecomm.net`
   - `PILOT_MAIL_PASSWORD` (secret): the client secret from step 1
   - `PILOT_TIME_ZONE` and `PILOT_PEOPLE` are already set (24 December 2026):
     the owner's test inbox, tied to the owner's Microsoft account, in
     `Asia/Kolkata`. The inbox address is kept out of this public file.
   - `PILOT_AI_ENDPOINT=https://api.openai.com/v1/chat/completions`,
     `PILOT_AI_MODEL=gpt-6-luna`, `PILOT_AI_REASONING_EFFORT=none`,
     `PILOT_AI_KEY` (secret). GPT-6 Luna is OpenAI's smallest current model
     and is enough for copying a stated status and date. It reasons at medium
     effort unless told otherwise, which is why the effort is set to none.
   - `SHADOW_MODE=false` and `PDAA_SHADOW_CONNECTORS=jira`
3. **Manual Deploy**. The log should say "Update requests enabled." and then
   "Update requests: 1 mailbox(es), 1 reply reviewer(s), reply reader
   configured, email on."
4. In the app: Platform & access, choose the reply reader and press Check.
   Portfolio, import one new row whose project manager email is the test
   inbox (the 20 sample projects name other managers and cannot be asked). Wait a minute, press **Ask for an update**, and keep the
   page open for a few minutes so the free instance stays awake to send.
5. Open the email (check spam: it comes from an Azure-provided address), follow
   the link, reply with `Status: …` and `Forecast: YYYY-MM-DD` lines, then open
   the project and confirm the proposed facts.

Azure side, created on 24 December 2026 with `scripts/azure-email-setup.sh` in
resource group `delivery-agent-pilot`: communication service
`delivery-agent-pilot-c29823b1`, email service
`delivery-agent-pilot-email-c29823b1`, and the app registration "Delivery Agent
Mail". The Azure-provided sender domain allows 5 emails a minute and 10 an hour.

Then **day 6: demo polish** (see the table below).

Known gaps to close on the way (found on days 4 and 5):

- Importing a file again does not update projects that already exist. A weekly
  tracker export needs that. It also means a project imported before its
  manager was added to `PILOT_PEOPLE` cannot be asked for an update.
- The imported update dates and blocker statements can be read only by the
  person who imported them. A leadership sign-in needs to see them too.
- An update request has one stage: the first email. Reminders and escalation to
  a manager exist in the code but the Ask for an update action does not set
  them, and they have not been rehearsed.
- The Portfolio page does not show which projects have an open request or an
  unread reply; the administrator opens the project to see it.
- A project manager who takes over a project cannot read the replies confirmed
  before them, so their first request waits until an administrator shares the
  earlier statement on the project page.
- A PMO administrator added while the service runs can review replies only
  after a restart. Settings changes also need a restart.
- The free Render instance sleeps after 15 minutes; a request made just before
  it sleeps is sent when the service next wakes.
- The sample Atlas story runs only in local sample mode. The hosted demo shows
  the Portfolio page and the imported projects.

Hosted state on 24 December 2026: the service runs commit `cfed254` (day 5
code and a Portfolio table that stays readable in a narrow window) with update
requests off, because no mail settings are set. Health is ok, the owner signs
in, and Portfolio lists the 20 sample projects with their flags.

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
| 5 (hosted) | Switch update requests on at Render and send one real email | The owner's Gmail inbox gets the email, the reply is made on the link, and the proposed facts show on the hosted project page |
| 6 | Demo polish: demo workspace, reset button, three demo sign-ins, plain wording | Someone new follows the story without help |
| 7 | Dry run on the hosted link, fix what breaks, record the three-minute video | The video is recorded from the hosted link |

Jira reading follows when the first pilot asks for it. It needs OD-013 and
OD-014 in `docs/00-governance/OPEN_DECISIONS.md` closed first.

## Open decisions for the owner

- A short product name for outreach.

## Known leftovers

- `scripts/acceptance/` still holds test helpers mixed with a few container-era
  scripts. Tests import many of them, so they stay until they can be sorted.
- `THIRD_PARTY_NOTICES.md` and several documents under `docs/` still describe
  the container packaging. They are accurate for the `enterprise-packaging` branch.
- Excel import only works inside the parked container sandbox. CSV import is the
  supported path.
