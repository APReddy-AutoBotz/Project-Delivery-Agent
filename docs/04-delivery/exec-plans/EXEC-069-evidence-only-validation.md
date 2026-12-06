# EXEC-069 Validation for evidence-only changes

STORY-004, AC-MNT-002, NFR-MNT-004, TR-TEST-001 and TR-TEST-002.
The required Foundation and Documentation workflows still run for pull
requests that update the implementation status, Atlas evidence or the two
traceability registries. Foundation runs the classifier from the tested base
commit. It checks the exact prospective merge parents and recognizes changes
to existing regular files on that list. Bases without the classifier use all
Foundation checks.

The documentation workflow validates these records. An application pull
request can skip only the standalone XLSX isolation job. This job stages its
own parser, deployment files and workbook fixtures. An existing regular-file
edit to API, web, data or domain source, non-fixture tests, an ExecPlan, the
generated OpenAPI or an evidence record cannot change that decoder context.
The packaged customer Excel bridge still covers interactions with the API,
browser and database. Changes outside the application list, including
build inputs, dependency files, decoder code and fixtures, run every job.
Additions, removals, mode changes and uncertain comparisons also run every job.

Main retains every check and packaged release evidence. The Foundation
aggregate job requires a successful classification and checks its expected
code, database/browser and XLSX isolation results for each path. Code checks
build the workspace once and then type-check the same workspace packages
against that build. Standalone `pnpm typecheck` still prepares its own inputs.

Verify an exact documentation candidate, an application edit with supporting
records, a mixed decoder or dependency change, a removed file, an incorrect
parent and a main push with the same classifier. The workflow
change itself takes the full path. Revert the workflow and classifier to
restore the earlier behavior.
