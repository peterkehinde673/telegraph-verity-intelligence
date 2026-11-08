import test from "node:test";
import assert from "node:assert/strict";
import { createIntentHandlers } from "../dist/intent-handlers.js";
import { createIntentRouter } from "../dist/api.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";
import { alienVaultOtxLookup } from "../dist/intents/threat-intelligence.js";

const nvdRecord = (metrics = {}) => ({
  totalResults: 1,
  vulnerabilities: [{ cve: {
    id: "CVE-2024-12345",
    published: "2024-01-01T00:00:00.000",
    descriptions: [{ lang: "en", value: "A reproducible test vulnerability." }],
    references: [{ url: "https://nvd.nist.gov/vuln/detail/CVE-2024-12345" }],
    metrics
  } }]
});

const metric = (baseScore, type = "Primary") => [{ type, cvssData: { baseScore, baseSeverity: "HIGH", vectorString: "CVSS:3.1/test" } }];
const score = (label, value) => ({ label, score: value });

test("canonical handlers dispatch and preserve legacy names; TII pulse matches return the scored feed-report boolean", async () => {
  const handlers = createIntentHandlers({
    THREAT_INTELLIGENCE: { lookupImpl: async () => ({ pulse_count: 1, pulses: [{ name: "Known report", tags: [] }] }) },
    SENTIMENT_ANALYSIS: { classifyImpl: async () => [score("positive", 0.8), score("neutral", 0.1), score("negative", 0.1)] },
    CVE_LOOKUP: { fetchImpl: async () => Response.json(nvdRecord({ cvssMetricV31: metric(8.2), cvssMetricV40: metric(9.1) })) }
  });
  const router = createIntentRouter(handlers);
  const cases = [
    ["VULNERABILITY_TRIAGE_GENERAL", { cve_id: "CVE-2024-12345" }, "cvss_base_score"],
    ["CVE_LOOKUP_CVSS", { cve_id: "CVE-2024-12345" }, "cvss_score"],
    ["SENTIMENT_ANALYSIS_GENERAL", { text: "This is excellent." }, "sentiment"]
  ];
  for (const [intent, input, field] of cases) {
    const result = await router.dispatch({ intent, input });
    assert.ok(result, `${intent} should be routed`);
    assert.equal(result.intent, intent);
    assert.ok(Object.hasOwn(result.answer, field));
    assert.deepEqual(validateVerityResponse(result, intent), []);
  }
  for (const legacy of ["CVE_LOOKUP", "SENTIMENT_ANALYSIS", "THREAT_INTELLIGENCE", "VULNERABILITY_TRIAGE"]) {
    assert.equal(typeof handlers[legacy], "function", `${legacy} compatibility should remain`);
  }
  const tii = createIntentHandlers({
    THREAT_INTELLIGENCE: { lookupImpl: async () => ({ pulse_count: 1, pulses: [{ name: "Context only", tags: [] }] }) }
  });
  const tiiResult = await createIntentRouter(tii).dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: "203.0.113.9" } });
  assert.equal(tiiResult.verdict, "likely");
  assert.equal(tiiResult.answer.assessment, "reported_malicious");
  assert.equal(tiiResult.answer.malicious, true);
  assert.deepEqual(validateVerityResponse(tiiResult, "THREAT_INTELLIGENCE_INDICATOR"), []);
});

test("canonical CVE and vulnerability handlers return the requested v3.1 score without changing legacy CVE output", async () => {
  let calls = 0;
  const handlers = createIntentHandlers({
    CVE_LOOKUP: { fetchImpl: async () => {
      calls += 1;
      return Response.json(nvdRecord({ cvssMetricV31: metric(7.5), cvssMetricV40: metric(9.6) }));
    } }
  });
  const cve = await handlers.CVE_LOOKUP_CVSS({ cve_id: "cve-2024-12345" });
  const vulnerability = await handlers.VULNERABILITY_TRIAGE_GENERAL({ cve_id: "CVE-2024-12345" });
  const legacy = await handlers.CVE_LOOKUP({ cve_id: "CVE-2024-12345" });
  assert.equal(cve.answer.cvss_score, 7.5);
  assert.equal(vulnerability.answer.cvss_base_score, 7.5);
  assert.equal(legacy.answer.cvss.version, "4.0");
  assert.equal(calls, 4); // Three NVD lookups plus the legacy handler's KEV lookup.
});

test("canonical CVSS handlers abstain when NVD has no v3.1 score and reject malformed CVE input", async () => {
  const handlers = createIntentHandlers({
    CVE_LOOKUP: { fetchImpl: async () => Response.json(nvdRecord({ cvssMetricV40: metric(9.0) })) }
  });
  for (const intent of ["CVE_LOOKUP_CVSS", "VULNERABILITY_TRIAGE_GENERAL"]) {
    await assert.rejects(handlers[intent]({ cve_id: "CVE-2024-12345" }), /CVSS v3\.1/);
    await assert.rejects(handlers[intent]({ cve_id: "bad" }), /valid CVE/i);
  }
});

test("canonical CVSS handlers select the NVD primary v3.1 score even when a secondary score comes first", async () => {
  const secondaryFirst = [
    { type: "Secondary", cvssData: { baseScore: 2.1, baseSeverity: "LOW", vectorString: "CVSS:3.1/secondary" } },
    { type: "Primary", cvssData: { baseScore: 8.8, baseSeverity: "HIGH", vectorString: "CVSS:3.1/primary" } }
  ];
  const handlers = createIntentHandlers({
    CVE_LOOKUP: { fetchImpl: async () => Response.json(nvdRecord({ cvssMetricV31: secondaryFirst })) }
  });
  for (const [intent, field] of [["CVE_LOOKUP_CVSS", "cvss_score"], ["VULNERABILITY_TRIAGE_GENERAL", "cvss_base_score"]]) {
    const result = await handlers[intent]({ cve_id: "CVE-2024-12345" });
    assert.equal(result.answer[field], 8.8);
  }
});

test("canonical CVSS handlers do not substitute a secondary score when NVD has no primary v3.1 score", async () => {
  const handlers = createIntentHandlers({
    CVE_LOOKUP: { fetchImpl: async () => Response.json(nvdRecord({ cvssMetricV31: metric(6.4, "Secondary") })) }
  });
  await assert.rejects(handlers.VULNERABILITY_TRIAGE_GENERAL({ cve_id: "CVE-2024-12345" }), /CVSS v3\.1/);
});

test("canonical sentiment maps polarity, mixed evidence and ties into the exact enum and signed score", async () => {
  const examples = [
    [[score("positive", 0.8), score("neutral", 0.1), score("negative", 0.1)], "Positive", 0.7],
    [[score("negative", 0.7), score("neutral", 0.2), score("positive", 0.1)], "Negative", -0.6],
    [[score("neutral", 0.7), score("positive", 0.2), score("negative", 0.1)], "Neutral", 0.1],
    [[score("positive", 0.4), score("negative", 0.35), score("neutral", 0.25)], "Mixed", 0.05],
    [[score("positive", 0.34), score("neutral", 0.33), score("negative", 0.33)], "Positive", 0.01]
  ];
  for (const [scores, expectedLabel, expectedScore] of examples) {
    const handler = createIntentHandlers({ SENTIMENT_ANALYSIS: { classifyImpl: async () => scores } }).SENTIMENT_ANALYSIS_GENERAL;
    const result = await handler({ text: "A controlled test sentence." });
    assert.equal(result.answer.sentiment, expectedLabel);
    assert.equal(result.answer.score, expectedScore);
    assert.ok(result.answer.reason.length > 0);
    assert.deepEqual(validateVerityResponse(result, "SENTIMENT_ANALYSIS_GENERAL"), []);
  }
});

test("canonical sentiment rejects invalid text and abstains on malformed provider scores", async () => {
  await assert.rejects(createIntentHandlers().SENTIMENT_ANALYSIS_GENERAL({ text: "" }), /required for sentiment/i);
  await assert.rejects(createIntentHandlers({
    SENTIMENT_ANALYSIS: { classifyImpl: async () => [score("positive", 4)] }
  }).SENTIMENT_ANALYSIS_GENERAL({ text: "A test sentence." }), /returned invalid output/i);
});

test("canonical threat indicator returns the scored false value for a feed no-match without claiming benign status", async () => {
  const observed = [];
  const router = createIntentRouter(createIntentHandlers({
    THREAT_INTELLIGENCE: { lookupImpl: async (indicator, type) => {
      observed.push([indicator, type]);
      return { pulse_count: 0, pulses: [] };
    } }
  }));
  for (const value of ["Example.COM", "cve-2024-12345", "a".repeat(40), "2001:db8::1"]) {
    const result = await router.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: value } });
    assert.equal(result.verdict, "not_found");
    assert.equal(result.answer.assessment, "no_match");
    assert.equal(result.answer.malicious, false);
    assert.equal(result.malicious, false);
    assert.match(result.uncertainty[0].message, /does not establish that the indicator is benign/i);
    assert.deepEqual(validateVerityResponse(result, "THREAT_INTELLIGENCE_INDICATOR"), []);
  }
  assert.deepEqual(observed, [["example.com", "domain"], ["CVE-2024-12345", "cve"], ["a".repeat(40), "sha1"], ["2001:db8::1", "ip"]]);
  for (const actor of ["APT29", "APT28", "APT41", "APT123"]) {
    await assert.rejects(router.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: actor } }), /actor attribution is not supported/i);
  }
});

test("canonical threat indicator rejects malformed OTX HTTP 200 as provider unavailable", async () => {
  const handler = createIntentHandlers({
    THREAT_INTELLIGENCE: {
      lookupImpl: (indicator, type) => alienVaultOtxLookup(
        indicator,
        type,
        "test-token",
        async () => Response.json({})
      )
    }
  }).THREAT_INTELLIGENCE_INDICATOR;
  await assert.rejects(handler({ indicator: "example.com" }), error => {
    assert.equal(error.name, "IntentProviderUnavailableError");
    assert.match(error.message, /no configured threat-intelligence provider returned a usable result/i);
    return true;
  });
});

test("canonical threat indicator maps exact MalwareBazaar and Safe Browsing matches to the scored boolean", async () => {
  const hash = "a".repeat(64);
  const hashRouter = createIntentRouter(createIntentHandlers({
    MALWARE_DETECTION: { lookupImpl: async () => [{ source_id: `malwarebazaar:${hash}`, label: "Known malware family" }] }
  }));
  const hashMatch = await hashRouter.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: hash } });
  assert.equal(hashMatch.verdict, "confirmed");
  assert.equal(hashMatch.answer.malicious, true);
  assert.equal(hashMatch.answer.source, "MalwareBazaar");
  assert.deepEqual(validateVerityResponse(hashMatch, "THREAT_INTELLIGENCE_INDICATOR"), []);

  const urlRouter = createIntentRouter(createIntentHandlers({
    URL_SAFE: { lookupImpl: async () => [{ threat_type: "SOCIAL_ENGINEERING", threat_entry: "https://example.com/" }] }
  }));
  const urlMatch = await urlRouter.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: "https://example.com/" } });
  assert.equal(urlMatch.verdict, "confirmed");
  assert.equal(urlMatch.answer.malicious, true);
  assert.equal(urlMatch.answer.source, "Google Safe Browsing");
  assert.deepEqual(validateVerityResponse(urlMatch, "THREAT_INTELLIGENCE_INDICATOR"), []);

  const noMatchRouter = createIntentRouter(createIntentHandlers({
    MALWARE_DETECTION: { lookupImpl: async () => [] }
  }));
  const noMatch = await noMatchRouter.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: hash } });
  assert.equal(noMatch.verdict, "not_found");
  assert.equal(noMatch.answer.malicious, false);
  assert.match(noMatch.answer.summary, /does not establish that the indicator is benign/i);
  assert.deepEqual(validateVerityResponse(noMatch, "THREAT_INTELLIGENCE_INDICATOR"), []);
});

test("canonical threat indicator checks available hash feeds together and records disagreement", async () => {
  const hash = "b".repeat(64);
  const router = createIntentRouter(createIntentHandlers({
    MALWARE_DETECTION: { lookupImpl: async () => [] },
    THREAT_INTELLIGENCE: { lookupImpl: async () => ({ pulse_count: 1, pulses: [{ name: "Threat report", tags: ["malware"] }] }) }
  }));
  const result = await router.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: hash } });
  assert.equal(result.verdict, "likely");
  assert.equal(result.answer.malicious, true);
  assert.deepEqual(result.answer.source.split(", ").sort(), ["AlienVault OTX", "MalwareBazaar"]);
  assert.ok(result.uncertainty.some(item => item.code === "feed_disagreement"));
  assert.deepEqual(validateVerityResponse(result, "THREAT_INTELLIGENCE_INDICATOR"), []);
});

test("canonical threat indicator keeps a Safe Browsing no-match false without calling it safe", async () => {
  const router = createIntentRouter(createIntentHandlers({
    URL_SAFE: { lookupImpl: async () => [] }
  }));
  const result = await router.dispatch({ intent: "THREAT_INTELLIGENCE_INDICATOR", input: { indicator: "https://example.com/" } });
  assert.equal(result.verdict, "not_found");
  assert.equal(result.answer.malicious, false);
  assert.equal(result.answer.assessment, "no_match");
  assert.match(result.answer.summary, /does not establish that the indicator is benign/i);
  assert.deepEqual(validateVerityResponse(result, "THREAT_INTELLIGENCE_INDICATOR"), []);
});

test("canonical threat indicator returns provider unavailable when every configured feed fails", async () => {
  const handler = createIntentHandlers({
    THREAT_INTELLIGENCE: { lookupImpl: async () => { throw new Error("private provider diagnostic"); } }
  }).THREAT_INTELLIGENCE_INDICATOR;
  await assert.rejects(handler({ indicator: "203.0.113.8" }), error => {
    assert.equal(error.name, "IntentProviderUnavailableError");
    assert.doesNotMatch(error.message, /private provider diagnostic/i);
    return true;
  });
});
