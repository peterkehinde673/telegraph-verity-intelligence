import test from "node:test";
import assert from "node:assert/strict";
import { createIntentRouter } from "../dist/api.js";
import { createIntentHandlers } from "../dist/intent-handlers.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";

async function withGoogleFactCheck(claim, rating, callback) {
  const originalFetch = globalThis.fetch;
  const hadKey = Object.hasOwn(process.env, "GOOGLE_FACT_CHECK_API_KEY");
  const originalKey = process.env.GOOGLE_FACT_CHECK_API_KEY;
  process.env.GOOGLE_FACT_CHECK_API_KEY = "test-google-key";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "factchecktools.googleapis.com");
    assert.equal(url.searchParams.get("key"), "test-google-key");
    return Response.json({ claims: [{
      text: claim,
      claimReview: [{
        publisher: { name: "Test fact checker" },
        url: "https://fact-check.example/review",
        title: "Published claim review",
        textualRating: rating,
        reviewDate: "2026-11-20"
      }]
    }] });
  };
  try {
    return await callback();
  } finally {
    globalThis.fetch = originalFetch;
    if (hadKey) process.env.GOOGLE_FACT_CHECK_API_KEY = originalKey;
    else delete process.env.GOOGLE_FACT_CHECK_API_KEY;
  }
}

test("CONTENT_VERIFICATION_GENERAL uses matching published fact-check evidence", async () => {
  const claim = "The Eiffel Tower is located in Paris, France.";
  const result = await withGoogleFactCheck(claim, "True", () => createIntentRouter(createIntentHandlers()).dispatch({
    intent: "CONTENT_VERIFICATION_GENERAL",
    input: { content: claim }
  }));

  assert.equal(result.answer.verdict, "Verified");
  assert.equal(result.answer.evidence[0], "https://fact-check.example/review");
  assert.match(result.answer.answer, /Published fact-check ratings/);
  assert.deepEqual(validateVerityResponse(result, "CONTENT_VERIFICATION_GENERAL"), []);
});

test("CONTENT_VERIFICATION_GENERAL preserves false and mixed fact-check outcomes", async () => {
  const falseClaim = "A sample claim is false.";
  const falseResult = await withGoogleFactCheck(falseClaim, "False", () => createIntentRouter(createIntentHandlers()).dispatch({
    intent: "CONTENT_VERIFICATION_GENERAL",
    input: { content: falseClaim }
  }));
  assert.equal(falseResult.answer.verdict, "False");
  assert.deepEqual(validateVerityResponse(falseResult, "CONTENT_VERIFICATION_GENERAL"), []);

  const mixedClaim = "A sample claim is partly true.";
  const mixedResult = await withGoogleFactCheck(mixedClaim, "Half True", () => createIntentRouter(createIntentHandlers()).dispatch({
    intent: "CONTENT_VERIFICATION_GENERAL",
    input: { content: mixedClaim }
  }));
  assert.equal(mixedResult.answer.verdict, "Misleading");
  assert.deepEqual(validateVerityResponse(mixedResult, "CONTENT_VERIFICATION_GENERAL"), []);
});

test("CONTENT_VERIFICATION_GENERAL returns web-search leads as inconclusive evidence, never as a truth verdict", async () => {
  const originalFetch = globalThis.fetch;
  const priorGoogle = process.env.GOOGLE_FACT_CHECK_API_KEY;
  const priorJina = process.env.JINA_API_KEY;
  process.env.GOOGLE_FACT_CHECK_API_KEY = "test-google-key";
  process.env.JINA_API_KEY = "test-jina-key";
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "factchecktools.googleapis.com") return Response.json({ claims: [] });
    if (url.hostname === "s.jina.ai") return Response.json({ code: 200, data: [{
      title: "An independent source about the claim",
      url: "https://source.example/article",
      description: "A retrieved source excerpt that discusses the claim, but does not itself prove it."
    }] });
    throw new Error(`Unexpected host ${url.hostname}`);
  };
  try {
    const result = await createIntentRouter(createIntentHandlers()).dispatch({
      intent: "CONTENT_VERIFICATION_GENERAL",
      input: { content: "A factual claim without a published fact-check rating." }
    });
    assert.equal(result.answer.verdict, "Inconclusive");
    assert.equal(result.answer.evidence[0], "https://source.example/article");
    assert.match(result.answer.answer, /do not establish whether the claim is true or false/i);
    assert.equal(result.confidence, 0);
    assert.deepEqual(validateVerityResponse(result, "CONTENT_VERIFICATION_GENERAL"), []);
  } finally {
    globalThis.fetch = originalFetch;
    if (priorGoogle === undefined) delete process.env.GOOGLE_FACT_CHECK_API_KEY;
    else process.env.GOOGLE_FACT_CHECK_API_KEY = priorGoogle;
    if (priorJina === undefined) delete process.env.JINA_API_KEY;
    else process.env.JINA_API_KEY = priorJina;
  }
});
