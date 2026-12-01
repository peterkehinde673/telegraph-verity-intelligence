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
    assert.match(result.answer.explanation, /No sufficiently matching claim text/);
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

async function runGoogleFactCheck(claim, results) {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.GOOGLE_FACT_CHECK_API_KEY;
  process.env.GOOGLE_FACT_CHECK_API_KEY = "test-key";
  globalThis.fetch = async () => new Response(JSON.stringify({ claims: results }), { status: 200 });
  try {
    const handler = createIntentHandlers().FACT_CHECK;
    assert.ok(handler);
    return await handler({ claim });
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.GOOGLE_FACT_CHECK_API_KEY;
    else process.env.GOOGLE_FACT_CHECK_API_KEY = originalKey;
  }
}

test("Fact Check accepts only a high-overlap wording variant and keeps the published rating", async () => {
  const claim = "Earth has one natural satellite, the Moon.";
  const result = await runGoogleFactCheck(claim, [{
    text: "The Earth has one natural satellite called the Moon.",
    claimReview: [{
      publisher: { name: "Example Fact Check" },
      url: "https://factcheck.example/moon",
      title: "Earth's natural satellite",
      textualRating: "Mostly True"
    }]
  }]);

  assert.equal(result.answer.verdict, "mostly_true");
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.evidence.length, 1);
  assert.match(result.evidence[0].excerpt, /Earth has one natural satellite called the Moon/i);
  assert.match(result.evidence[0].excerpt, /Example Fact Check.*Mostly True/);
});

test("Fact Check rejects a reversed relationship and a negation mismatch", async () => {
  const reversed = await runGoogleFactCheck("The Sun orbits Earth.", [{
    text: "Earth orbits the Sun.",
    claimReview: [{ url: "https://factcheck.example/orbit", textualRating: "True" }]
  }]);
  assert.equal(reversed.answer.verdict, "unverified");
  assert.deepEqual(reversed.evidence, []);

  const negation = await runGoogleFactCheck("The drug did not cause fever.", [{
    text: "The drug did cause fever.",
    claimReview: [{ url: "https://factcheck.example/drug", textualRating: "False" }]
  }]);
  assert.equal(negation.answer.verdict, "unverified");
  assert.deepEqual(negation.evidence, []);
});

test("Fact Check reports conflicting matched publishers as Mixed", async () => {
  const claim = "The Moon is Earth's only natural satellite.";
  const result = await runGoogleFactCheck(claim, [
    { text: claim, claimReview: [{ url: "https://factcheck.example/a", textualRating: "True" }] },
    { text: claim, claimReview: [{ url: "https://factcheck.example/b", textualRating: "False" }] }
  ]);

  assert.equal(result.answer.verdict, "mixed");
  assert.equal(result.evidence.length, 2);
});

test("Fact Check leaves unknown ratings Unverified and produces stable answer fields", async () => {
  const claim = "A newly reported claim has a published review.";
  const results = [{
    text: claim,
    claimReview: [{ url: "https://factcheck.example/unknown", textualRating: "Inconclusive" }]
  }];
  const first = await runGoogleFactCheck(claim, results);
  const second = await runGoogleFactCheck(claim, results);

  assert.equal(first.answer.verdict, "unverified");
  assert.equal(first.verdict, "insufficient_evidence");
  assert.deepEqual(first.answer, second.answer);
  assert.deepEqual(first.evidence.map(({ source_id, title, url, excerpt }) => ({ source_id, title, url, excerpt })),
    second.evidence.map(({ source_id, title, url, excerpt }) => ({ source_id, title, url, excerpt })));
});

test("Fact Check normalizes common publisher rating labels without treating unknown ratings as false", async () => {
  const claim = "A publisher reviewed this testable claim.";
  const cases = [
    ["Mostly False", "mostly_false"],
    ["Needs Context", "misleading"],
    ["Half True", "mixed"],
    ["Incorrect", "false"],
    ["Unproven", "unverified"]
  ];
  for (const [textualRating, expected] of cases) {
    const result = await runGoogleFactCheck(claim, [{
      text: claim,
      claimReview: [{ url: `https://factcheck.example/${encodeURIComponent(textualRating)}`, textualRating }]
    }]);
    assert.equal(result.answer.verdict, expected, textualRating);
  }
});
