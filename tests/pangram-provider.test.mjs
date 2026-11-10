import test from "node:test";
import assert from "node:assert/strict";
import { pangramDetect } from "../dist/providers/pangram.js";

const done = (prediction_short, fractions = [0.7, 0.2, 0.1]) => ({
  stage: "STAGE_SUCCESS", version: "4.0", headline: prediction_short, prediction_short,
  fraction_ai: fractions[0], fraction_ai_assisted: fractions[1], fraction_human: fractions[2],
  windows: [{ label: "AI-Generated", confidence: "High", text: "private passage not for output" }]
});

function fakeFetch(payload) {
  let polls = 0;
  return async (url, init) => {
    assert.equal(init.headers["x-api-key"], "test-key");
    if (init.method === "POST") {
      assert.equal(url, "https://text.external-api.pangram.com/task");
      assert.deepEqual(JSON.parse(init.body), { text: "sample text", public_dashboard_link: false });
      return Response.json({ task_id: "123e4567-e89b-12d3-a456-426614174000" });
    }
    polls++;
    return Response.json(payload);
  };
}

for (const [label, expected] of [["AI Detected", "ai_likely"], ["Human", "human_likely"], ["Mixed", "mixed"], ["Uncertain", "indeterminate"], ["AI", "ai_likely"]]) {
  test(`Pangram maps documented ${label} class without exposing window text`, async () => {
    const result = await pangramDetect("sample text", { apiKey: "test-key", fetchImpl: fakeFetch(done(label)), timeoutMs: 1000 });
    assert.equal(result.signal, expected);
    assert.equal(result.providerVersion, "4.0");
    assert.ok(Math.abs(result.ai_probability - 0.9) < 1e-12);
    assert.ok(result.indicators.every(item => !item.includes("private passage")));
  });
}

test("Pangram rejects malformed fractions", async () => {
  await assert.rejects(() => pangramDetect("sample text", { apiKey: "test-key", fetchImpl: fakeFetch(done("Mixed", [0.8, 0.3, 0.1])), timeoutMs: 1000 }), /pangram_invalid_fractions/);
});

test("Pangram rejects oversized request text before network access", async () => {
  let called = false;
  await assert.rejects(() => pangramDetect("x".repeat(257), { apiKey: "test-key", fetchImpl: async () => { called = true; throw new Error(); } }), /pangram_input_too_large/);
  assert.equal(called, false);
});

test("Pangram rejects failed task submission and sanitizes provider response into a bounded error", async () => {
  await assert.rejects(() => pangramDetect("sample text", { apiKey: "test-key", fetchImpl: async () => new Response("", { status: 402 }), timeoutMs: 1000 }), /pangram_http_402/);
});
