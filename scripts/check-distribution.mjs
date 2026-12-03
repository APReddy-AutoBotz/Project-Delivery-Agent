import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertReleaseReady,
  verifyEvidenceFiles,
} from "./distribution/evidence.mjs";
import { verifyGoNoticeReports } from "./distribution/go-notices.mjs";
import { verifyNpmNoticeReports } from "./distribution/npm-notices.mjs";
import { verifyNodeComponentReports } from "./distribution/node-components.mjs";
import { verifyNodeSupplementReports } from "./distribution/node-supplemental.mjs";
import { verifyNodeResourceReports } from "./distribution/node-resources.mjs";
import { verifyNodeSourceReports } from "./distribution/node-resource-sources.mjs";
import { verifyDispositionReport } from "./distribution/vulnerability-dispositions.mjs";
import { verifyReleaseApproval } from "./distribution/release-approval.mjs";

try {
  const [option, ...parameters] = process.argv.slice(2);
  const evidenceOnly = option === "--evidence-only" && parameters.length === 0;
  const signedRelease =
    option === "--release-approval" && parameters.length === 4;
  if (option !== undefined && !evidenceOnly && !signedRelease)
    throw new Error("Unknown or incomplete distribution check option");

  const evidenceBytes = readFileSync("artifacts/distribution-evidence.json");
  const report = JSON.parse(evidenceBytes.toString("utf8"));
  if (!/^pdaa-distribution-\d+-[a-f0-9]{8}$/u.test(report.runId))
    throw new Error("Invalid distribution evidence run ID");
  const evidenceDirectory = join("artifacts", report.runId);
  verifyEvidenceFiles(evidenceDirectory, report);
  verifyGoNoticeReports(evidenceDirectory, report);
  verifyNpmNoticeReports(evidenceDirectory, report);
  verifyNodeComponentReports(evidenceDirectory, report);
  verifyNodeSupplementReports(evidenceDirectory, report);
  verifyNodeResourceReports(evidenceDirectory, report);
  verifyNodeSourceReports(evidenceDirectory, report);
  verifyDispositionReport(evidenceDirectory, report);
  if (evidenceOnly) {
    console.log(
      "Evidence files verified; distribution remains blocked pending review and trusted signing.",
    );
  } else if (signedRelease) {
    const [directory, publicKeyPath, trustedFingerprint, release] = parameters;
    const images = verifyReleaseApproval({
      evidenceBytes,
      evidenceDirectory,
      directory,
      publicKeyPath,
      trustedFingerprint,
      release,
    });
    console.log(
      JSON.stringify({
        release,
        sourceRevision: report.sourceRevision,
        images,
      }),
    );
  } else {
    assertReleaseReady(report);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
