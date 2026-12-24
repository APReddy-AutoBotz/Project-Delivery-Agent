import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveWebFile } from "../apps/api/src/web-app.js";

// Pilot deployment: the API service also serves the built web application.
const root = mkdtempSync(join(tmpdir(), "pdaa-web-"));
mkdirSync(join(root, "assets"));
writeFileSync(join(root, "index.html"), "<!doctype html>");
writeFileSync(join(root, "assets", "index-abc.js"), "//");
writeFileSync(join(root, "..", "pdaa-web-outside.txt"), "outside");
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(join(root, "..", "pdaa-web-outside.txt"), { force: true });
});

describe("Pilot web application files", () => {
  const index = join(root, "index.html");
  it("serves built files and sends page routes to the application", () => {
    expect(resolveWebFile(root, "/")).toBe(index);
    expect(resolveWebFile(root, "/index.html")).toBe(index);
    expect(resolveWebFile(root, "/assets/index-abc.js")).toBe(join(root, "assets", "index-abc.js"));
    expect(resolveWebFile(root, "/projects/30000000-0000-4000-8000-000000000001")).toBe(index);
    expect(resolveWebFile(root, "/auth/callback?code=a&state=b")).toBe(index);
  });
  it("leaves the API, missing assets and anything outside the build to the API's own answer", () => {
    for (const url of [
      "/api",
      "/api/health/ready",
      "/assets/missing.js",
      "/favicon.ico",
      "/%00",
      "/%E0%A4%A",
    ])
      expect(resolveWebFile(root, url), url).toBeNull();
    for (const url of ["/../pdaa-web-outside.txt", "/%2e%2e/pdaa-web-outside.txt", "/assets/../../pdaa-web-outside.txt", "/..%2fpdaa-web-outside.txt"])
      expect(String(resolveWebFile(root, url)), url).not.toContain("outside");
  });
});
