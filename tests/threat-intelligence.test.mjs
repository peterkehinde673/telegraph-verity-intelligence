import test from "node:test";
import assert from "node:assert/strict";
import { alienVaultOtxLookup, lookupThreatIntelligence } from "../dist/intents/threat-intelligence.js";

test("THREAT_INTELLIGENCE returns OTX pulse evidence for a valid indicator", async () => {
  const result = await lookupThreatIntelligence(
    { indicator: "203.0.113.8", indicator_type: "ip" },
    {
      now: () => "2026-10-12T00:00:00.000Z",
      lookupImpl: async () => ({ pulse_count: 1, pulses: [{ name: "Test pulse", tags: ["phishing"] }] })
    }
  );
  assert.equal(result.intent, "THREAT_INTELLIGENCE");
  assert.equal(result.verdict, "likely");
  assert.equal(result.answer.pulse_count, 1);
  assert.equal(result.answer.pulses[0]?.name, "Test pulse");
  assert.equal(result.evidence.length, 1);
});

test("THREAT_INTELLIGENCE validates indicator types and abstains without a provider", async () => {
  const invalid = await lookupThreatIntelligence({ indicator: "abc", indicator_type: "ip" });
  const unconfigured = await lookupThreatIntelligence({ indicator: "203.0.113.8", indicator_type: "ip" });
  assert.equal(invalid.verdict, "rejected");
  assert.equal(unconfigured.verdict, "insufficient_evidence");
  assert.equal(unconfigured.confidence, 0);
});

test("OTX maps canonical CVE, IPv6 and file-hash indicator types to documented path slugs", async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(String(url));
    return Response.json({ pulse_info: { count: 0, pulses: [] } });
  };
  await alienVaultOtxLookup("CVE-2024-12345", "cve", "test-token", fetchImpl);
  await alienVaultOtxLookup("2001:db8::1", "ip", "test-token", fetchImpl);
  await alienVaultOtxLookup("a".repeat(40), "sha1", "test-token", fetchImpl);
  assert.match(urls[0], /\/indicators\/cve\/CVE-2024-12345\/general$/);
  assert.match(urls[1], /\/indicators\/IPv6\/2001%3Adb8%3A%3A1\/general$/);
  assert.match(urls[2], /\/indicators\/file\/a{40}\/general$/);
});

test("OTX treats a malformed HTTP 200 envelope as an error instead of an empty result", async () => {
  await assert.rejects(
    alienVaultOtxLookup("example.com", "domain", "test-token", async () => Response.json({})),
    /returned an invalid response/
  );
});

test("OTX retries one transient response and accepts the successful retry", async () => {
  let calls = 0;
  const result = await alienVaultOtxLookup("example.com", "domain", "test-token", async () => {
    calls += 1;
    if (calls === 1) return new Response("busy", { status: 503 });
    return Response.json({ pulse_info: { count: 0, pulses: [] } });
  });
  assert.equal(calls, 2);
  assert.deepEqual(result, { pulse_count: 0, pulses: [] });
});

test("OTX does not retry a permanent authorization failure", async () => {
  let calls = 0;
  await assert.rejects(
    alienVaultOtxLookup("example.com", "domain", "test-token", async () => {
      calls += 1;
      return new Response("unauthorized", { status: 401 });
    }),
    /returned HTTP 401/
  );
  assert.equal(calls, 1);
});

test("OTX does not repeat a provider timeout", async () => {
  let calls = 0;
  await assert.rejects(
    alienVaultOtxLookup("example.com", "domain", "test-token", async () => {
      calls += 1;
      const error = new Error("provider timeout");
      error.name = "TimeoutError";
      throw error;
    }),
    /provider timeout/
  );
  assert.equal(calls, 1);
});


test("THREAT_INTELLIGENCE does not expose raw provider errors", async () => {
  const result = await lookupThreatIntelligence(
    { indicator: "203.0.113.8", indicator_type: "ip" },
    {
      now: () => "2026-10-17T00:00:00.000Z",
      lookupImpl: async () => {
        throw new Error("private OTX endpoint https://otx.invalid/?token=secret-threat-77");
      }
    }
  );

  assert.equal(result.intent, "THREAT_INTELLIGENCE");
  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
  assert.equal(result.uncertainty[0]?.code, "threat_feed_lookup_failed");
  assert.equal(
    result.uncertainty[0]?.message,
    "The configured threat-intelligence source could not be reached or returned an invalid response."
  );
  assert.equal(result.uncertainty[0]?.message.includes("secret-threat-77"), false);
  assert.deepEqual(result.evidence, []);
});


test("THREAT_INTELLIGENCE abstains when provider returns malformed pulse data", async () => {
  const result = await lookupThreatIntelligence(
    { indicator: "203.0.113.8", indicator_type: "ip" },
    {
      now: () => "2026-10-17T00:00:00.000Z",
      lookupImpl: async () => ({ pulse_count: "many", pulses: "not-an-array" })
    }
  );

  assert.equal(result.intent, "THREAT_INTELLIGENCE");
  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
  assert.equal(result.uncertainty[0]?.code, "invalid_threat_feed_response");
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(result.answer.pulses, []);
});


test("THREAT_INTELLIGENCE abstains when a pulse entry has an invalid runtime shape", async () => {
  const result = await lookupThreatIntelligence(
    { indicator: "203.0.113.8", indicator_type: "ip" },
    {
      now: () => "2026-10-17T00:00:00.000Z",
      lookupImpl: async () => ({
        pulse_count: 1,
        pulses: [{ name: "Malformed pulse", tags: ["phishing", 42] }]
      })
    }
  );

  assert.equal(result.intent, "THREAT_INTELLIGENCE");
  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
  assert.equal(result.uncertainty[0]?.code, "invalid_threat_feed_response");
  assert.deepEqual(result.evidence, []);
  assert.deepEqual(result.answer.pulses, []);
});
