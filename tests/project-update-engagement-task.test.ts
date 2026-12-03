// FR-ESC-006 / NFR-SEC-001: the worker has only a signed, bounded API invocation.
import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { createTasks } from "../apps/worker/src/tasks.js";
import { installConnectorRoutes } from "../apps/api/src/connector-routes.js";
import { signConnectorTaskRequest } from "../packages/platform/src/index.js";
import type { Config } from "../packages/platform/src/index.js";
const path = "/internal/project-updates/process";
const keyRing = { currentKeyId: "engagement", keys: { engagement: Buffer.alloc(32, 19).toString("base64url") } };
describe("engagement task", () => {
  it.each([
    ["project_update_engagement_dispatch", path, '{"jobId":"25"}'],
    ["project_update_scan_dispatch", "/internal/project-updates/scan", '{"jobId":"25"}'],
    ["project_update_content_retention", "/internal/project-updates/purge", '{"jobId":"25"}'],
  ] as const)("%s sends the bounded signed command to %s", async (task, taskPath, command) => {
    const network = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    const signer = vi.fn(signConnectorTaskRequest);
    const tasks = createTasks({ recordHeartbeat: async () => undefined }, {
      INTERNAL_API_URL: "https://customer-api.invalid", projectUpdateTaskKeys: keyRing,
    }, network, signer);
    const body = Buffer.from(command);
    await tasks[task]({}, { job: { id: "25" } });
    expect(signer.mock.calls[0]![0]).toMatchObject({ method: "POST", path: taskPath, body, keyRing });
    expect(network).toHaveBeenCalledWith(new URL(taskPath, "https://customer-api.invalid"), expect.objectContaining({
      body, method: "POST", redirect: "error",
    }));
  });
  it("retention remains inactive without authentication and uses a fixed error", async () => {
    const network = vi.fn().mockRejectedValue(new Error("private response text")) as unknown as typeof fetch;
    await createTasks({ recordHeartbeat: async () => undefined }, {}, network).project_update_content_retention();
    expect(network).not.toHaveBeenCalled();
    await expect(createTasks({ recordHeartbeat: async () => undefined }, {
      INTERNAL_API_URL: "https://customer-api.invalid", projectUpdateTaskKeys: keyRing,
    }, network, signConnectorTaskRequest).project_update_content_retention()).rejects.toThrow(/^project_update_retention_unavailable$/);
  });
  it("stays inactive without task authentication and reports bounded failures", async () => {
    const network = vi.fn().mockRejectedValue(new Error("private request data")) as unknown as typeof fetch;
    await createTasks({ recordHeartbeat: async () => undefined }, {}, network).project_update_engagement_dispatch();
    expect(network).not.toHaveBeenCalled();
    await expect(createTasks({ recordHeartbeat: async () => undefined }, {
      INTERNAL_API_URL: "https://customer-api.invalid", projectUpdateTaskKeys: keyRing,
    }, network, signConnectorTaskRequest).project_update_engagement_dispatch()).rejects.toThrow(/^project_update_engagement_unavailable$/);
  });
});
describe("signed engagement endpoint", () => {
  function fixture() {
    let handler: (request: unknown, response: unknown, next: () => void) => Promise<void>;
    const runtime = { acceptTaskNonce: vi.fn().mockResolvedValue(true), acceptWebhook: vi.fn() };
    const updates = { processEngagements: vi.fn().mockResolvedValue(1), scanScheduledProjects: vi.fn(),
      purgeCaptureContent: vi.fn().mockResolvedValue(2) };
    installConnectorRoutes({ use: (fn: typeof handler) => { handler = fn; } } as never,
      { projectUpdateTaskKeys: keyRing } as Config, runtime, {} as never, updates as never);
    return { runtime, updates, invoke: async (body = "{}", signaturePath = path, url = path) => {
      const rawBody = Buffer.from(body);
      const headers = { ...signConnectorTaskRequest({ method: "POST", path: signaturePath, body: rawBody, keyRing }),
        "content-type": "application/json", "x-request-id": "untrusted" };
      const requestId = randomUUID();
      let status = 0;
      const json = vi.fn();
      const pathname = new URL(url, "https://customer-api.invalid").pathname;
      await handler!({ method: "POST", path: pathname, url, rawBody, headers, correlationId: requestId,
        get: (name: string) => headers[name as keyof typeof headers] }, {
        status: (code: number) => { status = code; return { json }; }, json,
      }, vi.fn());
      return { status, json, requestId };
    } };
  }
  it("verifies the path-bound signature and replay receipt before fixed-limit processing", async () => {
    const f = fixture();
    const accepted = await f.invoke('{"jobId":"25"}');
    expect(accepted.status).toBe(200);
    expect(f.runtime.acceptTaskNonce).toHaveBeenCalledTimes(1);
    expect(f.updates.processEngagements).toHaveBeenCalledWith(1, accepted.requestId, "25");
    expect(f.updates.scanScheduledProjects).not.toHaveBeenCalled();
    f.runtime.acceptTaskNonce.mockResolvedValue(false);
    expect((await f.invoke()).status).toBe(409);
    expect(f.updates.processEngagements).toHaveBeenCalledTimes(1);
  });
  it("correlates retention with the signed worker job and server request", async () => {
    const f = fixture();
    const purge = "/internal/project-updates/purge";
    const accepted = await f.invoke('{"jobId":"25"}', purge, purge);
    expect(accepted.status).toBe(200);
    expect(accepted.json).toHaveBeenCalledWith({ processed: 2 });
    expect(f.updates.purgeCaptureContent).toHaveBeenCalledWith(accepted.requestId, "25");
    const legacy = await f.invoke("{}", purge, purge);
    expect(legacy.status).toBe(200);
    expect(f.updates.purgeCaptureContent).toHaveBeenLastCalledWith(legacy.requestId, undefined);
    f.runtime.acceptTaskNonce.mockResolvedValue(false);
    expect((await f.invoke('{"jobId":"25"}', purge, purge)).status).toBe(409);
    expect(f.updates.purgeCaptureContent).toHaveBeenCalledTimes(2);
  });
  it.each([
    ['{"limit":1000}', path, path, 400],
    ['{"jobId":25}', path, path, 400],
    ["{}", "/internal/project-updates/scan", path, 401],
    ["{}", path, path + "?projectId=forged", 400],
  ])("rejects caller-selected work or another endpoint signature", async (body, signedPath, url, status) => {
    const f = fixture();
    expect((await f.invoke(body as string, signedPath as string, url as string)).status).toBe(status);
    expect(f.runtime.acceptTaskNonce).not.toHaveBeenCalled();
    expect(f.updates.processEngagements).not.toHaveBeenCalled();
  });
});
