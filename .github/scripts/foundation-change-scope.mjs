import { execFileSync } from "node:child_process";

const evidencePaths = new Set([
  "docs/00-governance/DECISION_LOG.md",
  "docs/00-governance/DOCUMENT_CONTROL.md",
  "docs/04-delivery/IMPLEMENTATION_STATUS.md",
  "docs/05-quality/ATLAS_RELEASE_EVIDENCE.md",
  "requirements/traceability/stories.yaml",
  "requirements/traceability/tests.yaml",
]);
// Neither standalone decoder runner stages application code or these supporting edits.
const applicationSource = /^(?:apps\/(?:api|web)|packages\/(?:data|domain))\/src\/.+\.(?:ts|tsx|css)$/u;
const applicationTest = /^tests\/(?!fixtures\/).+\.(?:test|spec)\.ts$/u;
// These suites run in test-database.mjs and are outside both packaged harnesses.
const nativeEngagementTests = new Set([
  "tests/project-update-engagement.integration.test.ts",
  "tests/project-update-escalation.integration.test.ts",
  "tests/update-invitation-http.integration.test.ts",
]);
const executionPlan = /^docs\/04-delivery\/exec-plans\/[^/]+\.md$/u;
function isEvidencePath(path) {
  return evidencePaths.has(path) || executionPlan.test(path);
}

function isApplicationPath(path) {
  return isEvidencePath(path) || path === "docs/03-architecture/OPENAPI_FOUNDATION.json" ||
    applicationSource.test(path) || applicationTest.test(path);
}
const sha = /^[0-9a-f]{40}$/u;
const regularEdit = /^:100644 100644 [0-9a-f]+ [0-9a-f]+ M$/u;
const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

function classify(event, base, head) {
  if (event !== "pull_request" || !sha.test(base ?? "") || !sha.test(head ?? "")) return "full";
  try {
    if (git("rev-parse", "--verify", "HEAD^1").trim() !== base || git("rev-parse", "--verify", "HEAD^2").trim() !== head)
      return "full";
    const entries = git("diff", "--raw", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-z", base, "HEAD", "--").split("\0");
    if (entries.pop() !== "" || entries.length === 0 || entries.length % 2 !== 0) return "full";
    const paths = [];
    for (let index = 0; index < entries.length; index += 2) {
      if (!regularEdit.test(entries[index])) return "full";
      paths.push(entries[index + 1]);
    }
    if (paths.every(isEvidencePath)) return "evidence-only";
    if (paths.every((path) => nativeEngagementTests.has(path) || isEvidencePath(path))) return "native-test";
    return paths.every(isApplicationPath) ? "application" : "full";
  } catch {
    return "full";
  }
}

process.stdout.write(classify(...process.argv.slice(2)) + "\n");
