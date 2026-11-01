import test from "node:test";
import assert from "node:assert/strict";
import { VERITY_INTENTS } from "../dist/intents/catalogue.js";
import { TELEGRAPH_CANONICAL_NAME } from "../dist/intents/canonical-name.js";

test("every local route name has an explicit canonical Telegraph name", () => {
  assert.deepEqual(Object.keys(TELEGRAPH_CANONICAL_NAME).sort(), [...VERITY_INTENTS].sort());
  assert.equal(new Set(Object.values(TELEGRAPH_CANONICAL_NAME)).size, 35);
  assert.equal(TELEGRAPH_CANONICAL_NAME.CVE_LOOKUP_CVSS, "CVE_LOOKUP_CVSS");
  assert.equal(TELEGRAPH_CANONICAL_NAME.SENTIMENT_ANALYSIS_GENERAL, "SENTIMENT_ANALYSIS_GENERAL");
  assert.equal(TELEGRAPH_CANONICAL_NAME.THREAT_INTELLIGENCE_INDICATOR, "THREAT_INTELLIGENCE_INDICATOR");
  assert.equal(TELEGRAPH_CANONICAL_NAME.VULNERABILITY_TRIAGE_GENERAL, "VULNERABILITY_TRIAGE_GENERAL");
});
