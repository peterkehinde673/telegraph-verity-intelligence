import test from "node:test";
import assert from "node:assert/strict";
import { classifyWithOpenAiModeration } from "../dist/providers/openai-moderation.js";
import { createIntentHandlers } from "../dist/intent-handlers.js";
import { createIntentRouter } from "../dist/api.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";

const categoryKeys = [
  "sexual", "sexual/minors", "harassment", "harassment/threatening", "hate", "hate/threatening",
  "illicit", "illicit/violent", "self-harm", "self-harm/intent", "self-harm/instructions", "violence", "violence/graphic"
];

function resultPayload({ flagged = false, category = "violence", score = 0.1 } = {}) {
  const categories = Object.fromEntries(categoryKeys.map((key) => [key, false]));
  const category_scores = Object.fromEntries(categoryKeys.map((key) => [key, 0]));
  if (flagged) {
    categories[category] = true;
    category_scores[category] = score;
  }
  return { results: [{ flagged, categories, category_scores }] };
}

test("OpenAI moderation uses the documented endpoint and model and maps a flagged category", async () => {
  let observed;
  const findings = await classifyWithOpenAiModeration("test content", {
    apiKey: "test-key",
    fetchImpl: async (url, init) => {
      observed = { url: String(url), init, body: JSON.parse(init.body) };
      return Response.json(resultPayload({ flagged: true, category: "violence", score: 0.32 }));
    }
  });
  assert.equal(observed.url, "https://api.openai.com/v1/moderations");
  assert.equal(observed.init.method, "POST");
  assert.equal(observed.init.headers.authorization, "Bearer test-key");
  assert.deepEqual(observed.body, { model: "omni-moderation-latest", input: "test content" });
  assert.deepEqual(findings.map(({ category, score, flagged }) => ({ category, score, flagged })), [
    { category: "violence", score: 0.32, flagged: true }
  ]);
});

test("OpenAI moderation preserves the provider flag even below the local numeric threshold", async () => {
  const router = createIntentRouter(createIntentHandlers({
    CONTENT_MODERATION: { classifyImpl: async () => [{ category: "violence", score: 0.32, flagged: true, rationale: "Provider flagged violence." }] }
  }));
  const response = await router.dispatch({ intent: "CONTENT_MODERATION_GENERAL", input: { text: "test content" } });
  assert.equal(response.answer.verdict, "Flagged");
  assert.equal(response.answer.flagged, true);
  assert.deepEqual(response.answer.categories, ["violence"]);
  assert.deepEqual(validateVerityResponse(response, "CONTENT_MODERATION_GENERAL"), []);
});

test("OpenAI moderation maps a clean result to a benign finding without inventing a safety score", async () => {
  const findings = await classifyWithOpenAiModeration("ordinary text", {
    apiKey: "test-key",
    fetchImpl: async () => Response.json(resultPayload())
  });
  assert.deepEqual(findings, [{
    category: "benign",
    score: 0,
    flagged: false,
    rationale: "OpenAI Moderation did not flag a supported policy category."
  }]);
});

test("OpenAI moderation fails closed on malformed provider data and unsuccessful responses", async () => {
  await assert.rejects(classifyWithOpenAiModeration("text", {
    apiKey: "test-key",
    fetchImpl: async () => Response.json({ results: [{ flagged: false, categories: {}, category_scores: {} }] })
  }), /incomplete category data/);
  await assert.rejects(classifyWithOpenAiModeration("text", {
    apiKey: "test-key",
    fetchImpl: async () => new Response(null, { status: 429 })
  }), /HTTP 429/);
});

test("OpenAI moderation timeout aborts the provider request", async () => {
  let observedSignal;
  await assert.rejects(classifyWithOpenAiModeration("text", {
    apiKey: "test-key",
    timeoutMs: 5,
    fetchImpl: async (_url, init) => {
      observedSignal = init.signal;
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }
  }), /AbortError|aborted/i);
  assert.equal(observedSignal.aborted, true);
});
