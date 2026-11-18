import test from "node:test";
import assert from "node:assert/strict";
import { detectAiText } from "../dist/intents/ai-text-detection.js";

test("AI text detection reports a likely AI signal with normalized probability", async () => {
  const result = await detectAiText("generated sample", {
    detectImpl: async () => ({
      signal: "ai_likely",
      ai_probability: 0.93,
      indicators: ["Detector found a strong AI-generation signal."],
      source_id: "detector:example"
    }),
    now: () => "2026-10-05T15:00:00.000Z"
  });

  assert.equal(result.verdict, "likely");
  assert.equal(result.answer.signal, "ai_likely");
  assert.equal(result.answer.ai_probability, 0.93);
  assert.equal(result.evidence[0]?.source_id, "detector:example:0");
});

test("AI text detection reports a human-likely signal without claiming authorship", async () => {
  const result = await detectAiText("human sample", {
    detectImpl: async () => ({
      signal: "human_likely",
      ai_probability: 0.08,
      indicators: ["Detector found a low AI-generation signal."]
    })
  });

  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.signal, "human_likely");
  assert.equal(result.confidence, 0.92);
  assert.match(result.uncertainty[0]?.code ?? "", /authorship/);
});

test("AI text detection abstains on an indeterminate detector result", async () => {
  const result = await detectAiText("uncertain sample", {
    detectImpl: async () => ({
      signal: "indeterminate",
      ai_probability: null,
      indicators: ["Detector confidence is insufficient."]
    })
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
});

test("AI text detection rejects an out-of-range probability instead of clamping it", async () => {
  const result = await detectAiText("sample", {
    detectImpl: async () => ({
      signal: "ai_likely",
      ai_probability: 2,
      indicators: []
    })
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.answer.signal, "indeterminate");
  assert.equal(result.answer.ai_probability, null);
  assert.equal(result.uncertainty[0]?.code, "ai_detector_invalid_response");
});

test("AI text detection rejects empty content before calling the detector", async () => {
  let called = false;
  const result = await detectAiText(" ", {
    detectImpl: async () => {
      called = true;
      return { signal: "indeterminate", ai_probability: null, indicators: [] };
    }
  });

  assert.equal(result.verdict, "rejected");
  assert.equal(called, false);
});

test("AI text detection rejects text over the canonical UTF-8 byte limit before provider access", async () => {
  let called = false;
  const result = await detectAiText("é".repeat(129), {
    detectImpl: async () => {
      called = true;
      return { signal: "indeterminate", ai_probability: null, indicators: [] };
    }
  });
  assert.equal(result.verdict, "rejected");
  assert.equal(result.uncertainty[0]?.code, "ai_text_too_large");
  assert.equal(called, false);
});

test("AI text detection preserves safe Pangram credit and credential diagnostics", async () => {
  for (const [error, code, message] of [
    ["pangram_http_402", "pangram_http_402", /insufficient credits/],
    ["pangram_http_401", "pangram_http_401", /rejected the configured API credential/],
    ["pangram_models_http_503", "pangram_models_http_503", /temporarily unavailable/]
  ]) {
    const result = await detectAiText("short text", { detectImpl: async () => { throw new Error(error); } });
    assert.equal(result.uncertainty[0]?.code, code);
    assert.match(result.uncertainty[0]?.message ?? "", message);
  }
});
