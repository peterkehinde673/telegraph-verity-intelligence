import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { VERITY_INTENTS } from "../dist/intents/catalogue.js";
import { TELEGRAPH_CANONICAL_NAME } from "../dist/intents/canonical-name.js";

function listFrom(text, pattern) {
  const match = text.match(pattern);
  assert.ok(match, "expected intent list to exist");
  return match[1].split(",").map(value => value.trim()).filter(Boolean);
}

function manifestIntentLists(text) {
  const endpoint = listFrom(text, /^    intents: \[([^\]]+)\]$/m);
  const enumBlock = text.match(/^    intent:\n      type: string\n      enum:\n((?:        - [A-Z0-9_]+\n)+)/m);
  assert.ok(enumBlock, "expected input_schema intent enum");
  const inputSchema = [...enumBlock[1].matchAll(/^        - ([A-Z0-9_]+)$/gm)].map(match => match[1]);
  const supportedBlock = text.match(/^  supported_intents:\n((?:    - [A-Z0-9_]+\n)+)/m);
  assert.ok(supportedBlock, "expected semantics.supported_intents");
  const supported = [...supportedBlock[1].matchAll(/^    - ([A-Z0-9_]+)$/gm)].map(match => match[1]);
  return [endpoint, inputSchema, supported];
}

test("canonical evaluation intents are declared consistently while original manifest intents remain", async () => {
  const unadvertised = [
    "NEWS_SEARCH", "WEB_SEARCH", "TWITTER_SEARCH", "SENTIMENT_ANALYSIS", "ONCHAIN_METRIC_VERIFY", "SLA_COMPLIANCE",
    "THREAT_INTELLIGENCE", "THREAT_INTELLIGENCE_INDICATOR"
  ];
  const expected = VERITY_INTENTS.filter(intent => !unadvertised.includes(intent));
  assert.equal(expected.length, 31);

  for (const path of ["miner.yaml", "miner.yaml.template"]) {
    const text = await readFile(path, "utf8");
    for (const list of manifestIntentLists(text)) {
      assert.deepEqual(list, expected, `${path} intent list`);
      for (const intent of unadvertised) assert.equal(list.includes(intent), false);
      for (const intent of ["VULNERABILITY_TRIAGE_GENERAL", "CVE_LOOKUP_CVSS", "SENTIMENT_ANALYSIS_GENERAL"]) {
        assert.equal(list.includes(intent), true, `${path} must declare ${intent}`);
      }
    }
    assert.match(text, /name: indicator[\s\S]*?intents: \[MALWARE_DETECTION\]/);
    assert.doesNotMatch(text, /intents: \[THREAT_INTELLIGENCE_INDICATOR\]/);
    assert.match(text, /Reserved for the retained local THREAT_INTELLIGENCE_INDICATOR handler, which is intentionally not advertised/);
    assert.match(text, /name: cve_id[\s\S]*?intents: \[CVE_LOOKUP_CVSS, VULNERABILITY_TRIAGE_GENERAL\]/);
    assert.match(text, /name: text[\s\S]*?intents: \[SENTIMENT_ANALYSIS_GENERAL\]/);
    for (const field of ["malicious", "cvss_score", "cvss_base_score", "sentiment", "score", "reason"]) {
      assert.match(text, new RegExp(`^    ${field}:`, "m"), `${path} output schema must document ${field}`);
    }
  }

  const candidate = await readFile("miner-integrate-candidate.yaml", "utf8");
  const removedUntilSupported = new Set([
    "AI_TEXT_DETECTION_GENERAL", "MALWARE_DETECTION_HASH", "DEEPFAKE_DETECTION_GENERAL",
    "MEDIA_AUTHENTICITY_CHECK_GENERAL", "SLA_COMPLIANCE_GENERAL"
  ]);
  const candidateExpected = [...new Set(Object.values(TELEGRAPH_CANONICAL_NAME))]
    .filter(intent => !removedUntilSupported.has(intent))
    .sort();
  for (const list of manifestIntentLists(candidate)) assert.deepEqual([...list].sort(), candidateExpected);

  const mappingStart = candidate.indexOf("intent_mapping:\n");
  assert.notEqual(mappingStart, -1, "candidate should declare canonical intent mappings");
  const mappingTail = candidate.slice(mappingStart + "intent_mapping:\n".length);
  const mappingEnd = mappingTail.search(/\n(?=[a-zA-Z_][a-zA-Z0-9_-]*:)/);
  const mappingBlock = mappingTail.slice(0, mappingEnd < 0 ? undefined : mappingEnd);
  const mappedIntents = [...mappingBlock.matchAll(/^  ([A-Z0-9_]+):$/gm)].map(match => match[1]);
  const mappingFor = intent => {
    const start = mappingBlock.indexOf(`  ${intent}:\n`);
    assert.notEqual(start, -1, `candidate should define ${intent}`);
    const rest = mappingBlock.slice(start);
    const next = rest.slice(1).search(/\n  [A-Z0-9_]+:\n/);
    return rest.slice(0, next < 0 ? undefined : next + 1);
  };
  for (const intent of [
    "CODE_PATCH_VERIFY_GENERAL", "CVE_LOOKUP_CVSS", "CONTENT_VERIFICATION_GENERAL",
    "CODE_REVIEW_GENERAL", "EMAIL_SECURITY_GENERAL", "SECURITY_REVIEW_GENERAL",
    "RESEARCH_SYNTHESIS_GENERAL", "ONCHAIN_METRIC_VERIFY_GENERAL", "VULNERABILITY_TRIAGE_GENERAL",
    "URL_SCAN_VERDICT", "THREAT_IP_REPUTATION_GENERAL", "TWITTER_SEARCH_GENERAL"
  ]) {
    assert.ok(mappedIntents.includes(intent), `candidate should map failed intent ${intent}`);
  }
  for (const intent of ["DEEPFAKE_DETECTION_GENERAL", "MEDIA_AUTHENTICITY_CHECK_GENERAL", "SLA_COMPLIANCE_GENERAL"]) {
    assert.equal(mappedIntents.includes(intent), false, `candidate must omit unsupported intent ${intent}`);
  }
  const cveMapping = mappingFor("CVE_LOOKUP_CVSS");
  for (const field of ["cve_id", "cvss_score", "score_version", "source", "retrieved_at", "severity"]) {
    assert.match(cveMapping, new RegExp(`^      ${field}:\\n        path: answer\\.${field}$`, "m"));
  }

  const urlScanMapping = mappingFor("URL_SCAN_VERDICT");
  for (const field of ["safe", "assessment", "checked_url", "provider", "matches", "detections", "checked_at", "summary"]) {
    assert.match(urlScanMapping, new RegExp(`^      ${field}:\\n        path: answer\\.${field}$`, "m"));
  }
  const twitterMapping = mappingFor("TWITTER_SEARCH_GENERAL");
  assert.match(twitterMapping, /^      query:\n        from: query$/m);
  for (const field of ["answer", "posts", "authors", "urls", "brief", "verdict", "confidence", "evidence", "uncertainty", "retrieved_at"]) {
    assert.match(twitterMapping, new RegExp(`^      ${field}:\\n        path: ${field === "answer" ? "answer" : field}$`, "m"));
    assert.match(candidate, new RegExp(`^    ${field}:`, "m"), `candidate output schema must document ${field}`);
  }
  const ipReputationMapping = mappingFor("THREAT_IP_REPUTATION_GENERAL");
  for (const field of ["ip_address", "abuse_confidence_score", "total_reports", "provider", "evidence", "uncertainty", "retrieved_at"]) {
    assert.match(ipReputationMapping, new RegExp(`^      ${field}:\\n        path: (?:answer\\.)?${field}$`, "m"));
    assert.match(candidate, new RegExp(`^    ${field}:`, "m"), `candidate output schema must document ${field}`);
  }
  assert.match(candidate, /no_match means no listing was returned by queried feeds, not that the URL is guaranteed safe/);
});
