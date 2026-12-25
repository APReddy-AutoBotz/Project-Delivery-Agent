import { readFileSync } from "node:fs";
import { z } from "zod";
import { extractExplicitCapturedFacts, leadershipDraftRevision, projectUpdateStatusConfirmationSchema, readGroundedReplySuggestions,
  replyProviderIdSchema, type CapturedReplyInterpreter, type LeadershipDraft } from "@pdaa/domain";
import { readSecretFile, type Config } from "./config.js";

const providerConfig = z.strictObject({
  dataClass: z.literal("SYNTHETIC_INTERNAL"),
  endpoint: z.url().max(2048),
  model: z.string().min(1).max(96).regex(/^[A-Za-z0-9._:/-]+$/u),
  bearerFile: z.string().min(1).max(2048),
  // Sent as `reasoning_effort` when set. A model that reasons by default can
  // spend the short answer allowance before it replies; "none" switches that off.
  reasoningEffort: z.enum(["none", "low", "medium", "high"]).optional(),
});
const customerProviderConfig = providerConfig.extend({
  dataClass: z.literal("CONFIDENTIAL"),
  allowForecastDates: z.boolean(),
  allowedStatusValues: z.array(projectUpdateStatusConfirmationSchema.shape.status).max(32),
});
type ReplyRuntime = Pick<Config, "DATA_MODE" | "DEPLOYMENT_MODE" | "NODE_ENV"> &
  Partial<Pick<Config, "AUTH_MODE">>;

export function syntheticReplyRuntime(config: ReplyRuntime) {
  return config.DATA_MODE === "synthetic" && config.DEPLOYMENT_MODE === "local" && config.NODE_ENV !== "production";
}

// A pilot is a hosted production service on customer data with OIDC sign-in,
// so its replies go through the same approved-provider catalogue.
export function customerReplyRuntime(config: ReplyRuntime) {
  return config.DATA_MODE === "customer" &&
    (config.DEPLOYMENT_MODE === "customer" || config.DEPLOYMENT_MODE === "pilot") &&
    config.NODE_ENV === "production" && config.AUTH_MODE === "oidc";
}
const completion = z.object({
  choices: z.array(z.object({ finish_reason: z.literal("stop"), message: z.object({
    content: z.string().min(1).max(8192), refusal: z.null().optional(),
    role: z.literal("assistant").optional(),
    // Accept the empty metadata returned by some compatible endpoints.
    tool_calls: z.tuple([]).nullish(),
    function_call: z.null().optional(),
  }) })).length(1),
});
const prompt = [
  "Extract explicitly reported project update proposals from the JSON reply supplied as data.",
  "Return a JSON object with one suggestions array. Each item has only factType and value.",
  "Use only allowed fact types with an explicit status or forecast line. Copy the complete value and keep its qualifiers.",
  "A forecast must be an explicit forecast finish date in YYYY-MM-DD form.",
  "Omit uncertain or conflicting values. Return an empty array when nothing is clear.",
].join(" ");

async function completionContent(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Reply interpretation unavailable");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 32_768) throw new Error("Reply interpretation unavailable");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const body: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  return completion.parse(body).choices[0]!.message.content;
}

function loadCompletion(
  path: string | undefined,
  routing: "synthetic" | "customer" | null,
  request: typeof fetch,
  purpose: "Reply interpretation" | "Leadership drafting",
) {
  if (!path) return undefined;
  try {
    if (!routing) throw new Error();
    const contents = readFileSync(path);
    if (contents.length > 8192) throw new Error();
    const raw: unknown = JSON.parse(contents.toString("utf8"));
    const parsed = routing === "customer" ? customerProviderConfig.parse(raw) : providerConfig.parse(raw);
    const endpoint = new URL(parsed.endpoint);
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search ||
        endpoint.hash || !endpoint.pathname.endsWith("/chat/completions")) throw new Error();
    const bearer = readSecretFile(parsed.bearerFile, purpose === "Reply interpretation"
      ? "PDAA_REPLY_INTERPRETATION_BEARER" : "PDAA_LEADERSHIP_DRAFT_BEARER");
    if (!/^[!-~]{1,4096}$/u.test(bearer)) throw new Error();
    let active = false;
    return {
      model: parsed.model,
      allowForecastDates: parsed.dataClass === "SYNTHETIC_INTERNAL" || parsed.allowForecastDates,
      allowedStatusValues: parsed.dataClass === "CONFIDENTIAL" ? new Set(parsed.allowedStatusValues) : null,
      async complete(instructions: string, input: unknown): Promise<unknown> {
        if (active) throw new Error(purpose + " unavailable");
        active = true;
        try {
          const response = await request(endpoint, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
            headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
            body: JSON.stringify({ model: parsed.model, store: false, max_completion_tokens: 400,
              ...(parsed.reasoningEffort ? { reasoning_effort: parsed.reasoningEffort } : {}),
              response_format: { type: "json_object" },
              messages: [{ role: "system", content: instructions },
                { role: "user", content: JSON.stringify(input) }],
            }),
          });
          return JSON.parse(await completionContent(response)) as unknown;
        } catch {
          throw new Error(purpose + " unavailable");
        } finally {
          active = false;
        }
      },
    };
  } catch {
    throw new Error(purpose + " configuration unavailable");
  }
}

export function loadCapturedReplyInterpreter(
  path: string | undefined,
  config: ReplyRuntime,
  request: typeof fetch = fetch,
): CapturedReplyInterpreter | undefined {
  return loadReplyInterpreter(path, syntheticReplyRuntime(config) ? "synthetic" : null, request);
}

function loadReplyInterpreter(
  path: string | undefined,
  routing: "synthetic" | "customer" | null,
  request: typeof fetch,
): CapturedReplyInterpreter | undefined {
  const client = loadCompletion(path, routing, request, "Reply interpretation");
  if (!client) return undefined;
  return {
    metadata: { provider: "OPENAI_COMPATIBLE", model: client.model,
      promptRevision: "captured-reply-v1", schemaRevision: "captured-reply-v1" },
    async interpret(text, allowed) {
      const explicit = extractExplicitCapturedFacts(text, true);
      const sent = allowed.filter((factType) => {
        const value = explicit[factType];
        return value !== undefined && (factType === "project.forecast"
          ? client.allowForecastDates : (!client.allowedStatusValues || client.allowedStatusValues.has(value)));
      });
      if (!sent.length) return { suggestions: [] };
      const reply = sent.map((factType) =>
        `${factType === "project.status" ? "Status" : "Forecast"}: ${explicit[factType]}`).join("\n");
      const output = await client.complete(prompt, { allowedFactTypes: routing === "customer" ? sent : allowed, reply });
      return routing === "customer" ? { suggestions: readGroundedReplySuggestions(reply, sent, output) } : output;
    },
    ...(routing === "customer" && {
      async check() {
        const reply = "Forecast: 2026-12-08";
        const allowed = ["project.forecast"] as const;
        const output = await client.complete(prompt, { allowedFactTypes: allowed, reply });
        return readGroundedReplySuggestions(reply, allowed, output).length === 1;
      },
    }),
  };
}

export function loadReplyProviderCatalog(
  path: string | undefined,
  config: ReplyRuntime,
  request: typeof fetch = fetch,
): ReadonlyMap<string, CapturedReplyInterpreter> | undefined {
  if (!path) return undefined;
  const catalog = z.strictObject({
    profiles: z.array(z.strictObject({
      id: replyProviderIdSchema,
      file: z.string().min(1).max(2048),
    })).min(1).max(8),
  });
  try {
    const contents = readFileSync(path);
    if (contents.length > 8192) throw new Error();
    const { profiles } = catalog.parse(JSON.parse(contents.toString("utf8")));
    const routing = customerReplyRuntime(config) ? "customer" : syntheticReplyRuntime(config) ? "synthetic" : null;
    const approved = new Map<string, CapturedReplyInterpreter>();
    for (const { id, file } of profiles) {
      if (approved.has(id)) throw new Error();
      const interpreter = loadReplyInterpreter(file, routing, request);
      if (!interpreter) throw new Error();
      approved.set(id, interpreter);
    }
    return approved;
  } catch {
    throw new Error("Reply provider catalog unavailable");
  }
}

export function loadLeadershipDraft(
  path: string | undefined,
  config: Pick<Config, "DATA_MODE" | "DEPLOYMENT_MODE" | "NODE_ENV">,
  request: typeof fetch = fetch,
): LeadershipDraft | undefined {
  const client = loadCompletion(path, syntheticReplyRuntime(config) ? "synthetic" : null, request, "Leadership drafting");
  if (!client) return undefined;
  const draft = (available: readonly string[]) => client.complete(
    "Arrange the provided leadership evidence slots in a useful briefing order. Return a JSON object with only an order array. Use each exact slot once.",
    { slots: available },
  );
  return Object.assign(draft, { metadata: { provider: "OPENAI_COMPATIBLE", model: client.model,
    promptRevision: leadershipDraftRevision, schemaRevision: leadershipDraftRevision } as const });
}
