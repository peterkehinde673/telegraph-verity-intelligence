import test from "node:test";
import assert from "node:assert/strict";
import { googleFactCheck } from "../dist/providers/google-fact-check.js";
import { createIntentHandlers } from "../dist/intent-handlers.js";

test("Google Fact Check adapter normalizes published reviews", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.pathname, "/v1alpha1/claims:search");
    assert.equal(parsed.searchParams.get("key"), "test-key");
    return new Response(JSON.stringify({ claims: [{ claimReview: [{ url: "https://example.com/fact-check", title: "Test review", reviewDate: "2026-10-06T00:00:00Z", textualRating: "False" }] }] }), { status: 200 });
  };
  try {
    const result = await googleFactCheck("A test claim", "test-key");
    assert.equal(result[0]?.claimReview?.[0]?.textualRating, "False");
  } finally { globalThis.fetch = original; }
});

test("Fact Check excludes a false rating for a different claim returned by search", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GOOGLE_FACT_CHECK_API_KEY;
  process.env.GOOGLE_FACT_CHECK_API_KEY = "test-key";
  globalThis.fetch = async () => new Response(JSON.stringify({ claims: [{
    text: "A video claiming that the Eiffel Tower is burning is AI-generated.",
    claimReview: [{
      url: "https://factcheck.example/eiffel-video",
      title: "AI-generated Eiffel Tower video",
      textualRating: "False"
    }]
  }] }), { status: 200 });

  try {
    const handler = createIntentHandlers().FACT_CHECK;
    assert.ok(handler);
    const result = await handler({ claim: "The Eiffel Tower is located in Paris, France." });
    assert.equal(result.answer.verdict, "unverified");
    assert.equal(result.verdict, "insufficient_evidence");
    assert.deepEqual(result.evidence, []);
    assert.match(result.answer.explanation, /No exact claim-text match/);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GOOGLE_FACT_CHECK_API_KEY;
    else process.env.GOOGLE_FACT_CHECK_API_KEY = originalKey;
  }
});

test("Fact Check uses ratings only when the returned claim text matches", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GOOGLE_FACT_CHECK_API_KEY;
  process.env.GOOGLE_FACT_CHECK_API_KEY = "test-key";
  globalThis.fetch = async () => new Response(JSON.stringify({ claims: [{
    text: "the eiffel tower is located in paris france",
    claimReview: [{
      url: "https://factcheck.example/location",
      title: "Eiffel Tower location",
      textualRating: "True"
    }]
  }] }), { status: 200 });

  try {
    const handler = createIntentHandlers().FACT_CHECK;
    assert.ok(handler);
    const result = await handler({ claim: "The Eiffel Tower is located in Paris, France." });
    assert.equal(result.answer.verdict, "true");
    assert.equal(result.verdict, "confirmed");
    assert.equal(result.evidence.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GOOGLE_FACT_CHECK_API_KEY;
    else process.env.GOOGLE_FACT_CHECK_API_KEY = originalKey;
  }
});
