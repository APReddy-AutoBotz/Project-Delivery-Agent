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
may end in `?sslmode=require`, `verify-ca` or `verify-full`; any other option is
refused, and so is a URL that tries to turn TLS off. If the provider signs with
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
Grants are recorded against the token subject.

## First start

With the pilot settings in the environment:

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pilot:migrate   # applies the database migrations
pnpm pilot:setup     # creates the customer, one portfolio and the PMO administrators' grants
node apps/api/dist/main.js
node apps/worker/dist/main.js
```

`pnpm pilot:setup` reads `PILOT_CUSTOMER_NAME` and `PILOT_PORTFOLIO_NAME`, and is
safe to run again. Check `GET /api/health/ready`, then sign in.
