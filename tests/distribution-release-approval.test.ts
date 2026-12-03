import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  customerTargets,
  hash,
  validateImageReports,
} from "../scripts/distribution/evidence.mjs";
import { verifyReleaseApproval } from "../scripts/distribution/release-approval.mjs";

let directory: string | undefined;

function fixture() {
  const path = mkdtempSync(join(tmpdir(), "pdaa-release-approval-"));
  directory = path;
  const write = (name: string, data: string | Buffer) =>
    writeFileSync(join(path, name), data);
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPath = join(path, "authority.pem");
  write("authority.pem", publicKey.export({ format: "pem", type: "spki" }));
  const trustedFingerprint = hash(
    publicKey.export({ format: "der", type: "spki" }),
  );
  const release = "0.1.0-fixture";
  const webLayers = ["sha256:" + hash("web layer")];
  const webConfig = JSON.stringify({
    os: "linux",
    architecture: "amd64",
    rootfs: { diff_ids: webLayers },
  });
  const report = {
    status: "complete",
    sourceRevision: "a".repeat(40),
    sourceTree: "b".repeat(40),
    acceptanceRunId: "pdaa-acceptance-1767261900000-0123abcd",
    tools: { syft: { version: "1.51.1" }, grype: { version: "0.118.0" } },
    startedAt: "2026-01-01T10:00:00.000Z",
    completedAt: "2026-01-01T10:05:00.000Z",
    distributionAccepted: false,
    images: Object.fromEntries(
      customerTargets.map((target) => [
        target,
        {
          imageId: "sha256:" + hash("image-" + target),
          imageConfigId:
            "sha256:" + hash(target === "web" ? webConfig : "config-" + target),
        },
      ]),
    ),
    files: {} as Record<string, string>,
  };
  const writeEvidence = (name: string, value: unknown) => {
    const contents = JSON.stringify(value);
    write(name, contents);
    report.files[name] = hash(contents);
  };
  const acceptanceImages = Object.fromEntries(
    customerTargets.map((target) => [target, report.images[target]!.imageId]),
  );
  const acceptance = {
    status: "passed",
    workingTreeDirty: false,
    runId: report.acceptanceRunId,
    sourceRevision: report.sourceRevision,
    sourceTree: report.sourceTree,
    images: acceptanceImages,
    databaseImage: acceptanceImages.database,
    customerProfiles: ["bundled", "external"].map((profile) => ({
      profile,
      status: "passed",
      databaseImage: acceptanceImages.database,
      images: acceptanceImages,
    })),
  };
  writeEvidence("production-acceptance.json", acceptance);

  const saveScan = (
    target: string,
    suffix: string,
    config: string,
    layer = "layer",
  ) => {
    const manifest = JSON.stringify({
      schemaVersion: 2,
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      config: {
        mediaType: "application/vnd.oci.image.config.v1+json",
        digest: config,
        size: 100,
      },
      layers: [
        {
          mediaType: "application/vnd.oci.image.layer.v1.tar+gzip",
          digest: "sha256:" + hash(layer),
          size: 50,
        },
      ],
    });
    const manifestDigest = "sha256:" + hash(manifest);
    const scope = suffix ? "all-layers" : "squashed";
    const imageId = report.images[target]!.imageId;
    const sbom = {
      descriptor: {
        name: "syft",
        version: report.tools.syft.version,
        configuration: { search: { scope } },
      },
      source: {
        type: "image",
        metadata: {
          userInput: imageId,
          imageID: config,
          config: Buffer.from(webConfig).toString("base64"),
          manifestDigest,
          manifest: Buffer.from(manifest).toString("base64"),
        },
      },
      artifacts: [
        {
          id: "fixture-os",
          name: "fixture-os",
          version: "1",
          type: "apk",
          licenses: [{ value: "MIT" }],
          locations: [{ layerID: webLayers[0] }],
        },
      ],
      files: [
        {
          id: "notice",
          location: {
            path: "/usr/share/licenses/LICENSE",
            layerID: webLayers[0],
          },
          contents: Buffer.from("Fixture notice").toString("base64"),
        },
      ],
    };
    writeEvidence(target + suffix + ".syft.json", sbom);
    return { manifestDigest, sbom };
  };
  const images = Object.fromEntries(
    customerTargets.map((target) => {
      const config = report.images[target]!.imageConfigId;
      const { manifestDigest, sbom } = saveScan(target, "", config);
      const { sbom: layers } = saveScan(target, ".layers", config);
      if (target === "web") {
        const inspection = {
          Id: report.images.web!.imageId,
          Os: "linux",
          Architecture: "amd64",
          RootFS: { Layers: webLayers },
        };
        const spdx = {
          spdxVersion: "SPDX-2.3",
          packages: [{ name: "fixture-os", versionInfo: "1" }],
        };
        writeEvidence("web.image.json", inspection);
        for (const [suffix, inventory] of [
          ["", sbom],
          [".layers", layers],
        ] as const) {
          const scope = inventory.descriptor.configuration.search.scope;
          const scan = {
            descriptor: {
              name: "grype",
              version: report.tools.grype.version,
              db: {
                status: {
                  valid: true,
                  built: "2026-01-01T06:00:00.000Z",
                  from:
                    "https://grype.anchore.io/databases/fixture?checksum=sha256%3A" +
                    hash("db"),
                },
              },
              configuration: {
                search: { scope },
                "only-fixed": false,
                "only-notfixed": false,
                exclude: [],
                "vex-documents": [],
                "vex-add": [],
                ignore: [],
                "match-upstream-kernel-headers": true,
                db: {
                  "validate-age": true,
                  "validate-by-hash-on-start": true,
                  "require-update-check": true,
                },
              },
            },
            source: {
              type: "image",
              target: { imageID: config, manifestDigest },
            },
            matches: [],
          };
          writeEvidence("web" + suffix + ".grype.json", scan);
          writeEvidence("web" + suffix + ".spdx.json", spdx);
          const validated = validateImageReports({
            inspection,
            sbom: inventory,
            scan,
            spdx,
            pins: report.tools,
            scope,
            now: Date.parse(report.completedAt),
          });
          if (suffix)
            Object.assign(report.images.web!, { allLayers: validated });
          else Object.assign(report.images.web!, validated);
        }
      }
      return [target, manifestDigest];
    }),
  );
  const evidence = () => Buffer.from(JSON.stringify(report));
  const approval = {
    schemaVersion: 1,
    purpose: "pdaa-release-approval",
    release,
    evidenceSha256: hash(evidence()),
    reviews: Object.fromEntries(
      [
        "inventory-review",
        "license-notice-review",
        "vulnerability-dispositions",
        "distributed-layer-review",
      ].map((name) => {
        const contents = "Synthetic clearance record for " + name + "\n";
        write(name + ".md", contents);
        return [name, hash(contents)];
      }),
    ),
    images,
  };
  const saveApproval = (value = approval) => {
    const bytes = Buffer.from(JSON.stringify(value));
    write("approval.json", bytes);
    write("approval.sig", sign(null, bytes, privateKey));
  };
  saveApproval();
  return {
    approval,
    acceptance,
    write,
    writeEvidence,
    saveApproval,
    saveScan,
    evidence,
    report,
    input: {
      evidenceBytes: evidence(),
      evidenceDirectory: path,
      directory: path,
      publicKeyPath,
      trustedFingerprint,
      release,
    },
  };
}

afterEach(() => {
  if (!directory) return;
  for (const file of readdirSync(directory)) unlinkSync(join(directory, file));
  rmdirSync(directory);
  directory = undefined;
});

describe("offline release approval (AC-MNT-004)", () => {
  it("verifies the trusted approval and returns all five scanned manifest digests", () => {
    const f = fixture();
    expect(verifyReleaseApproval(f.input)).toEqual({
      release: f.input.release,
      images: f.approval.images,
      collectedAt: Date.parse(f.report.completedAt),
    });
  });

  it("rejects a substituted production acceptance image despite intact signatures", () => {
    const f = fixture();
    f.acceptance.images.worker = f.acceptance.images.api!;
    f.writeEvidence("production-acceptance.json", f.acceptance);
    const evidenceBytes = f.evidence();
    f.saveApproval({ ...f.approval, evidenceSha256: hash(evidenceBytes) });
    expect(() => verifyReleaseApproval({ ...f.input, evidenceBytes })).toThrow(
      /Production acceptance image differs for worker/u,
    );
  });

  it.each(["stale-at-collection database", "mixed image manifest"])(
    "rejects a signed web scan with a %s",
    (failure) => {
      const f = fixture();
      const name = "web.layers.grype.json";
      const scan = JSON.parse(
        readFileSync(join(f.input.evidenceDirectory, name), "utf8"),
      );
      if (failure === "stale-at-collection database")
        scan.descriptor.db.status.built = "2025-12-01T06:00:00.000Z";
      else scan.source.target.manifestDigest = "sha256:" + hash("other image");
      f.writeEvidence(name, scan);
      const evidenceBytes = f.evidence();
      f.saveApproval({ ...f.approval, evidenceSha256: hash(evidenceBytes) });
      expect(() =>
        verifyReleaseApproval({ ...f.input, evidenceBytes }),
      ).toThrow(
        failure === "stale-at-collection database"
          ? /stale/u
          : /Scan manifest differs/u,
      );
    },
  );

  it("rejects impossible collection times even when signed", () => {
    const f = fixture();
    f.report.completedAt = "2026-01-01T09:59:00.000Z";
    const evidenceBytes = f.evidence();
    f.saveApproval({ ...f.approval, evidenceSha256: hash(evidenceBytes) });
    expect(() => verifyReleaseApproval({ ...f.input, evidenceBytes })).toThrow(
      /collection time/u,
    );
  });

  it("redacts an accidental private key from the error", () => {
    const f = fixture();
    f.write(
      "authority.pem",
      "-----BEGIN PRIVATE KEY-----\nprivate-key-sentinel\n-----END PRIVATE KEY-----\n",
    );
    expect(() => verifyReleaseApproval(f.input)).toThrow(
      /^Expected a PEM public key$/u,
    );
  });

  it("requires the independently trusted key, intended release, and authenticated evidence", () => {
    const f = fixture();
    expect(() =>
      verifyReleaseApproval({ ...f.input, trustedFingerprint: "0".repeat(64) }),
    ).toThrow(/trusted fingerprint/u);
    expect(() =>
      verifyReleaseApproval({ ...f.input, release: "0.1.1-fixture" }),
    ).toThrow(/release identifier differs/u);
    expect(() =>
      verifyReleaseApproval({
        ...f.input,
        evidenceBytes: Buffer.concat([
          f.input.evidenceBytes,
          Buffer.from("\n"),
        ]),
      }),
    ).toThrow(/distribution evidence differs/u);
    f.write(
      "approval.json",
      JSON.stringify({ ...f.approval, release: "0.1.1-fixture" }),
    );
    expect(() => verifyReleaseApproval(f.input)).toThrow(
      /signature is invalid/u,
    );
  });

  it("rejects missing or changed clearance records", () => {
    const f = fixture();
    f.write("license-notice-review.md", "Unreviewed alternate text");
    expect(() => verifyReleaseApproval(f.input)).toThrow(
      /review record differs/u,
    );
    const reviews = { ...f.approval.reviews };
    delete reviews["license-notice-review"];
    f.saveApproval({ ...f.approval, reviews });
    expect(() => verifyReleaseApproval(f.input)).toThrow(/review set differs/u);
  });

  it("requires the signed image manifest in both scan scopes even when the configuration matches", () => {
    const f = fixture();
    const config = f.report.images.worker!.imageConfigId;
    const { manifestDigest: changedDigest } = f.saveScan(
      "worker",
      ".layers",
      config,
      "different layer",
    );
    expect(() => verifyReleaseApproval(f.input)).toThrow(
      /evidence file differs for worker.layers/u,
    );
    const evidenceBytes = f.evidence();
    f.saveApproval({ ...f.approval, evidenceSha256: hash(evidenceBytes) });
    expect(() => verifyReleaseApproval({ ...f.input, evidenceBytes })).toThrow(
      /manifest digest differs for worker.layers/u,
    );
    f.saveApproval({
      ...f.approval,
      evidenceSha256: hash(evidenceBytes),
      images: { ...f.approval.images, worker: changedDigest },
    });
    expect(() => verifyReleaseApproval({ ...f.input, evidenceBytes })).toThrow(
      /manifest digest differs for worker.syft/u,
    );
  });

  it("rejects a signed manifest whose configuration differs from the accepted image", () => {
    const f = fixture();
    const config = "sha256:" + hash("different-worker");
    const { manifestDigest: signedDigest } = f.saveScan("worker", "", config);
    f.saveScan("worker", ".layers", config);
    const evidenceBytes = f.evidence();
    f.saveApproval({
      ...f.approval,
      evidenceSha256: hash(evidenceBytes),
      images: { ...f.approval.images, worker: signedDigest },
    });
    expect(() => verifyReleaseApproval({ ...f.input, evidenceBytes })).toThrow(
      /configuration differs from acceptance for worker/u,
    );
  });
});
