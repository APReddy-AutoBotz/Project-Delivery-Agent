import { describe, expect, it, vi } from "vitest";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { Config } from "@pdaa/platform";
import { signConnectorTaskRequest } from "../packages/platform/src/connector-task-auth.js";
import { installConnectorRoutes } from "../apps/api/src/connector-routes.js";
import { installScheduledReportRoutes } from "../apps/api/src/scheduled-report-routes.js";

it("keeps the scheduled report request ID, worker job ID and replay nonce distinct", async () => {
  const handlers: unknown[] = [];
  const app = { use: (handler: unknown) => handlers.push(handler) } as unknown as NestExpressApplication;
  const job = { projectId: "69f95d34-1588-4d31-8f2e-40a213d37c92", reportingPeriod: "2026-12" };
  const receipt = { ...job, snapshotId: "69f95d34-1588-4d31-8f2e-40a213d37c93", sha256: "a".repeat(64), byteLength: 20 };
  const schedule = { customerId: job.projectId, portfolioId: receipt.snapshotId, serviceSubject: "report-service", dayOfMonth: 1, hourUtc: 0 };
  const keyRing = { currentKeyId: "report-test", keys: { "report-test": Buffer.alloc(32, 25).toString("base64url") } };
  const seen = new Set<string>();
  const acceptTaskNonce = vi.fn(async ({ nonce }: { nonce: string }) => {
    if (seen.has(nonce)) return false;
    seen.add(nonce);
    return true;
  });
  const prepare = vi.fn().mockResolvedValue(null);
  const complete = vi.fn().mockResolvedValue(undefined);
  installScheduledReportRoutes(app, { projectReportSchedule: schedule, projectReportTaskKeys: keyRing } as Config,
    { acceptTaskNonce }, {
      planScheduledProjectReports: vi.fn().mockResolvedValue([]),
      prepareScheduledProjectReport: prepare,
      recordScheduledProjectReport: complete,
    });
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const send = async (path: string, body: object, correlationId: string, replay = false) => {
    const rawBody = Buffer.from(JSON.stringify(body));
    const headers: Record<string, string> = { "content-type": "application/json", "x-request-id": "untrusted",
      ...signConnectorTaskRequest({ method: "POST", path, body: rawBody, keyRing }) };
    const req = { method: "POST", path, url: path, rawBody, headers, correlationId, get: (name: string) => headers[name] };
    const handler = handlers[0] as (request: typeof req, response: typeof res, next: () => void) => Promise<void>;
    await handler(req, res, vi.fn());
    if (replay) {
      expect(res.status).toHaveBeenLastCalledWith(200);
      await handler(req, res, vi.fn());
      expect(res.status).toHaveBeenLastCalledWith(409);
    }
    return headers["x-pdaa-task-nonce"];
  };
  const prepareId = "69f95d34-1588-4d31-8f2e-40a213d37c94";
  const completeId = "69f95d34-1588-4d31-8f2e-40a213d37c95";
  const nonce = await send("/internal/project-reports/prepare", { ...job, jobId: "25" }, prepareId, true);
  expect(acceptTaskNonce).toHaveBeenCalledWith(expect.objectContaining({ nonce, scheduledReport: true }));
  expect(prepare).toHaveBeenCalledExactlyOnceWith(schedule, job, prepareId, "25");
  await send("/internal/project-reports/complete", { ...receipt, jobId: "25" }, completeId);
  expect(res.status).toHaveBeenLastCalledWith(200);
  expect(complete).toHaveBeenLastCalledWith(schedule, receipt, completeId, "25");
  await send("/internal/project-reports/complete", { ...receipt, jobId: "invalid" }, completeId);
  expect(res.status).toHaveBeenLastCalledWith(400);
  expect(complete).toHaveBeenCalledTimes(1);
  await send("/internal/project-reports/complete", receipt, completeId);
  expect(res.status).toHaveBeenLastCalledWith(200);
  expect(complete).toHaveBeenLastCalledWith(schedule, receipt, completeId, undefined);
});

describe("connector webhook route authentication order", () => {
  it("passes an accepted signed dispatch and its server request ID to Jira once", async () => {
    const handlers: unknown[] = [];
    const app = { use: (handler: unknown) => handlers.push(handler) } as unknown as NestExpressApplication;
    const runOne = vi.fn().mockResolvedValue({ status: "page_committed" });
    const runtime = {
      acceptTaskNonce: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      acceptWebhook: vi.fn(),
    };
    const customerId = "13f95d34-1588-4d31-8f2e-40a213d37c91";
    const keyRing = {
      currentKeyId: "connector-test",
      keys: { "connector-test": Buffer.alloc(32, 9).toString("base64url") },
    };
    installConnectorRoutes(
      app, { CUSTOMER_ID: customerId, connectorTaskKeys: keyRing } as Config,
      runtime, { runOne } as never,
    );
    const path = "/internal/connectors/run";
    const rawBody = Buffer.from("{}");
    const signed = signConnectorTaskRequest({ method: "POST", path, body: rawBody, keyRing });
    const headers: Record<string, string> = { "content-type": "application/json", "x-request-id": "untrusted", ...signed };
    const correlationId = "69f95d34-1588-4d31-8f2e-40a213d37c92";
    const req = { method: "POST", path, url: path, rawBody, headers, correlationId, get: (name: string) => headers[name] };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const handler = handlers[0] as (request: typeof req, response: typeof res, next: () => void) => Promise<void>;
    await handler(req, res, vi.fn());
    expect(runtime.acceptTaskNonce).toHaveBeenCalledWith({
      nonce: signed["x-pdaa-task-nonce"],
      keyId: signed["x-pdaa-task-key"],
      timestampSeconds: signed["x-pdaa-task-time"],
      body: rawBody,
      dispatchCustomerId: customerId,
    });
    expect(runOne).toHaveBeenCalledWith(signed["x-pdaa-task-nonce"], correlationId);
    expect(res.status).toHaveBeenLastCalledWith(200);
    await handler(req, res, vi.fn());
    expect(res.status).toHaveBeenLastCalledWith(409);
    expect(runOne).toHaveBeenCalledTimes(1);
  });

  const scheduledRequestId = "69f95d34-1588-4d31-8f2e-40a213d37c92";
  it.each([
    ["scan", "scanScheduledProjects", '{"jobId":"25"}', [1, scheduledRequestId, "25"]],
    ["scan", "scanScheduledProjects", "{}", [1, scheduledRequestId, undefined]],
    ["purge", "purgeCaptureContent", '{"jobId":"25"}', [scheduledRequestId, "25"]],
    ["purge", "purgeCaptureContent", "{}", [scheduledRequestId, undefined]],
  ] as const)("dispatches the signed scheduled %s task once", async (task, operation, command, expectedArguments) => {
    const handlers: unknown[] = [];
    const app = { use: (handler: unknown) => handlers.push(handler) } as unknown as NestExpressApplication;
    const runtime = {
      acceptTaskNonce: vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false),
      acceptWebhook: vi.fn(),
    };
    const keyRing = {
      currentKeyId: "scheduled-update-test",
      keys: { "scheduled-update-test": Buffer.alloc(32, 17).toString("base64url") },
    };
    const dispatch = vi.fn().mockResolvedValue(2);
    installConnectorRoutes(app, { projectUpdateTaskKeys: keyRing } as Config, runtime,
      {} as never, { [operation]: dispatch } as never);
    const path = "/internal/project-updates/" + task;
    const rawBody = Buffer.from(command);
    const headers: Record<string, string> = { "content-type": "application/json", "x-request-id": "untrusted" };
    const req = { method: "POST", path, url: path, rawBody, headers,
      correlationId: scheduledRequestId, get: (name: string) => headers[name] };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const handler = handlers[0] as (request: typeof req, response: typeof res, next: () => void) => Promise<void>;
    const next = vi.fn();

    await handler(req, res, next);
    expect(res.status).toHaveBeenLastCalledWith(401);
    expect(runtime.acceptTaskNonce).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();

    Object.assign(headers, signConnectorTaskRequest({ method: "POST", path, body: rawBody, keyRing }));
    await handler(req, res, next);
    expect(res.status).toHaveBeenLastCalledWith(200);
    expect(res.json).toHaveBeenLastCalledWith({ processed: 2 });
    expect(dispatch).toHaveBeenCalledWith(...expectedArguments);
    await handler(req, res, next);
    expect(res.status).toHaveBeenLastCalledWith(409);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
  });

  it("passes bounded raw bytes to signature verification before parsing JSON", async () => {
    const middleware: unknown[] = [];
    const app = {
      use(handler: unknown) {
        middleware.push(handler);
      },
    } as unknown as NestExpressApplication;
    const runtime = {
      acceptTaskNonce: vi.fn(),
      acceptWebhook: vi.fn().mockRejectedValue({ code: "INVALID_WEBHOOK" }),
    };
    const config = {} as unknown as Config;
    installConnectorRoutes(app, config, runtime, {} as never);

    const rawBody = Buffer.from('{"webhookEvent":"jira:issue_updated"}', "utf8");
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-atlassian-webhook-identifier": "event-123",
      "x-hub-signature": `sha256=${"0".repeat(64)}`,
    };
    let responseCode = 0;
    const response = {
      status(code: number) {
        responseCode = code;
        return this;
      },
      json: vi.fn(),
    };
    const next = vi.fn();
    const request = {
      method: "POST",
      path: "/webhooks/jira/13f95d34-1588-4d31-8f2e-40a213d37c91",
      url: "/webhooks/jira/13f95d34-1588-4d31-8f2e-40a213d37c91",
      rawBody,
      body: "this field remains text and is deliberately not parsed",
      headers,
      get: (name: string) => headers[name.toLowerCase()],
    };
    const handler = middleware[0] as (
      request: {
        method: string;
        path: string;
        url: string;
        rawBody: Buffer;
        body: string;
        headers: Record<string, string>;
        get(name: string): string | undefined;
      },
      response: { status(code: number): unknown; json(body: unknown): void },
      next: () => void,
    ) => Promise<void>;

    await handler(request, response, next);

    expect(responseCode).toBe(401);
    expect(runtime.acceptWebhook).toHaveBeenCalledWith({
      sourceId: "13f95d34-1588-4d31-8f2e-40a213d37c91",
      eventId: "event-123",
      signature: headers["x-hub-signature"],
      rawBody,
    });
    expect(next).not.toHaveBeenCalled();
  });
});
