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
