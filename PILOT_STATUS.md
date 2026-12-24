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

Not yet run on this track, because they need a machine that can download
Prisma's schema engine and a browser: `pnpm db:migrate` through Prisma (the
migrations were applied with `psql` instead), `pnpm test:integration`,
`pnpm demo:atlas` and `pnpm test:e2e`. Run these four first on the owner's
machine or in CI.

## Next

**Day 2: pilot mode.** A third run mode beside "local" and "customer", for real
data on a hosted service:

- one database URL from the environment (no loopback-only guard, no password files);
- secrets from environment variables;
- the existing OIDC sign-in pointed at a hosted sign-in service, roles from its groups claim;
- `SHADOW_MODE` stays on for Jira writes.

Done when a real person signs in with their email and sees their projects.

## After that

| Day | Step | Done when |
| --- | --- | --- |
| 3 | Host it: one Node service for API and web build, the worker beside it, a hosted PostgreSQL | A public HTTPS link opens and the health page is green |
| 4 | Real data in: CSV template and import on the hosted app | A 20-project CSV shows stale, overdue and contradiction flags |
| 5 | Real messages out: email for update requests, AI reply reader connected | An owner gets the email, replies on the link, and the PM sees proposed facts |
| 6 | Demo polish: demo workspace, reset button, three demo sign-ins, plain wording | Someone new follows the story without help |
| 7 | Dry run on the hosted link, fix what breaks, record the three-minute video | The video is recorded from the hosted link |

Jira reading follows when the first pilot asks for it. It needs OD-013 and
OD-014 in `docs/00-governance/OPEN_DECISIONS.md` closed first.

## Open decisions for the owner

- Hosted sign-in service (needed for day 2).
- Where the app and database are hosted (day 3).
- AI model for reading replies, with a monthly spend cap, and the sending email domain (day 5).
- A short product name for outreach.

## Known leftovers

- `scripts/acceptance/` still holds test helpers mixed with a few container-era
  scripts. Tests import many of them, so they stay until they can be sorted.
- `THIRD_PARTY_NOTICES.md` and several documents under `docs/` still describe
  the container packaging. They are accurate for the `enterprise-packaging` branch.
- Excel import only works inside the parked container sandbox. CSV import is the
  supported path.
