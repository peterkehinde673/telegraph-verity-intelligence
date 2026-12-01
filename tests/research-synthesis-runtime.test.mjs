import test from "node:test";
import assert from "node:assert/strict";
import { createIntentRouter } from "../dist/api.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";
import { createIntentHandlers } from "../dist/intent-handlers.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

async function withEnvironment(apiKey, fetchImpl, callback) {
  const originalFetch = globalThis.fetch;
  const hadKey = Object.hasOwn(process.env, "JINA_API_KEY");
  const originalKey = process.env.JINA_API_KEY;
  if (apiKey === null) delete process.env.JINA_API_KEY;
  else process.env.JINA_API_KEY = apiKey;
  globalThis.fetch = fetchImpl;
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
    if (hadKey) process.env.JINA_API_KEY = originalKey;
    else delete process.env.JINA_API_KEY;
  }
}

test("Research Synthesis combines Jina and Wikipedia evidence into a concise grounded answer", async () => {
  const seen = [];
  const result = await withEnvironment("test-key", async (input, init) => {
    const url = new URL(String(input));
    seen.push(url.hostname);
    if (url.hostname === "s.jina.ai") {
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-key");
      return jsonResponse({
        code: 200,
        data: [
          {
            title: "Sleep apnea causes and risk factors",
            url: "https://sleep-journal.example/apnea",
            description: "Sleep apnea can be caused by airway obstruction. Obesity and airway anatomy are common risk factors."
          },
          {
            title: "Clinical overview of obstructive sleep apnea",
            url: "https://medical-review.example/sleep-apnea",
            description: "Obstructive sleep apnea occurs when airway muscles relax during sleep. Risk is associated with obesity and age."
          }
        ]
      });
    }
    if (url.hostname === "en.wikipedia.org") {
      return jsonResponse({
        pages: [{
          id: 123,
          key: "Sleep_apnea",
          title: "Sleep apnea",
          description: "Sleep apnea is a disorder characterized by pauses in breathing during sleep.",
          excerpt: "Common forms include obstructive and central sleep apnea."
        }]
      });
    }
    throw new Error(`Unexpected test provider: ${url.hostname}`);
  }, async () => createIntentRouter(createIntentHandlers()).dispatch({
    intent: "RESEARCH_SYNTHESIS_GENERAL",
    input: { question: "What causes sleep apnea?" }
  }));

  assert.deepEqual(new Set(seen), new Set(["s.jina.ai", "en.wikipedia.org"]));
  assert.equal(result.verdict, "likely");
  assert.equal(result.source_count, 3);
  assert.equal(result.sources.length, 3);
  assert.match(result.answer, /Sleep apnea can be caused by airway obstruction/);
  assert.doesNotMatch(result.answer, /Available source excerpts/);
  assert.equal(result.brief, "Sleep apnea can be caused by airway obstruction.");
  assert.deepEqual(validateVerityResponse(result, "RESEARCH_SYNTHESIS_GENERAL"), []);
});

test("Research Synthesis uses Crossref abstracts when web and encyclopedia search return no results", async () => {
  const seen = [];
  const result = await withEnvironment(null, async (input) => {
    const url = new URL(String(input));
    seen.push(url.hostname);
    if (url.hostname === "en.wikipedia.org") return jsonResponse({ pages: [] });
    if (url.hostname === "api.crossref.org") {
      return jsonResponse({
        message: {
          items: [{
            DOI: "10.1234/example.2026",
            title: ["Sleep apnea and airway obstruction"],
            URL: "https://doi.org/10.1234/example.2026",
            abstract: "<jats:p>Sleep apnea occurs when breathing repeatedly stops during sleep.</jats:p>"
          }]
        }
      });
    }
    throw new Error(`Unexpected test provider: ${url.hostname}`);
  }, async () => createIntentRouter(createIntentHandlers()).dispatch({
    intent: "RESEARCH_SYNTHESIS_GENERAL",
    input: { question: "How does sleep apnea affect breathing?" }
  }));

  assert.deepEqual(new Set(seen), new Set(["en.wikipedia.org", "api.crossref.org"]));
  assert.equal(result.source_count, 1);
  assert.match(result.answer, /Sleep apnea occurs when breathing repeatedly stops during sleep/);
  assert.equal(result.brief, "Sleep apnea occurs when breathing repeatedly stops during sleep.");
  assert.deepEqual(validateVerityResponse(result, "RESEARCH_SYNTHESIS_GENERAL"), []);
});
