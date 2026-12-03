// AC-MNT-004: verify an external release authority's approval of exact evidence.
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
import { join } from "node:path";
import {
  customerTargets,
  hash,
  requireCompleteTargets,
  validateImageReports,
  validateProductionAcceptance,
} from "./evidence.mjs";
import { parseNodeResourceJson } from "./node-resources.mjs";
import { readBoundedNodeFile } from "./node-supplemental.mjs";

const reviewNames = [
  "inventory-review",
  "license-notice-review",
  "vulnerability-dispositions",
  "distributed-layer-review",
];
const manifestTypes = {
  "application/vnd.oci.image.manifest.v1+json":
    "application/vnd.oci.image.config.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json":
    "application/vnd.docker.container.image.v1+json",
};
const sha256 = /^[a-f0-9]{64}$/u;
const imageDigest = /^sha256:[a-f0-9]{64}$/u;
const releaseId = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u;
const reviewLimit = 1024 * 1024;

function requireKeys(object, keys, message) {
  assert(
    object && typeof object === "object" && !Array.isArray(object),
    message,
  );
  assert.deepEqual(Object.keys(object).sort(), [...keys].sort(), message);
}

function readEvidenceJson(directory, name, report) {
  const bytes = readBoundedNodeFile(join(directory, name), 64 * 1024 * 1024);
  assert.equal(
    hash(bytes),
    report.files?.[name],
    "Signed evidence file differs for " + name,
  );
  return JSON.parse(bytes.toString("utf8"));
}

function verifyImage(read, target, suffix, signedDigest, report, now) {
  assert(
    imageDigest.test(signedDigest),
    "Invalid signed image manifest digest",
  );
  const name = target + suffix + ".syft.json";
  const sbom = read(name);
  const scope = suffix ? "all-layers" : "squashed";
  assert.equal(
    sbom.descriptor?.configuration?.search?.scope,
    scope,
    "Signed image evidence scope differs for " + name,
  );
  const source = sbom.source?.metadata;
  assert.equal(
    source?.userInput,
    report.images[target].imageId,
    "Scanned image differs from acceptance for " + name,
  );
  assert.equal(
    source?.manifestDigest,
    signedDigest,
    "Scanned image manifest digest differs for " + name,
  );
  const bytes = Buffer.from(source.manifest, "base64");
  assert.equal(
    "sha256:" + hash(bytes),
    signedDigest,
    "Scanned image manifest bytes differ for " + name,
  );
  const manifest = parseNodeResourceJson(bytes, reviewLimit);
  const mediaType = manifest?.mediaType;
  assert(
    manifest?.schemaVersion === 2 &&
      Object.hasOwn(manifestTypes, mediaType) &&
      manifest.config?.mediaType === manifestTypes[mediaType] &&
      imageDigest.test(manifest.config.digest) &&
      Array.isArray(manifest.layers) &&
      manifest.layers.length > 0 &&
      manifest.layers.every((layer) => imageDigest.test(layer?.digest)),
    "Expected a single-platform image manifest for " + target,
  );
  assert.equal(
    manifest.config.digest,
    report.images[target].imageConfigId,
    "Image configuration differs from acceptance for " + target,
  );

  // Disposition replay covers both scans for the other four customer images.
  if (target === "web") {
    const validated = validateImageReports({
      inspection: read("web.image.json"),
      sbom,
      scan: read(target + suffix + ".grype.json"),
      spdx: read(target + suffix + ".spdx.json"),
      pins: report.tools,
      scope,
      now,
    });
    const recorded = suffix ? report.images.web.allLayers : report.images.web;
    for (const key of ["imageConfigId", "findings", "severityCounts"])
      assert.deepEqual(
        validated[key],
        recorded[key],
        "Original web image/findings summary differs for " + name,
      );
  }
}

export function verifyReleaseApproval({
  evidenceBytes,
  evidenceDirectory,
  directory,
  publicKeyPath,
  trustedFingerprint,
  release,
}) {
  assert(releaseId.test(release), "Invalid expected release identifier");
  assert(sha256.test(trustedFingerprint), "Invalid trusted key fingerprint");
  const publicKeyBytes = readBoundedNodeFile(publicKeyPath, 4096);
  const publicKeyPem =
    /^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END PUBLIC KEY-----\s*$/u;
  assert(
    publicKeyPem.test(publicKeyBytes.toString("ascii")),
    "Expected a PEM public key",
  );
  const publicKey = createPublicKey(publicKeyBytes);
  assert.equal(
    publicKey.asymmetricKeyType,
    "ed25519",
    "Expected an Ed25519 public key",
  );
  assert.equal(
    hash(publicKey.export({ format: "der", type: "spki" })),
    trustedFingerprint,
    "Release key does not match the trusted fingerprint",
  );

  const approvalBytes = readBoundedNodeFile(
    join(directory, "approval.json"),
    reviewLimit,
  );
  const signature = readBoundedNodeFile(
    join(directory, "approval.sig"),
    64,
    64,
  );
  assert(
    verify(null, approvalBytes, publicKey, signature),
    "Release approval signature is invalid",
  );
  const approval = parseNodeResourceJson(approvalBytes, reviewLimit);
  requireKeys(
    approval,
    [
      "schemaVersion",
      "purpose",
      "release",
      "evidenceSha256",
      "reviews",
      "images",
    ],
    "Invalid signed release approval fields",
  );
  assert.equal(
    approval.schemaVersion,
    1,
    "Unsupported release approval schema",
  );
  assert.equal(
    approval.purpose,
    "pdaa-release-approval",
    "Unexpected release approval purpose",
  );
  assert.equal(approval.release, release, "Signed release identifier differs");
  assert.equal(
    approval.evidenceSha256,
    hash(evidenceBytes),
    "Signed distribution evidence differs",
  );

  // Collection retains the original unresolved gates. The signature approves this
  // exact evidence by reference, alongside each separate human review record.
  const report = JSON.parse(evidenceBytes.toString("utf8"));
  assert.equal(report.status, "complete", "Distribution evidence incomplete");
  assert.equal(
    report.distributionAccepted,
    false,
    "Distribution evidence cannot approve itself",
  );
  const startedAt = Date.parse(report.startedAt);
  const collectedAt = Date.parse(report.completedAt);
  assert(
    Number.isFinite(startedAt) &&
      Number.isFinite(collectedAt) &&
      new Date(startedAt).toISOString() === report.startedAt &&
      new Date(collectedAt).toISOString() === report.completedAt &&
      startedAt <= collectedAt &&
      collectedAt <= Date.now() + 300000,
    "Invalid signed evidence collection time",
  );
  requireCompleteTargets(report.images);
  const read = (name) => readEvidenceJson(evidenceDirectory, name, report);
  const acceptance = read("production-acceptance.json");
  const revision = /^[a-f0-9]{40}$/u;
  assert(
    revision.test(report.sourceRevision) && revision.test(report.sourceTree),
    "Invalid signed source revision or tree",
  );
  validateProductionAcceptance(acceptance, report);
  assert(
    /^pdaa-acceptance-\d+-[a-f0-9]{8}$/u.test(acceptance.runId) &&
      acceptance.runId === report.acceptanceRunId,
    "Production acceptance run differs",
  );
  assert.equal(
    acceptance.databaseImage,
    acceptance.images.database,
    "Production acceptance database differs",
  );
  for (const target of customerTargets) {
    const acceptedId = acceptance.images?.[target];
    assert(
      imageDigest.test(acceptedId) &&
        report.images[target].imageId === acceptedId,
      "Production acceptance image differs for " + target,
    );
  }

  requireKeys(
    approval.reviews,
    reviewNames,
    "Signed release review set differs",
  );
  for (const name of reviewNames) {
    const expected = approval.reviews[name];
    assert(sha256.test(expected), "Invalid signed review digest for " + name);
    const bytes = readBoundedNodeFile(
      join(directory, name + ".md"),
      reviewLimit,
    );
    assert(bytes.toString("utf8").trim(), "Empty release review for " + name);
    assert.equal(
      hash(bytes),
      expected,
      "Signed review record differs for " + name,
    );
  }

  requireKeys(
    approval.images,
    customerTargets,
    "Signed release image set differs",
  );
  for (const target of customerTargets) {
    for (const suffix of ["", ".layers"])
      verifyImage(
        read,
        target,
        suffix,
        approval.images[target],
        report,
        collectedAt,
      );
  }

  return { release, images: approval.images, collectedAt };
}
