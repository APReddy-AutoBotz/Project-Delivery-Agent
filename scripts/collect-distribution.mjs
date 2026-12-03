// NFR-SEC-010 / AC-MNT-004. Collection never publishes or approves a release.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  unlinkSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { load } from "js-yaml";
import { installTools, toolPins } from "./distribution/install.mjs";
import {
  customerTargets,
  hash,
  validateImageReports,
  requireCompleteTargets,
  validateRuntimeTooling,
} from "./distribution/evidence.mjs";
import { browserEvidence } from "./distribution/browser.mjs";
import {
  gosuOriginalNoticeFile,
  readGosuOriginalNotices,
  validateGoModuleNotices,
  validateGosuNoticeSubject,
} from "./distribution/go-notices.mjs";
import {
  npmTargets,
  validateNpmModuleNotices,
} from "./distribution/npm-notices.mjs";
import {
  nodeTargets,
  captureNodeMetadata,
  validateNodeComponentEvidence,
} from "./distribution/node-components.mjs";
import { validateNodeSupplementEvidence } from "./distribution/node-supplemental.mjs";
import {
  captureNodeResources,
  validateNodeResourceEvidence,
} from "./distribution/node-resources.mjs";
import { readBoundedNodeFile } from "./distribution/node-supplemental.mjs";
import {
  buildDispositionReport,
  dispositionAnchorNames,
  dispositionLedgerName,
  readDispositionAnchor,
} from "./distribution/vulnerability-dispositions.mjs";
import {
  validateNodeSourceBundle,
  validateNodeSourceEvidence,
  nodeSourcePolicyLimit,
  nodeSourceBundleLimit,
} from "./distribution/node-resource-sources.mjs";

const root = resolve(import.meta.dirname, "..");
const canonical = join(root, "artifacts/distribution-evidence.json");
if (existsSync(canonical)) unlinkSync(canonical);
const runId =
  "pdaa-distribution-" + Date.now() + "-" + randomUUID().slice(0, 8);
const output = join(root, "artifacts", runId);
mkdirSync(output, { recursive: true });
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(SYFT_|GRYPE_|DOCKER_|COMPOSE_)/i.test(key),
  ),
);
env.DOCKER_HOST =
  process.platform === "win32"
    ? "npipe:////./pipe/dockerDesktopLinuxEngine"
    : "unix:///var/run/docker.sock";
env.GRYPE_DB_CACHE_DIR = join(root, "tmp/distribution-tools/grype-db");
env.SYFT_CACHE_DIR = join(root, "tmp/distribution-tools/syft-cache");
function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 600000,
  });
  assert.equal(
    result.status,
    0,
    `Distribution tool failed: ${command.split(/[\\/]/).at(-1)} ${args[0]}: ${result.stderr?.slice(-2000)}`,
  );
  return result.stdout.trim();
}
const git = (...args) =>
  run("git", ["-c", `safe.directory=${root.replaceAll("\\", "/")}`, ...args]);
const acceptanceBytes = readFileSync(
  join(root, "artifacts/production-acceptance.json"),
);
const acceptance = JSON.parse(acceptanceBytes);
assert.equal(
  acceptance.status,
  "passed",
  "Production acceptance is not successful",
);
assert.equal(
  acceptance.workingTreeDirty,
  false,
  "Production acceptance source was dirty",
);
assert.equal(git("status", "--porcelain"), "", "Distribution source is dirty");
assert.equal(
  acceptance.sourceRevision,
  git("rev-parse", "HEAD"),
  "Stale acceptance source",
);
assert.equal(
  acceptance.sourceTree,
  git("rev-parse", "HEAD^{tree}"),
  "Stale acceptance tree",
);
assert.equal(
  acceptance.customerProfiles?.length,
  2,
  "Customer acceptance incomplete",
);
assert.deepEqual(acceptance.customerProfiles.map((p) => p.profile).sort(), [
  "bundled",
  "external",
]);
for (const profile of acceptance.customerProfiles) {
  assert.equal(profile.status, "passed");
  assert.equal(
    profile.databaseImage,
    acceptance.databaseImage,
    "Customer DB acceptance identity differs",
  );
  for (const target of customerTargets.filter((t) => t !== "database"))
    assert.equal(profile.images[target], acceptance.images[target]);
}
const lockBytes = readFileSync(join(root, "pnpm-lock.yaml"));
const lock = load(lockBytes.toString("utf8"));
assert.equal(
  String(lock.lockfileVersion),
  "9.0",
  "Unrecognized lockfile format",
);
const lockPackages = Object.entries(lock.packages).map(
  ([coordinate, value]) => {
    assert(
      /^sha(256|512)-[A-Za-z0-9+/=]+$/.test(value.resolution?.integrity ?? ""),
      "Exact registry integrity missing: " + coordinate,
    );
    return { coordinate, integrity: value.resolution.integrity };
  },
);
const locked = new Map(lockPackages.map((p) => [p.coordinate, p.integrity]));
const runtimePolicyBytes = readFileSync(
  join(root, "scripts/distribution/runtime-policy.json"),
);
const runtimePolicy = JSON.parse(runtimePolicyBytes);
writeFileSync(join(output, "runtime-policy.json"), runtimePolicyBytes);
const goInventoryBytes = readFileSync(
  join(root, "scripts/distribution/caddy-modules.json"),
);
writeFileSync(join(output, "caddy-modules.json"), goInventoryBytes);
const gosuNotices = readGosuOriginalNotices(runtimePolicy);
writeFileSync(join(output, gosuOriginalNoticeFile), gosuNotices.bytes);
const npmInventoryBytes = readFileSync(
  join(root, "scripts/distribution/npm-notices.json"),
);
writeFileSync(join(output, "npm-notices.json"), npmInventoryBytes);
const nodePolicyBytes = readFileSync(
  join(root, "scripts/distribution/node-components.json"),
);
writeFileSync(join(output, "node-components.json"), nodePolicyBytes);
const nodeSupplementBytes = readFileSync(
  join(root, "scripts/distribution/node-supplemental.json"),
);
writeFileSync(join(output, "node-supplemental.json"), nodeSupplementBytes);
const nodeResourceBytes = readFileSync(
  join(root, "scripts/distribution/node-resources.json"),
);
writeFileSync(join(output, "node-resources.json"), nodeResourceBytes);
const nodeSourcePolicyBytes = readBoundedNodeFile(
  join(root, "scripts/distribution/node-resource-sources.json"),
  nodeSourcePolicyLimit,
);
const nodeSourceBundleBytes = readBoundedNodeFile(
  join(root, "artifacts/node-source-bundle.json"),
  nodeSourceBundleLimit,
);
validateNodeSourceBundle({
  sourcePolicyBytes: nodeSourcePolicyBytes,
  resourcePolicyBytes: nodeResourceBytes,
  nodePolicyBytes,
  bundleBytes: nodeSourceBundleBytes,
});
writeFileSync(
  join(output, "node-resource-sources.json"),
  nodeSourcePolicyBytes,
);
writeFileSync(join(output, "node-source-bundle.json"), nodeSourceBundleBytes);
const tools = await installTools(root);
writeFileSync(join(output, "pnpm-lock.yaml"), lockBytes);
writeFileSync(
  join(output, "lock-inventory.json"),
  JSON.stringify(lockPackages, null, 2),
);
writeFileSync(join(output, "production-acceptance.json"), acceptanceBytes);
const record = {
  schemaVersion: 11,
  runId,
  sourceRevision: acceptance.sourceRevision,
  sourceTree: acceptance.sourceTree,
  acceptanceRunId: acceptance.runId,
  startedAt: new Date().toISOString(),
  status: "running",
  images: {},
  tools: toolPins,
  blockers: [],
  distributionAccepted: false,
  layerScopes: ["squashed", "all-layers"],
  coverageLimits: [
    "Runtime and all-layer scanner inventories require review; unrecognized binary contents are not certified",
    "Binary-bundled components and notices require reconciliation, including Node, pgvector and Caddy",
    "Original scanner findings remain unfiltered; only exact reviewed gosu occurrences have separate code-absence dispositions",
  ],
};
const write = (name, value) =>
  writeFileSync(join(output, name), JSON.stringify(value, null, 2) + "\n");
function collectImageReports(target, scope, inspection) {
  const stem = target + (scope === "all-layers" ? ".layers" : "");
  const sbomFile = join(output, stem + ".syft.json");
  run(tools.syft, [
    "scan",
    "docker:" + inspection.Id,
    "--config",
    join(root, "scripts/distribution/syft.yaml"),
    "--scope",
    scope,
    "-o",
    "syft-json=" + sbomFile,
    "-o",
    "spdx-json@2.3=" + join(output, stem + ".spdx.json"),
  ]);
  run(tools.grype, [
    "sbom:" + sbomFile,
    "--config",
    join(root, "scripts/distribution/grype.yaml"),
    "--scope",
    scope,
    "-o",
    "json",
    "--file",
    join(output, stem + ".grype.json"),
  ]);
  const sbom = JSON.parse(readFileSync(sbomFile, "utf8"));
  const image = validateImageReports({
    inspection,
    sbom,
    scope,
    spdx: JSON.parse(readFileSync(join(output, stem + ".spdx.json"))),
    scan: JSON.parse(readFileSync(join(output, stem + ".grype.json"))),
    pins: toolPins,
  });
  validateRuntimeTooling(target, sbom, runtimePolicy);
  validateGosuNoticeSubject(target, sbom, gosuNotices.binary, runtimePolicy);
  if (target === "web")
    image.goNotices = validateGoModuleNotices(sbom, goInventoryBytes);
  if (npmTargets.includes(target)) {
    Object.assign(
      image,
      validateNpmModuleNotices({
        target,
        sbom,
        inspection,
        inventoryBytes: npmInventoryBytes,
        locked,
      }),
    );
    assert(
      sbom.artifacts.some((p) => p.name === "node" && p.type === "binary"),
      "Copied Node binary missing from SBOM",
    );
  } else {
    assert(
      !sbom.artifacts.some(
        (p) =>
          p.type === "npm" &&
          p.locations.some((l) => l.path.startsWith("/app/")),
      ),
      "Unexpected application npm target",
    );
    image.missingPackageNotices = [];
  }
  return { sbom, image };
}
try {
  for (const target of customerTargets) {
    console.log(
      `Collecting ${target} image SBOM, original notices and vulnerability report`,
    );
    const id =
      target === "database"
        ? acceptance.databaseImage
        : acceptance.images[target];
    assert(/^sha256:[a-f0-9]{64}$/.test(id), "Image identity missing");
    const inspection = JSON.parse(run("docker", ["image", "inspect", id]))[0];
    assert.equal(inspection.Id, id, "Accepted image identity changed");
    write(target + ".image.json", {
      Id: inspection.Id,
      Os: inspection.Os,
      Architecture: inspection.Architecture,
      RootFS: inspection.RootFS,
    });
    const { sbom, image } = collectImageReports(target, "squashed", inspection);
    image.binaryInventory = sbom.artifacts
      .filter((p) => ["binary", "go-module"].includes(p.type))
      .map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version,
        type: p.type,
      }));
    if (target === "web")
      image.browser = await browserEvidence({
        sbom,
        output,
        locked,
        tools,
        run,
        root,
        pins: toolPins,
      });
    write(target + ".notices.json", image.notices);
    delete image.notices;
    console.log(`Collecting ${target} distributed lower-layer evidence`);
    const { sbom: layerSbom, image: allLayers } = collectImageReports(
      target,
      "all-layers",
      inspection,
    );
    if (nodeTargets.includes(target)) {
      const { metadataBytes, receipt } = captureNodeMetadata({
        target,
        inspection,
        sbom,
        policyBytes: nodePolicyBytes,
        runId,
        env,
      });
      writeFileSync(
        join(output, `${target}.node-metadata.json`),
        metadataBytes,
      );
      write(`${target}.node-receipt.json`, receipt);
      const resources = captureNodeResources({
        target,
        inspection,
        sbom,
        policyBytes: nodeResourceBytes,
        nodePolicyBytes,
        runId,
        env,
      });
      writeFileSync(
        join(output, `${target}.node-resources.json`),
        resources.resourceBytes,
      );
      write(`${target}.resource-receipt.json`, resources.receipt);
      for (const [native, review] of [
        [sbom, image],
        [layerSbom, allLayers],
      ]) {
        review.nodeComponents = validateNodeComponentEvidence({
          target,
          inspection,
          sbom: native,
          policyBytes: nodePolicyBytes,
          metadataBytes,
          receipt,
          runId,
        });
        review.nodeSupplements = validateNodeSupplementEvidence({
          target,
          inspection,
          sbom: native,
          policyBytes: nodeSupplementBytes,
          nodePolicyBytes,
        });
        review.nodeResources = validateNodeResourceEvidence({
          target,
          inspection,
          sbom: native,
          policyBytes: nodeResourceBytes,
          nodePolicyBytes,
          resourceBytes: resources.resourceBytes,
          receipt: resources.receipt,
          runId,
        });
        review.nodeResourceSources = validateNodeSourceEvidence({
          target,
          inspection,
          sbom: native,
          sourcePolicyBytes: nodeSourcePolicyBytes,
          resourcePolicyBytes: nodeResourceBytes,
          nodePolicyBytes,
          bundleBytes: nodeSourceBundleBytes,
          resourceBytes: resources.resourceBytes,
          receipt: resources.receipt,
          runId,
        });
      }
    }
    write(target + ".layers.notices.json", allLayers.notices);
    delete allLayers.notices;
    write(target + ".layers.review.json", allLayers);
    image.allLayers = allLayers;
    write(target + ".review.json", image);
    record.images[target] = image;
  }
  requireCompleteTargets(record.images);
  for (const name of dispositionAnchorNames)
    writeFileSync(join(output, name), readDispositionAnchor(name));
  const dispositions = buildDispositionReport(output, record);
  write(dispositionLedgerName, dispositions);
  record.vulnerabilityDispositions = {
    file: dispositionLedgerName,
    notApplicable: dispositions.dispositions.length,
    releaseApproved: false,
  };
  record.blockers = [
    {
      code: "inventory-review",
      detail:
        "Exact OS, runtime, browser and binary component inventory requires review against the adoption register",
    },
    {
      code: "license-notice-review",
      detail:
        "Observed original notices and license classifications require complete legal/product review; missing or incompatible licenses are not approved",
    },
    {
      code: "vulnerability-dispositions",
      detail:
        "All findings without an exact reviewed disposition remain unresolved, including unfixed findings",
    },
    {
      code: "distributed-layer-review",
      detail:
        "Runtime and all-layer inventories, notices and findings require review; scanner coverage is not complete attribution approval",
    },
    {
      code: "trusted-release-signing",
      detail: "No trusted release signature has been created or verified",
    },
  ];
  record.status = "complete";
  record.completedAt = new Date().toISOString();
  const { readdirSync } = await import("node:fs");
  record.files = Object.fromEntries(
    readdirSync(output)
      .sort()
      .map((name) => [name, hash(readFileSync(join(output, name)))]),
  );
  write("summary.json", record);
  const staged = canonical + ".tmp";
  writeFileSync(staged, JSON.stringify(record, null, 2) + "\n");
  renameSync(staged, canonical);
  console.log(
    `Distribution evidence complete: ${runId}. Release remains blocked by ${record.blockers.length} review gates.`,
  );
} catch (error) {
  record.status = "failed";
  record.completedAt = new Date().toISOString();
  write("failed.json", record);
  throw error;
}
