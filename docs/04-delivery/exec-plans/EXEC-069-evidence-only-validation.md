# EXEC-069 Validation for evidence-only changes

STORY-004, AC-MNT-002, NFR-MNT-004, TR-TEST-001 and TR-TEST-002.
The required Foundation and Documentation workflows still run for pull
requests that update the governance decision log or document control, an
existing Markdown ExecPlan, the implementation status, Atlas evidence or
the two traceability registries. When every change edits an existing regular
file in this scope, Foundation uses the evidence-only path. Documentation
validation and independent review cover the complete change. Foundation
runs the classifier from the tested base commit and checks the exact
prospective merge parents. Bases without the classifier use all Foundation
checks.

The documentation workflow validates these records. A pull request that changes
application code can skip only the standalone XLSX isolation job. This job stages its
own parser, deployment files and workbook fixtures. An existing regular-file
edit to API, web, data or domain source, non-fixture tests, the generated
OpenAPI or a file in the evidence-only scope cannot change that decoder context.
The packaged customer Excel bridge still covers interactions with the API,
browser and database. Changes outside the application list, including
build inputs, dependency files, decoder code and fixtures, run every job.
Additions, removals, mode changes and uncertain comparisons also run every job.

Existing regular-file edits limited to the three native engagement,
escalation and invitation HTTP test files, with optional evidence edits, run
the code and database/browser jobs. These files run through the native
database suite. The packaged acceptance image copies application packages
and its own acceptance scripts. The customer Excel bridge uses its own
fixtures. Neither packaged job consumes these three files, so both are
skipped on that pull request path. Mixed application or build changes use
their existing scope, and every main push still runs the packaged jobs.

Main retains every check and packaged release evidence. The Foundation
aggregate job requires a successful classification and checks its expected
code, database/browser, XLSX isolation, customer bridge and production
results for each path. Code checks
build the workspace once and then type-check the same workspace packages
against that build. Standalone `pnpm typecheck` still prepares its own inputs.

Verify the exact shadow acceptance and Atlas approval merge trees, a mixed
application and evidence change, a mixed workflow or dependency change,
additions, removals, an incorrect parent and a main push with the same
classifier. A workflow or classifier edit itself takes the full path.
Revert the classifier to restore the prior routing for acceptance records.

## Verification evidence

[PR #350](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/pull/350)
merged the reviewed classifier as `e6c79eea0a5c2a028d4d9d3891bb3e6b02030bd6`.
Fourteen Git routing checks passed locally. The exact PR #348 prospective
merge routed to evidence-only, the exact PR #349 prospective merge kept
application scope, and workflow, lockfile, mode and uncertain comparisons
kept full scope. [PR #350 Foundation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47656899657)
and [Documentation](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47656899738)
passed. The previous classifier ran a [27-minute packaged check for PR #348](https://github.com/APReddy-AutoBotz/Project-Delivery-Agent/actions/runs/47654028243/job/146096299996),
which contained only acceptance records.
