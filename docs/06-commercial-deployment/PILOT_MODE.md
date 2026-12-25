# Pilot mode

Pilot mode runs the product as a hosted service for one company's real data. It
sits between local development (sample data, fake sign-in) and the customer-hosted
package on the `enterprise-packaging` branch (containers, mounted secret files).

Set `DEPLOYMENT_MODE=pilot`. `.env.pilot.example` lists every setting.

## What pilot mode requires

The service refuses to start unless all of these hold:

- `NODE_ENV=production`, `DATA_MODE=customer` and `AUTH_MODE=oidc`. The development
  sign-in and the interactive API reference are off.
- `APP_ORIGIN`, `OIDC_ISSUER` and `OIDC_JWKS_URI` use HTTPS.
- TLS verification is on (`NODE_TLS_REJECT_UNAUTHORIZED=0` is refused).
- `SESSION_SECRET` is absent. It belongs to the development sign-in only.

`SHADOW_MODE` defaults to `true`, so nothing is written to Jira or sent by email
until that is switched on deliberately.

## Database

Give the hosted PostgreSQL 17 connection URL in `PDAA_DATABASE_URL`. The
connection always uses TLS and always verifies the server certificate. The URL
may end in `?sslmode=require`, `verify-ca` or `verify-full`, and may carry the
`channel_binding` option that some providers add; any other option is refused,
and so is a URL that tries to turn TLS off. If the provider signs with
its own certificate authority, save that public certificate in the repository or
on the host and point `PDAA_DB_CA_FILE` at it.

One database user owns the tables in a pilot. The separate API, worker, migration
and backup users belong to the customer-hosted package.

## Sign-in

Any sign-in service works if it issues signed access tokens (RS256 or ES256) for
an API audience that is different from the browser client id, and publishes its
keys at an HTTPS address. People get their roles in either of two ways:

- **From a groups claim.** `OIDC_GROUP_ROLE_MAP` maps group names to roles. Name
  the claim in `OIDC_GROUPS_CLAIM` when the service does not call it `groups`.
- **By name.** `PILOT_ROLE_MAP` gives roles to named people, for a service with
  no groups. A key is `sub:<token subject>` or `email:<address>`. An email key
  counts only when the token carries `email` and `email_verified: true`.

Example: `{"sub:auth0|64f1":["system_admin","pmo_admin"],"email:pm@firm.com":["project_manager"]}`

The roles are `system_admin`, `pmo_admin`, `project_manager`, `scrum_master`,
`leadership` and `contributor`. A role says what a person may do; which projects
they see comes from access grants, which a PMO administrator gives in the app.
Grants are recorded against the person's identifier: the token subject, or the
Microsoft Entra object ID when `OIDC_SUBJECT_CLAIM=oid`. An email address is
never used as the identifier.

The setup chosen for the first pilots, Microsoft Entra sign-in with a Supabase
database, is written out step by step in `PILOT_ENTRA_SUPABASE.md`.

## Portfolio CSV

A PMO administrator opens **Portfolio**, downloads the template, fills one row
per project and imports it. The same page then lists every project with its
flags. Code: `packages/domain/src/portfolio-csv.ts`,
`apps/api/src/portfolio-tracker-controller.ts`, `apps/web/src/portfolio-tracker.tsx`.

| Column | Required | What it becomes |
| --- | --- | --- |
| Project code | yes | The project code. Letters, digits, dots, dashes, underscores; up to 48. |
| Project name | yes | The project name. |
| Description | no | The project description. |
| Reported status | yes | Green, Amber, Red or Unknown. Rows marked Closed, Complete, Done or Cancelled are skipped. |
| Project manager, Project manager email | no | The project manager and the person who answers update requests. |
| Planned end date, Forecast end date | no | Project dates, and a "Project delivery" milestone due on the forecast date, or the planned date when there is no forecast. |
| Next milestone, Next milestone due date | no, but together | An open milestone. |
| Open blocker, Blocker raised date | no | An open issue, and the date it was raised. |
| Last update date, Last update note | no | A status-update fact dated on that day. |

Dates must be unambiguous: `2027-01-31`, `2027/01/31` or `31-Jan-2027`. A date
such as `05/01/2027` is refused, because it reads differently in different
countries. Up to 100 rows and 90,000 characters per file; commas or semicolons.

How the flags are worked out:

- **Overdue** and **Contradiction** come from the existing delivery check
  (`schedule-health@2`): an open milestone past its date is overdue and makes the
  calculated status Red. A contradiction is flagged when the reported status is
  better than the calculated one.
- **Old blocker** comes from the existing blocker-age rule (`blocker-age@1`), 14
  days by default. The import records, in the importer's name, that the file
  lists the project's open blockers. That statement is trusted for 35 days.
- **Stale** means the last update date is more than 14 days old.

Limits today: a project that already exists is not changed by a later import;
the update dates and blocker statements are readable by the person who
imported them; **Check again** re-runs the delivery check for every project.

## Update requests by email

A PMO administrator presses **Ask for an update** next to a project on the
**Portfolio** page. The project manager gets one email with a link, signs in,
and replies on the page. The administrator opens the project, sees the reply
under **Project update**, and the reply reader proposes a status and a forecast
date to confirm. Code: `scripts/pilot-update-requests.mjs`,
`apps/api/src/portfolio-update-request.ts`, `scripts/pilot-rehearsal.mjs`.

Settings (all on the host; the two marked secret must be entered as secrets):

| Setting | Example | What it is |
| --- | --- | --- |
| `PILOT_MAIL_HOST`, `PILOT_MAIL_PORT` | `smtp.azurecomm.net`, `587` | The mail server. Port 587 uses STARTTLS and 465 uses TLS; set `PILOT_MAIL_ENCRYPTION` to choose. The certificate is always verified. |
| `PILOT_MAIL_USERNAME`, `PILOT_MAIL_PASSWORD` (secret) | | The mail server sign-in. |
| `PILOT_MAIL_FROM` | `DoNotReply@….azurecomm.net` | The sender address. |
| `PILOT_PEOPLE` | `[{"email":"pm@example.com","subject":"<account ID>","timeZone":"Asia/Kolkata"}]` | Who can be sent a request: the email a tracker names them by, the account ID they sign in with (with Microsoft Entra, the object ID), and their time zone. Up to 200 people. |
| `PILOT_TIME_ZONE` | `Asia/Kolkata` | The company's time zone. |
| `PILOT_AI_ENDPOINT`, `PILOT_AI_MODEL`, `PILOT_AI_KEY` (secret) | `https://api.openai.com/v1/chat/completions` | Optional: the reply reader, an OpenAI-compatible chat completions address. |
| `PILOT_AI_REASONING_EFFORT` | `none` | Optional: sent to the model as `reasoning_effort`. Set `none` for a model that would otherwise reason before it answers. Leave it out for a model without that option. |
| `SHADOW_MODE`, `PDAA_SHADOW_CONNECTORS` | `false`, `jira` | Email is sent only when `SHADOW_MODE` is `false`. The service then refuses to start unless Jira stays in shadow mode. |

`pnpm pilot:setup` opens the database gate for update requests when the mail
settings are present. `pnpm pilot:start` writes the files the service reads
into a private temporary folder and removes them when it stops. Its first log
line says how many mailboxes and reply reviewers it found and whether email is
on. Change a setting, and the service must be restarted.

How it behaves:

- **Who is asked.** The project's manager, as named in the tracker. Import the
  project after the person is in `PILOT_PEOPLE`: the import stores a listed
  person by account ID, and anyone else by the email in the file, who cannot be
  asked. The person also needs an app role at the sign-in service and a grant on
  the project or its portfolio (Platform & access page).
- **When it is sent.** Within a few minutes, by the worker, which runs once a
  minute while the service is awake. Never on a Saturday or Sunday in the
  person's time zone; a request made then goes out on Monday.
- **What the email says.** A fixed sentence and the link. It carries no project
  name, status or other detail, and the link works only for the named person
  after they sign in.
- **Asking again** while a request is open sends nothing. A project cannot be
  asked within a minute of being imported or updated. Asking makes an update
  due now, by shortening the project's reporting window to the time since its
  last update (seven days at most).
- **The reply reader** is sent only lines that state a status or a forecast,
  such as `Status: Amber` and `Forecast: 2027-03-15`, and a status only when it
  is one of the words in `PILOT_AI_STATUS_VALUES` (by default Green, Amber, Red,
  On track, At risk, Off track, Delayed, Blocked, On hold, Complete, Completed).
  The rest of the reply never leaves the service. What it returns is shown as a
  suggestion; nothing is recorded until a person confirms it. A system
  administrator chooses the reader once on the Platform & access page; **Check**
  there tells whether it answers. The reader allows 400 tokens for the answer
  and waits five seconds, and a model that reasons first can spend both before
  it replies; `PILOT_AI_REASONING_EFFORT=none` switches the reasoning off. The
  job is to copy a stated status and date, so a small, fast model is enough.
  Without a reader, or when it gives nothing, the administrator types the
  status and forecast by hand.
- **Who reviews replies.** The people who hold a PMO administrator grant on
  every portfolio when the service starts. Restart the service after adding one.
- **A confirmed reply** is readable by the reviewers, the person who replied and
  the update service, so the request closes and the next request can show the
  earlier answer. A project manager who takes over later cannot read it until an
  administrator shares the earlier statement on the project page.

Rehearse the whole story on your own machine, with a fake mail server and a
fake AI endpoint and no outside account:

```sh
pnpm build
pnpm pilot:rehearse
```

It needs the `openssl` command and takes about seven minutes, most of it
waiting for the once-a-minute worker.

## Hosting

One service on one address is enough. In pilot mode the API also serves the
built web application, and `pnpm pilot:start` runs the API and the worker
together. Any host that runs a Node 24 web service with pnpm 11.19.0 works.

| Step on the host | Command |
| --- | --- |
| Build | `pnpm install --frozen-lockfile && pnpm build` |
| Before each start (release step) | `pnpm pilot:migrate && pnpm pilot:setup` |
| Start | `pnpm pilot:start` |
| Health check path | `/api/health/ready` |

The service listens on `API_PORT`, or on the host's `PORT` when `API_PORT` is
not set, on all interfaces. Give the host's public HTTPS address in
`APP_ORIGIN`, and register `<APP_ORIGIN>/auth/callback` as the redirect address
at the sign-in service. The build needs the development dependencies, so do not
install with `--prod`.

`pnpm pilot:setup` reads `PILOT_CUSTOMER_NAME` and `PILOT_PORTFOLIO_NAME`, and is
safe to run on every release. If the API stops, the service stops so the host
restarts it; the worker is restarted in place.

## Try it on your own machine

With the pilot settings in the environment and a reachable database:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pilot:migrate
pnpm pilot:setup
pnpm pilot:start
```

Open the address in `APP_ORIGIN`, or check `GET /api/health/ready`.
