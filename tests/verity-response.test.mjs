import test from "node:test";
import assert from "node:assert/strict";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";

const validResponse = {
  intent: "FACT_CHECK",
  verdict: "uncertain",
  confidence: 0.4,
  answer: { claim: "Example claim", result: "uncertain" },
  evidence: [{
    source_id: "fixture:example",
    source_type: "fixture",
    title: "Example source",
    retrieved_at: "2026-10-14T00:00:00.000Z",
    metadata: { checked: true, count: 1, note: null }
  }],
  uncertainty: [{ code: "limited_sources", message: "Only one source was available." }],
  retrieved_at: "2026-10-14T00:00:00.000Z"
};

test("accepts a complete Verity response and its expected intent", () => {
  assert.deepEqual(validateVerityResponse(validResponse, "FACT_CHECK"), []);
});

test("rejects malformed top-level response fields", () => {
  const malformed = {
    ...validResponse,
    intent: "NOT_A_VERITY_INTENT",
    verdict: "made-up",
    confidence: Number.NaN,
    answer: undefined,
    retrieved_at: "not-a-timestamp"
  };

  const errors = validateVerityResponse(malformed, "FACT_CHECK");
  assert.ok(errors.includes("intent must be a supported Verity Intent"));
  assert.ok(errors.includes("verdict must be a supported Verity verdict"));
  assert.ok(errors.includes("confidence must be a finite number"));
  assert.ok(errors.includes("answer is required"));
  assert.ok(errors.includes("retrieved_at must be a valid timestamp"));
});

test("rejects a response attributed to a different requested intent", () => {
  assert.deepEqual(
    validateVerityResponse(validResponse, "NEWS_SEARCH"),
    ["intent must match the requested Intent"]
  );
});

test("rejects malformed evidence and non-scalar metadata", () => {
  const malformed = {
    ...validResponse,
    evidence: [null, {
      source_id: "",
      source_type: 3,
      retrieved_at: "invalid-date",
      url: 7,
      metadata: { nested: { value: "not scalar" }, nonFinite: Number.POSITIVE_INFINITY }
    }]
  };

  const errors = validateVerityResponse(malformed);
  assert.ok(errors.includes("evidence[0] must be an object"));
  assert.ok(errors.includes("evidence[1].source_id is required"));
  assert.ok(errors.includes("evidence[1].source_type is required"));
  assert.ok(errors.includes("evidence[1].retrieved_at must be a valid timestamp"));
  assert.ok(errors.includes("evidence[1].url must be a string"));
  assert.ok(errors.includes("evidence[1].metadata values must be JSON scalars"));
});

test("rejects malformed uncertainty entries", () => {
  const errors = validateVerityResponse({ ...validResponse, uncertainty: [null, { code: "", message: 1 }] });
  assert.ok(errors.includes("uncertainty[0] must be an object"));
  assert.ok(errors.includes("uncertainty[1].code is required"));
  assert.ok(errors.includes("uncertainty[1].message is required"));
});

test("canonical response validation enforces typed fields and accepts explicit abstentions", () => {
  const base = {
    verdict: "confirmed",
    confidence: 0.8,
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-11-01T00:00:00.000Z"
  };
  const valid = [
    { ...base, intent: "THREAT_INTELLIGENCE_INDICATOR", malicious: true, answer: { malicious: true } },
    { ...base, intent: "CVE_LOOKUP_CVSS", cvss_score: 7.5, answer: { cve_id: "CVE-2024-12345", cvss_score: 7.5, severity: "HIGH", description: "Test CVE", published: "2024-01-01", references: [] } },
    { ...base, intent: "VULNERABILITY_TRIAGE_GENERAL", cvss_base_score: 6.2, answer: { cvss_base_score: 6.2 } },
    { ...base, intent: "SENTIMENT_ANALYSIS_GENERAL", sentiment: "Mixed", score: 0.1, reason: "Both polarity scores exceed neutral.", answer: { sentiment: "Mixed", score: 0.1, reason: "Both polarity scores exceed neutral." } }
  ];
  for (const response of valid) assert.deepEqual(validateVerityResponse(response, response.intent), []);

  const malformed = {
    ...base,
    intent: "CVE_LOOKUP_CVSS",
    cvss_score: 12,
    answer: { cve_id: "CVE-2024-12345", cvss_score: 8, severity: "HIGH", description: "Test CVE", published: "2024-01-01", references: [] }
  };
  const errors = validateVerityResponse(malformed, malformed.intent);
  assert.ok(errors.some(error => error.includes("top-level cvss_score must match")));
  const outOfRange = validateVerityResponse({ ...malformed, answer: { ...malformed.answer, cvss_score: 12 } }, malformed.intent);
  assert.ok(outOfRange.some(error => error.includes("cvss_score")));

  const abstention = {
    ...base,
    intent: "SENTIMENT_ANALYSIS_GENERAL",
    verdict: "insufficient_evidence",
    confidence: 0,
    sentiment: null,
    score: null,
    reason: "No classifier evidence is available.",
    answer: { sentiment: null, score: null, reason: "No classifier evidence is available." }
  };
  assert.deepEqual(validateVerityResponse(abstention, abstention.intent), []);
});

test("rejects a non-object response", () => {
  assert.deepEqual(validateVerityResponse(null), ["response must be an object"]);
});
