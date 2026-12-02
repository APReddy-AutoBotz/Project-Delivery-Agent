import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readGroundedReplySuggestions } from "../packages/domain/src/project-update-capture.js";
import { loadCapturedReplyInterpreter, loadLeadershipDraft, loadReplyProviderCatalog } from "../packages/platform/src/reply-interpreter.js";

const reply = "Status: The integration environment is ready.\nForecast finish remains 2026-12-08.";
const suggestions = [{ factType: "project.forecast", value: "2026-12-08" }] as const;

it("validates the exact supported reply values before returning inference", () => {
  const allowed = ["project.forecast"] as const;
  expect(readGroundedReplySuggestions(reply, allowed, { suggestions })).toEqual(suggestions);
  for (const output of [
    { suggestions: [{ factType: "project.forecast", value: "2026-12-09" }] },
    { suggestions: [{ factType: "project.status", value: "ready" }] },
    { suggestions: [...suggestions, ...suggestions] },
    { suggestions, classification: "HUMAN_CONFIRMED" },
  ]) expect(readGroundedReplySuggestions(reply, allowed, output)).toEqual([]);
  expect(readGroundedReplySuggestions("Status: Integration is not ready.", ["project.status"], {
    suggestions: [{ factType: "project.status", value: "ready" }],
  })).toEqual([]);
  const completeStatus = [{ factType: "project.status", value: "Integration is not ready." }];
  expect(readGroundedReplySuggestions("The project status is Integration is not ready.", ["project.status"], {
    suggestions: completeStatus,
  })).toEqual(completeStatus);
  expect(readGroundedReplySuggestions("Forecast: 2026-12-08 is no longer expected.", allowed, { suggestions })).toEqual([]);
  expect(readGroundedReplySuggestions(reply + "\nForecast: 2026-12-09", allowed, { suggestions })).toEqual([]);
});

it("binds the compatible provider to the operator-configured synthetic endpoint and bounded request", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pdaa-reply-"));
  const bearerFile = join(directory, "bearer"), configFile = join(directory, "provider.json"),
    catalogFile = join(directory, "catalog.json");
  const endpoint = "https://reply-provider.example.test/v1/chat/completions";
  try {
    await writeFile(bearerFile, "synthetic-provider-bearer\n");
    await writeFile(configFile, JSON.stringify({ dataClass: "SYNTHETIC_INTERNAL", endpoint, model: "fixture-model", bearerFile }));
    const config = { DATA_MODE: "synthetic", DEPLOYMENT_MODE: "local", NODE_ENV: "test" } as const;
    const profile = { id: "approved-private", file: configFile };
    await writeFile(catalogFile, JSON.stringify({ profiles: [profile] }));
    expect(loadReplyProviderCatalog(catalogFile, config)?.get(profile.id)?.metadata.model).toBe("fixture-model");
    expect(() => loadReplyProviderCatalog(catalogFile, { ...config, NODE_ENV: "production" }))
      .toThrow("Reply provider catalog unavailable");
    await writeFile(catalogFile, JSON.stringify({ profiles: [profile, profile] }));
    expect(() => loadReplyProviderCatalog(catalogFile, config)).toThrow("Reply provider catalog unavailable");
    const request = vi.fn<typeof fetch>(async () => Response.json({ choices: [{ finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ suggestions }), tool_calls: [], function_call: null } }] }));
    expect(loadCapturedReplyInterpreter(undefined, config, request)).toBeUndefined();
    expect(() => loadCapturedReplyInterpreter(configFile, { ...config, DATA_MODE: "customer" }, request))
      .toThrow("Reply interpretation configuration unavailable");
    const provider = loadCapturedReplyInterpreter(configFile, config, request)!;
    const allowed = ["project.forecast"] as const;
    const retained = reply + "\nUnrelated internal contact: synthetic-canary@example.test";
    expect(readGroundedReplySuggestions(retained, allowed, await provider.interpret(retained, allowed))).toEqual(suggestions);
    const [target, init] = request.mock.calls[0]!;
    expect(String(target)).toBe(endpoint);
    expect(init).toMatchObject({ method: "POST", redirect: "error", signal: expect.any(AbortSignal) });
    const { messages, ...envelope } = JSON.parse(String(init?.body));
    expect(envelope).toEqual({ model: "fixture-model", store: false, max_completion_tokens: 400,
      response_format: { type: "json_object" } });
    expect(messages).toHaveLength(2);
    expect(JSON.parse(messages[1].content)).toEqual({ allowedFactTypes: allowed, reply: "Forecast: 2026-12-08" });
    expect(await provider.interpret("Status: Integration is ready.\nForecast: 2026-12-08 is uncertain.", allowed))
      .toEqual({ suggestions: [] });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockRejectedValueOnce(new DOMException("Synthetic timeout", "TimeoutError"));
    await expect(provider.interpret(reply, allowed)).rejects.toThrow(/^Reply interpretation unavailable$/u);
    for (const extra of [{ tool_calls: [{}] }, { function_call: {} }, { role: "tool" }]) {
      request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop",
        message: { content: JSON.stringify({ suggestions }), ...extra } }] }));
      await expect(provider.interpret(reply, allowed)).rejects.toThrow(/^Reply interpretation unavailable$/u);
    }
    const slots = ["schedule", "update-freshness"];
    const order = [...slots].reverse();
    expect(() => loadLeadershipDraft(configFile, { ...config, DATA_MODE: "customer" }, request))
      .toThrow("Leadership drafting configuration unavailable");
    request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify({ order }), tool_calls: null } }] }));
    const draft = loadLeadershipDraft(configFile, config, request)!;
    expect(draft.metadata).toMatchObject({ provider: "OPENAI_COMPATIBLE", model: "fixture-model",
      promptRevision: "leadership-claim-order-v1", schemaRevision: "leadership-claim-order-v1" });
    expect(await draft(slots)).toEqual({ order });
    expect(JSON.parse(JSON.parse(String(request.mock.lastCall![1]?.body)).messages[1].content)).toEqual({ slots });
    request.mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop",
      message: { content: JSON.stringify({ order }), tool_calls: [{}] } }] }));
    await expect(draft(slots)).rejects.toThrow(/^Leadership drafting unavailable$/u);
  } finally {
    await Promise.all([bearerFile, configFile, catalogFile].map((file) => unlink(file).catch(() => {})));
    await rmdir(directory);
  }
});

it("SEC-PRV-001: customer reply routing sends and accepts only approved fields", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pdaa-customer-reply-"));
  const bearerFile = join(directory, "bearer"), configFile = join(directory, "provider.json"),
    catalogFile = join(directory, "catalog.json");
  const endpoint = "https://private-provider.example.test/v1/chat/completions";
  const runtime = { DATA_MODE: "customer", DEPLOYMENT_MODE: "customer", NODE_ENV: "production", AUTH_MODE: "oidc" } as const;
  const status = "Integration testing blocked.";
  const profile = { endpoint, model: "customer-fixture", bearerFile, allowForecastDates: true, allowedStatusValues: [status] };
  const complete = (output: unknown) => Response.json({ choices: [{ finish_reason: "stop",
    message: { content: JSON.stringify(output) } }] });
  const request = vi.fn<typeof fetch>(async () => complete({ suggestions }));
  const fields = ["project.status", "project.forecast"] as const;
  try {
    await writeFile(bearerFile, "synthetic-customer-bearer\n");
    await writeFile(catalogFile, JSON.stringify({ profiles: [{ id: "private", file: configFile }] }));
    await writeFile(configFile, JSON.stringify({ ...profile, dataClass: "RESTRICTED" }));
    expect(() => loadReplyProviderCatalog(catalogFile, runtime, request)).toThrow("Reply provider catalog unavailable");
    await writeFile(configFile, JSON.stringify({ ...profile, dataClass: "CONFIDENTIAL" }));
    expect(() => loadReplyProviderCatalog(catalogFile, { ...runtime, AUTH_MODE: "development" }, request))
      .toThrow("Reply provider catalog unavailable");
    expect(request).not.toHaveBeenCalled();
    const provider = loadReplyProviderCatalog(catalogFile, runtime, request)!.get("private")!;
    const restricted = "Contact synthetic-canary@example.test.";
    const retained = `Status: ${restricted}\nForecast: 2026-12-08\nUnrelated internal note`;
    expect(await provider.interpret(retained, fields)).toEqual({ suggestions });
    const [target, init] = request.mock.lastCall!;
    expect(String(target)).toBe(endpoint);
    const payload = JSON.parse(String(init?.body));
    expect(JSON.parse(payload.messages[1].content)).toEqual({ allowedFactTypes: ["project.forecast"], reply: "Forecast: 2026-12-08" });
    expect(JSON.stringify(payload)).not.toContain(restricted);
    expect(await provider.interpret(`Status: ${restricted}`, fields)).toEqual({ suggestions: [] });
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(complete({ suggestions: [{ factType: "project.status", value: restricted }] }));
    expect(await provider.interpret(retained, fields)).toEqual({ suggestions: [] });
    await writeFile(configFile, JSON.stringify({ ...profile, dataClass: "CONFIDENTIAL", allowForecastDates: false }));
    const statusOnly = loadReplyProviderCatalog(catalogFile, runtime, request)!.get("private")!;
    const approvedStatus = { suggestions: [{ factType: "project.status", value: status }] };
    request.mockResolvedValueOnce(complete(approvedStatus));
    expect(await statusOnly.interpret(`Status: ${status}\nForecast: 2026-12-08`, fields)).toEqual(approvedStatus);
    expect(JSON.parse(JSON.parse(String(request.mock.lastCall![1]?.body)).messages[1].content)).toEqual({
      allowedFactTypes: ["project.status"], reply: `Status: ${status}`,
    });
    expect(await statusOnly.check?.()).toBe(true);
  } finally {
    await Promise.all([bearerFile, configFile, catalogFile].map((file) => unlink(file).catch(() => {})));
    await rmdir(directory);
  }
});
