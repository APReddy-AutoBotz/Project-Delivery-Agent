// INT-ADM-004 / NFR-PORT-003: use the installed API and disposable HTTPS endpoints.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:https";
import { secret } from "./common.mjs";

export async function checkCustomerReplyProviders(page, base) {
  const providers = ["fixture-a", "fixture-b"];
  const checkedProviders = [];
  let calls = 0;
  const bearer = "Bearer " + secret("connector-secret");
  const server = createServer({
    key: secret("server.key"),
    cert: secret("server.crt"),
  }, async (request, response) => {
    calls += 1;
    try {
      const id = providers.find(
        (provider) => request.url === `/${provider}/v1/chat/completions`,
      );
      if (!id || request.method !== "POST" || request.headers.authorization !== bearer)
        throw new Error();
      let text = "";
      for await (const chunk of request) {
        text += chunk.toString("utf8");
        if (text.length > 8192) throw new Error();
      }
      const body = JSON.parse(text);
      assert.equal(body.model, id);
      assert.equal(body.store, false);
      assert.deepEqual(JSON.parse(body.messages[1].content), {
        allowedFactTypes: ["project.forecast"], reply: "Forecast: 2026-12-08",
      });
      checkedProviders.push(id);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        choices: [{
          finish_reason: "stop",
          message: { content: JSON.stringify({
            suggestions: [{ factType: "project.forecast", value: "2026-12-08" }],
          }) },
        }],
      }));
    } catch {
      response.writeHead(400).end();
    }
  });
  const listening = once(server, "listening");
  server.listen(2443);
  await listening;
  const post = async (action, label) => {
    const [response] = await Promise.all([
      page.waitForResponse((result) =>
        result.url() === `${base}/api/platform/reply-provider/${action}` &&
        result.request().method() === "POST"),
      page.getByRole("button", { name: label, exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
    return response.json();
  };
  const check = async (state) => {
    const result = await post("check", "Check reply provider");
    assert.equal(result.state, state);
    assert.deepEqual(Object.keys(result).sort(), ["state"]);
    await page.getByText(state === "AVAILABLE" ? "Reply provider is available."
      : "No reply provider is configured.", { exact: true }).waitFor();
  };
  try {
    const selection = page.getByLabel("Reply provider", { exact: true });
    assert.equal(await selection.inputValue(), "");
    await check("NOT_CONFIGURED");
    assert.equal(calls, 0);
    for (const [index, id] of [...providers, ""].entries()) {
      await selection.selectOption(id);
      const result = await post("selection", "Save reply provider");
      assert.equal(result.providerId, id || null);
      assert.equal(result.revision, index + 1);
      assert.deepEqual(result.approvedProviderIds, providers);
      assert.deepEqual(Object.keys(result).sort(), ["approvedProviderIds", "providerId", "revision"]);
      await check(id ? "AVAILABLE" : "NOT_CONFIGURED");
    }
    assert.deepEqual(checkedProviders, providers);
    assert.equal(calls, providers.length);
    return checkedProviders;
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
