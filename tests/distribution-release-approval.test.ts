import { generateKeyPairSync, sign } from "node:crypto";
import {
  mkdtempSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { customerTargets, hash } from "../scripts/distribution/evidence.mjs";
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
  const report = {
    status: "complete",
    distributionAccepted: false,
    images: Object.fromEntries(
      customerTargets.map((target) => [
        target,
        {
          imageId: "sha256:" + hash("image-" + target),
          imageConfigId: "sha256:" + hash("config-" + target),
        },
      ]),
    ),
    files: {} as Record<string, string>,
  };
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
    const sbom = JSON.stringify({
      descriptor: {
        configuration: {
          search: { scope: suffix ? "all-layers" : "squashed" },
        },
      },
      source: {
        metadata: {
          userInput: report.images[target]!.imageId,
          manifestDigest,
          manifest: Buffer.from(manifest).toString("base64"),
        },
      },
    });
    const name = target + suffix + ".syft.json";
    write(name, sbom);
    report.files[name] = hash(sbom);
    return manifestDigest;
  };
  const images = Object.fromEntries(
    customerTargets.map((target) => {
      const config = report.images[target]!.imageConfigId;
      const manifest = saveScan(target, "", config);
      saveScan(target, ".layers", config);
      return [target, manifest];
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
    write,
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
    expect(verifyReleaseApproval(f.input)).toEqual(f.approval.images);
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
    const changedDigest = f.saveScan(
      "worker",
      ".layers",
      config,
      "different layer",
    );
    expect(() => verifyReleaseApproval(f.input)).toThrow(
      /image evidence file differs for worker.layers/u,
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
    const signedDigest = f.saveScan("worker", "", config);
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
