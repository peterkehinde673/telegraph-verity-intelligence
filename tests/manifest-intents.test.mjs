import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

test("all miner manifests declare the same 35 canonical intents", async () => {
  const expected = [...new Set(Object.values(TELEGRAPH_CANONICAL_NAME))].sort();
  assert.equal(expected.length, 35);

  for (const path of ["miner.yaml", "miner.yaml.template", "miner-integrate-candidate.yaml"]) {
    const text = await readFile(path, "utf8");
    for (const list of manifestIntentLists(text)) {
      assert.deepEqual([...list].sort(), expected, `${path} intent list`);
    }
  }

  const candidate = await readFile("miner-integrate-candidate.yaml", "utf8");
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
    "URL_SCAN_VERDICT", "THREAT_IP_REPUTATION_GENERAL", "TWITTER_SEARCH_GENERAL",
    "AI_TEXT_DETECTION_GENERAL", "MALWARE_DETECTION_HASH", "DEEPFAKE_DETECTION_GENERAL",
    "MEDIA_AUTHENTICITY_CHECK_GENERAL", "SLA_COMPLIANCE_GENERAL"
  ]) {
    assert.ok(mappedIntents.includes(intent), `candidate should map failed intent ${intent}`);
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
  for (const [intent, fields] of [
    ["AI_TEXT_DETECTION_GENERAL", ["signal", "ai_probability", "indicators"]],
    ["MALWARE_DETECTION_HASH", ["indicator_type", "indicator", "known_malicious", "matches"]],
    ["DEEPFAKE_DETECTION_GENERAL", ["media_type", "signal", "manipulation_probability", "indicators"]],
    ["MEDIA_AUTHENTICITY_CHECK_GENERAL", ["media_type", "signal", "indicators"]],
    ["SLA_COMPLIANCE_GENERAL", ["metric", "period_start", "period_end", "observed_uptime_percent", "meets_target"]]
  ]) {
    const mapping = mappingFor(intent);
    for (const field of fields) {
      assert.match(mapping, new RegExp(`^      ${field}:\\n        path: answer\\.${field}$`, "m"));
      assert.match(candidate, new RegExp(`^    ${field}:`, "m"), `candidate output schema must document ${field}`);
    }
  }
  assert.match(candidate, /no_match means no listing was returned by queried feeds, not that the URL is guaranteed safe/);
});
