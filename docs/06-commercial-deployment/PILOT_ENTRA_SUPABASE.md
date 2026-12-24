# Pilot setup with Microsoft Entra sign-in and a Supabase database

This is the chosen setup for the first pilots (product owner decision,
24 December 2026): people sign in with Microsoft Entra ID, and the data lives in a
Supabase PostgreSQL 17 database. Read `PILOT_MODE.md` first for what pilot mode is.

Supabase provides the database only. The API, web app and worker run as one Node
service on a separate host; see "Hosting" in `PILOT_MODE.md`.

## People are identified by their Entra object ID

`OIDC_SUBJECT_CLAIM=oid` makes the product identify a person by the Entra object
ID in the token. The object ID never changes, is the same in every application of
the tenant, and is shown on the person's page in the Azure portal, so an
administrator can give access before the person signs in for the first time.
Email addresses are not used to identify people: Microsoft advises against it,
because an address can change or be reassigned.

Roles come from Entra app roles, which arrive in the token's `roles` claim.

## 1. Microsoft Entra: two app registrations

The quick way: open Azure Cloud Shell (Bash) in that tenant and run
`scripts/azure-entra-setup.sh https://<your app address>`. It creates both
registrations as described below, makes you the first administrator, and prints
the settings. It can be run again safely. The manual steps follow.

In the Azure portal, under Microsoft Entra ID, App registrations, in the tenant
that will hold the pilot users (invite people from a pilot company as guests).

**API registration** (for example "Delivery Agent API"), single tenant:

1. Expose an API: accept the Application ID URI `api://<API client ID>` and add
   one scope named `access` that admins and users can consent to.
2. App roles: create one role per product role, allowed member type
   Users/Groups, with these exact values: `system_admin`, `pmo_admin`,
   `project_manager`, `scrum_master`, `leadership`, `contributor`.
3. Manifest: set the requested access token version to 2, so tokens come from
   the v2.0 issuer below.
4. Enterprise applications, the same name: under Users and groups, give each
   person a role. Turn on "Assignment required" so only listed people can sign in.

**Web registration** (for example "Delivery Agent Web"), single tenant:

1. Authentication: add the platform "Single-page application" with the redirect
   address `<APP_ORIGIN>/auth/callback`.
2. API permissions: add the `access` scope of the API registration and grant
   admin consent.

Settings that follow from this (none of them is a secret):

```
OIDC_ISSUER=https://login.microsoftonline.com/<tenant ID>/v2.0
OIDC_JWKS_URI=https://login.microsoftonline.com/<tenant ID>/discovery/v2.0/keys
OIDC_CLIENT_ID=<Web client ID>
OIDC_AUDIENCE=<API client ID>
OIDC_SCOPE=openid profile api://<API client ID>/access
OIDC_SUBJECT_CLAIM=oid
OIDC_GROUPS_CLAIM=roles
OIDC_GROUP_ROLE_MAP={"system_admin":["system_admin"],"pmo_admin":["pmo_admin"],"project_manager":["project_manager"],"scrum_master":["scrum_master"],"leadership":["leadership"],"contributor":["contributor"]}
PILOT_ROLE_MAP={"sub:<object ID of the first PMO administrator>":["pmo_admin"]}
```

`PILOT_ROLE_MAP` is optional once app roles are assigned. Listing the first PMO
administrator there lets `pnpm pilot:setup` give that person the portfolio grant,
so they can see the portfolio at first sign-in. The key is `sub:` followed by the
identifier in use, which here is the object ID.

At first sign-in, check one token: the issuer must end in `/v2.0`, the audience
must be the API client ID, and `oid` and `roles` must be present.

## 2. Supabase: the database

1. Create a project in the region nearest the host. PostgreSQL 17 is required.
2. Connection string: in the project's Connect panel choose **Session pooler**
   (port 5432). It works from hosts that only have IPv4, and it keeps one
   session per connection, which the worker and the migrations need. Put it in
   `PDAA_DATABASE_URL` and end it with `?sslmode=require`.
3. Certificate: in Database settings, under SSL configuration, download the
   server root certificate. It is public, so commit it (for example as
   `certs/supabase-ca.crt`) and set `PDAA_DB_CA_FILE` to that path. Pilot mode
   always verifies the database certificate, so the connection fails without it.
4. Turn the Data API off: Integrations, Data API, "Enable Data API" off. This
   product never uses it.

Supabase gives its public API roles (`anon`, `authenticated`, `service_role`)
access to every new table in the `public` schema. `pnpm pilot:setup` removes that
access after the migrations and stops it for future tables. Turning the Data API
off as well means the tables are unreachable even if a grant is added by mistake.

The 57 migrations were applied as a database owner without superuser rights, as
on Supabase, and all passed. They were not yet run against a real Supabase
project; the first `pnpm pilot:migrate` does that.

## 3. Start

Set the values above together with the general ones in `.env.pilot.example`, then
follow "Hosting" in `PILOT_MODE.md`: build, `pnpm pilot:migrate`,
`pnpm pilot:setup`, `pnpm pilot:start`.

## Sources

- [Microsoft Entra access token claims reference](https://learn.microsoft.com/entra/identity-platform/access-token-claims-reference)
- [Microsoft Entra: validating claims](https://learn.microsoft.com/entra/identity-platform/claims-validation)
- [Supabase: connect to your database](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Supabase: securing your API](https://supabase.com/docs/guides/api/securing-your-api)
