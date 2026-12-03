import test from "node:test";
import assert from "node:assert/strict";
import { createIntentRouter, requestToIntentRequest } from "../dist/api.js";
import { createIntentHandlers } from "../dist/intent-handlers.js";
import { VERITY_INTENTS } from "../dist/intents/catalogue.js";
import { TELEGRAPH_CANONICAL_NAME } from "../dist/intents/canonical-name.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";
import { reviewSecurity } from "../dist/intents/security-review.js";
import { verifyCodePatch } from "../dist/intents/code-patch-verify.js";

test("HTTP request contract accepts an intent plus opaque input payload", () => {
  const request = requestToIntentRequest({
    intent: "CVE_LOOKUP",
    input: { cve_id: "CVE-2026-0001" }
  });
  assert.deepEqual(request, {
    intent: "CVE_LOOKUP",
    input: { cve_id: "CVE-2026-0001" }
  });
});

test("HTTP request contract accepts Telegraph typed params payloads", () => {
  const request = requestToIntentRequest({
    intent: "RESEARCH_QUERY_GENERAL",
    params: { question: "What changed in the latest release?" }
  });
  assert.deepEqual(request, {
    intent: "RESEARCH_QUERY_GENERAL",
    input: { question: "What changed in the latest release?" }
  });
});

test("HTTP request contract collects named root-level typed parameters", () => {
  const request = requestToIntentRequest({
    intent: "DNS_RECORD_LOOKUP_GENERAL",
    name: "example.org",
    record_type: "MX"
  });
  assert.deepEqual(request, {
    intent: "DNS_RECORD_LOOKUP_GENERAL",
    input: { name: "example.org", record_type: "MX" }
  });
});

test("HTTP request contract keeps root parameters when shared callers also send nested wrappers", () => {
  const address = `0x${"1".repeat(40)}`;
  const cases = [
    [{ intent: "SECURITY_REVIEW_GENERAL", input: {}, target: "package: npm/lodash@4.17.20" }, { target: "package: npm/lodash@4.17.20" }],
    [{ intent: "ONCHAIN_METRIC_VERIFY_GENERAL", params: { block: 100 }, input: { metric: "balance" }, address }, { address, metric: "balance", block: 100 }],
    [{ intent: "CODE_PATCH_VERIFY_GENERAL", input: {}, patch: "owner/repo@abcdef0123456789" }, { patch: "owner/repo@abcdef0123456789" }],
    [{ intent: "CVE_LOOKUP_CVSS", input: {}, cve_id: "CVE-2024-12345" }, { cve_id: "CVE-2024-12345" }],
    [{ intent: "VULNERABILITY_TRIAGE_GENERAL", params: {}, cve_id: "CVE-2024-12345" }, { cve_id: "CVE-2024-12345" }],
    [{ intent: "CONTENT_VERIFICATION_GENERAL", input: {}, content: "A factual claim." }, { content: "A factual claim." }],
    [{ intent: "CODE_REVIEW_GENERAL", params: {}, code: "return input;" }, { code: "return input;" }],
    [{ intent: "EMAIL_SECURITY_GENERAL", input: {}, domain: "example.com", record_type: "MX" }, { domain: "example.com", record_type: "MX" }],
    [{ intent: "RESEARCH_SYNTHESIS_GENERAL", input: {}, question: "What happened?" }, { question: "What happened?" }]
  ];
  for (const [body, expectedInput] of cases) {
    assert.deepEqual(requestToIntentRequest(body), { intent: body.intent, input: expectedInput });
  }
});

test("canonical request routes to its local handler and adapts its request field", async () => {
  let received;
  const router = createIntentRouter({
    RESEARCH_QUERY: async input => {
      received = input;
      return {
        intent: "RESEARCH_QUERY",
        verdict: "confirmed",
        confidence: 1,
        answer: { query: input.query },
        evidence: [],
        uncertainty: [],
        retrieved_at: "2026-11-04T00:00:00.000Z"
      };
    }
  });
  const response = await router.dispatch({
    intent: "RESEARCH_QUERY_GENERAL",
    input: { question: "What changed?" }
  });

  assert.deepEqual(received, { question: "What changed?", query: "What changed?" });
  assert.equal(response.intent, "RESEARCH_QUERY_GENERAL");
  assert.equal(response.query, "What changed?");
});

test("every registered canonical name resolves to an explicit local handler", async () => {
  const invoked = new Set();
  const handlers = Object.fromEntries(VERITY_INTENTS.map(intent => [intent, async input => {
    invoked.add(TELEGRAPH_CANONICAL_NAME[intent]);
    return {
      intent,
      verdict: "confirmed",
      confidence: 1,
      answer: { echo: input },
      evidence: [],
      uncertainty: [],
      retrieved_at: "2026-11-04T00:00:00.000Z"
    };
  }]));
  const router = createIntentRouter(handlers);
  const canonicalNames = [...new Set(Object.values(TELEGRAPH_CANONICAL_NAME))];
  const inputs = {
    FACT_CHECK_GENERAL: { claim: "A verifiable claim" },
    RESEARCH_QUERY_GENERAL: { question: "A research question" },
    RESEARCH_SYNTHESIS_GENERAL: { question: "A research question" },
    NEWS_HEADLINES_GENERAL: { topic: "science" },
    NEWS_SEARCH_GENERAL: { query: "science" },
    WEB_SEARCH_GENERAL: { query: "science" },
    TWITTER_SEARCH_GENERAL: { query: "science" },
    SENTIMENT_ANALYSIS_GENERAL: { text: "A test sentence" },
    ONCHAIN_METRIC_VERIFY_GENERAL: { address: `0x${"1".repeat(40)}`, block: 1 },
    SLA_COMPLIANCE_GENERAL: { service: "example", period: "last 30 days" },
    ACADEMIC_SEARCH_GENERAL: { query: "science" },
    CONTENT_EXTRACTION_GENERAL: { content: "https://example.com", fields: "title" },
    CONTENT_VERIFICATION_GENERAL: { content: "A statement." },
    TEXT_AUTHENTICITY_CHECK_GENERAL: { text: "A text passage." },
    AI_TEXT_DETECTION_GENERAL: { text: "A text passage." },
    DEEPFAKE_DETECTION_GENERAL: { media_url: "https://example.com/image.png" },
    MEDIA_AUTHENTICITY_CHECK_GENERAL: { media_url: "https://example.com/image.png" },
    IMAGE_VERIFICATION_GENERAL: { image_url: "https://example.com/image.png" },
    VIDEO_VERIFICATION_GENERAL: { video_url: "https://example.com/video.mp4" },
    CONTENT_MODERATION_GENERAL: { text: "A harmless sentence." },
    URL_SCAN_VERDICT: { url: "https://example.com" },
    EMAIL_SECURITY_GENERAL: { domain: "example.com", record_type: "MX" },
    MALWARE_DETECTION_HASH: { indicator: "a".repeat(64) },
    CVE_LOOKUP_CVSS: { cve_id: "CVE-2024-12345" },
    SSL_VERIFICATION_CERT: { host: "example.com" },
    CODE_REVIEW_GENERAL: { code: "const value = 1;" },
    URL_SAFE_GENERAL: { url: "https://example.com" },
    THREAT_IP_REPUTATION_GENERAL: { ip_address: "203.0.113.1" },
    THREAT_INTELLIGENCE_INDICATOR: { indicator: "example.com" },
    PLAGIARISM_DETECTION_GENERAL: { text: "A supplied comparison corpus passage." },
    SECURITY_REVIEW_GENERAL: { target: "const value = 1;" },
    REGRESSION_VERIFY_GENERAL: { change: "https://github.com/owner/repo/commit/abcdef0" },
    CODE_PATCH_VERIFY_GENERAL: { patch: "owner/repo@abcdef0" },
    VULNERABILITY_TRIAGE_GENERAL: { cve_id: "CVE-2024-12345" }
  };

  assert.equal(canonicalNames.length, 35);
  for (const intent of canonicalNames) {
    // DNS has a dedicated adapter test below with resolver-shaped outputs.
    if (intent === "DNS_RECORD_LOOKUP_GENERAL") continue;
    let response = null;
    try { response = await router.dispatch({ intent, input: inputs[intent] ?? { probe: intent } }); }
    catch (error) {
      assert.ok(["IntentRequestRejectedError", "IntentProviderUnavailableError"].includes(error.name), `${intent} should fail only through an explicit request or provider guard`);
    }
    assert.ok(invoked.has(intent) || response, `${intent} should resolve to a handler`);
    if (response) assert.equal(response.intent, intent);
    if (intent === "RESEARCH_QUERY_GENERAL") {
      assert.deepEqual(response.details.echo, { ...inputs[intent], query: inputs[intent].question });
    }
  }
});

test("canonical SSL emits a boolean only for completed certificate validation", async () => {
  const makeRouter = response => createIntentRouter({ SSL_VERIFICATION: async () => response });
  const verified = {
    intent: "SSL_VERIFICATION",
    verdict: "confirmed",
    confidence: 1,
    answer: { hostname: "example.org", port: 443, authorized: true },
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-11-04T00:00:00.000Z"
  };
  const result = await makeRouter(verified).dispatch({
    intent: "SSL_VERIFICATION_CERT",
    input: { host: "example.org" }
  });
  assert.equal(result.answer.certificate_valid, true);
  assert.equal(result.certificate_valid, true);
  assert.deepEqual(validateVerityResponse(result, "SSL_VERIFICATION_CERT"), []);

  const invalidCertificate = {
    ...verified,
    verdict: "rejected",
    answer: { hostname: "example.org", port: 443, authorized: false },
    uncertainty: [{ code: "certificate_not_authorized", message: "Certificate is not trusted." }]
  };
  const invalidResult = await makeRouter(invalidCertificate).dispatch({
    intent: "SSL_VERIFICATION_CERT",
    input: { host: "example.org" }
  });
  assert.equal(invalidResult.answer.certificate_valid, false);
  assert.deepEqual(validateVerityResponse(invalidResult, "SSL_VERIFICATION_CERT"), []);

  const connectionFailure = {
    ...verified,
    verdict: "uncertain",
    uncertainty: [{ code: "tls_connection_failed", message: "Connection failed." }]
  };
  const unavailable = await makeRouter(connectionFailure).dispatch({ intent: "SSL_VERIFICATION_CERT", input: { host: "example.org" } });
  assert.equal(unavailable.verdict, "insufficient_evidence");
  assert.equal(unavailable.answer.assessment, "unavailable");
  assert.equal(Object.hasOwn(unavailable.answer, "certificate_valid"), false);
  assert.deepEqual(validateVerityResponse(unavailable, "SSL_VERIFICATION_CERT"), []);
});

test("canonical DNS maps confirmed and authoritative no-record outcomes to has_record", async () => {
  const found = createIntentRouter({ DNS_RECORD_LOOKUP: async () => ({
    intent: "DNS_RECORD_LOOKUP",
    verdict: "confirmed",
    confidence: 1,
    answer: { hostname: "example.org", record_type: "A", records: ["192.0.2.1"] },
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-11-04T00:00:00.000Z"
  }) });
  const foundResult = await found.dispatch({
    intent: "DNS_RECORD_LOOKUP_GENERAL",
    input: { name: "example.org", record_type: "A" }
  });
  assert.equal(foundResult.answer.name, "example.org");
  assert.equal(foundResult.answer.has_record, true);
  assert.deepEqual(validateVerityResponse(foundResult, "DNS_RECORD_LOOKUP_GENERAL"), []);

  const missing = createIntentRouter({ DNS_RECORD_LOOKUP: async () => ({
    intent: "DNS_RECORD_LOOKUP",
    verdict: "not_found",
    confidence: 1,
    answer: { hostname: "example.org", record_type: "A", records: [] },
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-11-04T00:00:00.000Z"
  }) });
  const missingResult = await missing.dispatch({
    intent: "DNS_RECORD_LOOKUP_GENERAL",
    input: { name: "example.org", record_type: "A" }
  });
  assert.equal(missingResult.answer.has_record, false);
  assert.equal(missingResult.has_record, false);

  const unavailable = createIntentRouter({ DNS_RECORD_LOOKUP: async () => ({
    intent: "DNS_RECORD_LOOKUP",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer: { hostname: "example.org", record_type: "A", records: [] },
    evidence: [],
    uncertainty: [{ code: "dns_lookup_failed", message: "Resolver unavailable." }],
    retrieved_at: "2026-11-04T00:00:00.000Z"
  }) });
  await assert.rejects(
    unavailable.dispatch({ intent: "DNS_RECORD_LOOKUP_GENERAL", input: { name: "example.org", record_type: "A" } }),
    /Resolver unavailable/
  );
});

test("research and search canonical adapters return deterministic source-backed fields", async () => {
  const now = () => "2026-11-05T12:00:00.000Z";
  const handlers = createIntentHandlers({
    RESEARCH_QUERY: {
      searchImpl: async query => [{
        title: "Research title", url: "https://research.example/item", excerpt: "Research excerpt.", source_id: "research:1"
      }],
      now
    },
    RESEARCH_SYNTHESIS: {
      synthesizeImpl: async question => ({ synthesis: `Evidence summary for ${question}.`, key_points: ["Grounded point"] }),
      now
    },
    NEWS_HEADLINES: {
      fetchImpl: async () => [{
        title: "Headline one", url: "https://news.example/1", source_id: "news:1", published_at: "2026-11-05T10:00:00.000Z"
      }],
      now
    },
    NEWS_SEARCH: {
      searchImpl: async () => [{
        title: "News result", url: "https://news.example/result", excerpt: "News excerpt.", source_id: "news:result"
      }],
      now
    },
    WEB_SEARCH: {
      searchImpl: async () => [{
        title: "Web result", url: "https://web.example/result", excerpt: "Web excerpt.", source_id: "web:result"
      }],
      now
    },
    TWITTER_SEARCH: {
      searchImpl: async () => [{
        id: "123456",
        text: "A public post with a verifiable permalink.",
        url: "https://x.com/example/status/123456",
        author_username: "example",
        published_at: "2026-11-05T11:00:00.000Z",
        source_id: "x-post:123456",
        source_type: "x-public-post"
      }],
      now
    }
  });
  const router = createIntentRouter(handlers);
  const cases = [
    ["RESEARCH_QUERY_GENERAL", { question: "Research query" }, ["answer", "source_count", "sources", "brief"]],
    ["RESEARCH_SYNTHESIS_GENERAL", { question: "Synthesis question", evidence: [{ source_id: "s1", title: "Source", excerpt: "Evidence excerpt." }] }, ["answer", "source_count", "sources", "brief"]],
    ["NEWS_HEADLINES_GENERAL", { topic: "Example topic" }, ["topic", "headlines", "urls", "window", "top_headline"]],
    ["NEWS_SEARCH_GENERAL", { query: "Example news" }, ["answer", "result_count", "sources", "brief"]],
    ["WEB_SEARCH_GENERAL", { query: "Example web" }, ["answer", "sources", "brief"]],
    ["TWITTER_SEARCH_GENERAL", { query: "Example post" }, ["answer", "posts", "authors", "urls", "brief"]]
  ];

  for (const [intent, input, requiredFields] of cases) {
    const first = await router.dispatch({ intent, input });
    const second = await router.dispatch({ intent, input });
    assert.ok(first, `${intent} should route`);
    assert.deepEqual(validateVerityResponse(first, intent), []);
    for (const field of requiredFields) assert.ok(Object.hasOwn(first, field), `${intent} should include ${field}`);
    assert.deepEqual(
      Object.fromEntries(requiredFields.map(field => [field, first[field]])),
      Object.fromEntries(requiredFields.map(field => [field, second[field]])),
      `${intent} canonical fields should be deterministic for stable provider output`
    );
  }

  const headline = await router.dispatch({ intent: "NEWS_HEADLINES_GENERAL", input: { topic: "Example topic" } });
  assert.equal(headline.window, "Returned headline publication dates: 2026-11-05T10:00:00.000Z through 2026-11-05T10:00:00.000Z.");
  const post = await router.dispatch({ intent: "TWITTER_SEARCH_GENERAL", input: { query: "Example post" } });
  assert.deepEqual(post.authors, ["example"]);
  assert.deepEqual(post.urls, ["https://x.com/example/status/123456"]);
});

test("canonical research synthesis retrieves evidence and labels its extractive fallback", async () => {
  const handlers = createIntentHandlers({
    RESEARCH_SYNTHESIS: {
      searchImpl: async question => [{
        source_id: "wikipedia:1",
        source_type: "wikipedia",
        title: `Reference for ${question}`,
        excerpt: "A source-backed reference description.",
        url: "https://en.wikipedia.org/wiki/Reference"
      }],
      now: () => "2026-11-05T12:00:00.000Z"
    }
  });
  const router = createIntentRouter(handlers);
  const result = await router.dispatch({
    intent: "RESEARCH_SYNTHESIS_GENERAL",
    input: { question: "A synthesis question" }
  });

  assert.equal(result.verdict, "likely");
  assert.match(result.answer, /A source-backed reference description/);
  assert.equal(result.source_count, 1);
  assert.ok(result.brief.length <= 80);
  assert.deepEqual(result.sources, ["https://en.wikipedia.org/wiki/Reference"]);
  assert.equal(result.uncertainty[0]?.code, "extractive_synthesis_only");
  assert.deepEqual(validateVerityResponse(result, "RESEARCH_SYNTHESIS_GENERAL"), []);

  const unavailable = createIntentRouter(createIntentHandlers({
    RESEARCH_SYNTHESIS: { searchImpl: async () => { throw new Error("private provider detail"); } }
  }));
  const noEvidence = await unavailable.dispatch({
    intent: "RESEARCH_SYNTHESIS_GENERAL",
    input: { question: "A synthesis question" }
  });
  assert.equal(noEvidence.verdict, "insufficient_evidence");
  assert.equal(noEvidence.answer, "");
  assert.equal(noEvidence.source_count, 0);
  assert.equal(noEvidence.uncertainty[0]?.code, "research_source_unavailable");
  assert.doesNotMatch(JSON.stringify(noEvidence), /private provider detail/);
});

test("canonical adapters validate typed request fields before provider access", async () => {
  let calls = 0;
  const router = createIntentRouter({ SENTIMENT_ANALYSIS_GENERAL: async () => {
    calls += 1;
    return { intent: "SENTIMENT_ANALYSIS_GENERAL", verdict: "confirmed", confidence: 1, answer: {}, evidence: [], uncertainty: [], retrieved_at: "2026-11-05T00:00:00.000Z" };
  } });
  await assert.rejects(router.dispatch({ intent: "SENTIMENT_ANALYSIS_GENERAL", input: { text: "   " } }), /non-empty string parameter: text/);
  assert.equal(calls, 0);

  const dnsRouter = createIntentRouter({ DNS_RECORD_LOOKUP: async () => {
    calls += 1;
    return { intent: "DNS_RECORD_LOOKUP", verdict: "confirmed", confidence: 1, answer: { hostname: "example.com", records: [] }, evidence: [], uncertainty: [], retrieved_at: "2026-11-05T00:00:00.000Z" };
  } });
  await assert.rejects(dnsRouter.dispatch({ intent: "DNS_RECORD_LOOKUP_GENERAL", input: { name: "example.com", record_type: "WAT" } }), /one of: A, AAAA/);
  assert.equal(calls, 0);
});

test("canonical content extraction returns only explicitly labeled requested fields", async () => {
  const router = createIntentRouter(createIntentHandlers());
  const result = await router.dispatch({
    intent: "CONTENT_EXTRACTION_GENERAL",
    input: { content: "Merchant: Acme\nDate: 2026-01-02\nTotal: $4.50", fields: "merchant,date,total" }
  });
  assert.equal(result.answer.content, "Merchant: Acme\nDate: 2026-01-02\nTotal: $4.50");
  assert.deepEqual(result.answer.entities, [
    { name: "merchant", value: "Acme" },
    { name: "date", value: "2026-01-02" },
    { name: "total", value: "$4.50" }
  ]);
  assert.match(result.answer.brief, /merchant: Acme/);
  assert.ok(result.answer.brief.length <= 80);
  assert.deepEqual(validateVerityResponse(result, "CONTENT_EXTRACTION_GENERAL"), []);
});

test("canonical wallet balance uses a block-pinned Ethereum RPC result in Gwei", async () => {
  const router = createIntentRouter(createIntentHandlers({
    ONCHAIN_METRIC_VERIFY: {
      lookupBalanceImpl: async (address, block) => ({
        address,
        block_number: block.toString(),
        balance_wei: "1234567890",
        rpc_host: "rpc.example.test"
      })
    }
  }));
  const result = await router.dispatch({ intent: "ONCHAIN_METRIC_VERIFY_GENERAL", input: { address: `0x${"a".repeat(40)}`, block: 123 } });
  assert.equal(result.answer.balance_gwei, 1.234567);
  assert.equal(result.answer.balance_wei, "1234567890");
  assert.equal(result.answer.rpc_host, "rpc.example.test");
  assert.equal(result.answer.block, "123");
  assert.equal(result.answer.chain, "ethereum");
  assert.deepEqual(validateVerityResponse(result, "ONCHAIN_METRIC_VERIFY_GENERAL"), []);
});

test("canonical on-chain provider failure stays a valid explicit unavailable response", async () => {
  const router = createIntentRouter(createIntentHandlers({
    ONCHAIN_METRIC_VERIFY: {
      lookupBalanceImpl: async () => { throw new Error("RPC unavailable"); }
    }
  }));
  const result = await router.dispatch({
    intent: "ONCHAIN_METRIC_VERIFY_GENERAL",
    input: { address: `0x${"a".repeat(40)}`, block: 123, chain: "polygon", metric: "balance" }
  });
  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.answer.balance_gwei, null);
  assert.equal(result.answer.chain, "polygon");
  assert.equal(result.answer.metric, "balance");
  assert.deepEqual(validateVerityResponse(result, "ONCHAIN_METRIC_VERIFY_GENERAL"), []);
});

test("canonical email DNS lookup maps NOERROR and NXDOMAIN without hiding resolver failure", async () => {
  const success = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: { resolveImpl: async () => [{ exchange: "mail.example.com", priority: 10 }] }
  }));
  const found = await success.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input: { domain: "example.com", record_type: "MX" } });
  assert.equal(found.answer.lookup_ok, true);
  assert.equal(found.answer.record_exists, true);
  assert.equal(found.answer.dns_status, "answer");
  assert.deepEqual(found.answer.records, [{ exchange: "mail.example.com", priority: 10 }]);
  assert.deepEqual(validateVerityResponse(found, "EMAIL_SECURITY_GENERAL"), []);

  const absent = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: { resolveImpl: async () => { throw Object.assign(new Error("not found"), { code: "ENOTFOUND" }); } }
  }));
  const missing = await absent.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input: { domain: "missing.example", record_type: "MX" } });
  assert.equal(missing.answer.lookup_ok, true);
  assert.equal(missing.answer.record_exists, false);
  assert.equal(missing.answer.dns_status, "nxdomain");
  assert.deepEqual(missing.answer.records, []);
  assert.equal(missing.verdict, "not_found");
  assert.deepEqual(validateVerityResponse(missing, "EMAIL_SECURITY_GENERAL"), []);

  const noData = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: { resolveImpl: async () => { throw Object.assign(new Error("no data"), { code: "ENODATA" }); } }
  }));
  const noRecord = await noData.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input: { domain: "example.com", record_type: "MX" } });
  assert.equal(noRecord.answer.lookup_ok, true);
  assert.equal(noRecord.answer.record_exists, false);
  assert.equal(noRecord.answer.dns_status, "no_data");
  assert.deepEqual(noRecord.answer.records, []);
  assert.equal(noRecord.verdict, "not_found");
  assert.deepEqual(validateVerityResponse(noRecord, "EMAIL_SECURITY_GENERAL"), []);

  const outage = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: { resolveImpl: async () => { throw Object.assign(new Error("temporary"), { code: "EAI_AGAIN" }); } }
  }));
  const failedLookup = await outage.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input: { domain: "example.com", record_type: "MX" } });
  assert.equal(failedLookup.verdict, "insufficient_evidence");
  assert.equal(failedLookup.answer.lookup_ok, false);
  assert.equal(failedLookup.answer.dns_status, "unavailable");
  assert.equal(failedLookup.lookup_ok, false);
  assert.deepEqual(validateVerityResponse(failedLookup, "EMAIL_SECURITY_GENERAL"), []);

  const timeout = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: {
      timeoutMs: 5,
      resolveImpl: async () => new Promise(() => {})
    }
  }));
  const timedOut = await timeout.dispatch({
    intent: "EMAIL_SECURITY_GENERAL",
    input: { domain: "example.com", record_type: "MX" }
  });
  assert.equal(timedOut.verdict, "insufficient_evidence");
  assert.equal(timedOut.answer.lookup_ok, false);
  assert.equal(timedOut.answer.dns_status, "unavailable");
  assert.deepEqual(validateVerityResponse(timedOut, "EMAIL_SECURITY_GENERAL"), []);
});

test("EMAIL_SECURITY_GENERAL returns a schema-valid false result for invalid DNS lookups", async () => {
  const router = createIntentRouter(createIntentHandlers());
  for (const input of [
    { domain: "example..com", record_type: "MX" },
    { domain: "example.com", record_type: "ANY" },
    { domain: "example.com" },
    { domain: "", record_type: "MX" }
  ]) {
    const result = await router.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input });
    assert.equal(result.verdict, "insufficient_evidence");
    assert.equal(result.answer.lookup_ok, false);
    assert.equal(result.lookup_ok, false);
    assert.equal(result.uncertainty[0]?.code, "invalid_dns_request");
    assert.deepEqual(validateVerityResponse(result, "EMAIL_SECURITY_GENERAL"), []);
  }
});

test("EMAIL_SECURITY_GENERAL resolves mail-auth record aliases and underscore DNS owner names", async () => {
  const calls = [];
  const router = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: {
      resolveImpl: async (name, type) => {
        calls.push([name, type]);
        return [];
      }
    }
  }));

  for (const input of [
    { domain: "example.com", record_type: "SPF" },
    { domain: "example.com", record_type: "DMARC" },
    { domain: "selector._domainkey.example.com", record_type: "DKIM" },
    { domain: "_dmarc.example.com", record_type: "TXT" },
    { domain: "example.com", record_type: "NAPTR" }
  ]) {
    const result = await router.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input });
    assert.equal(result.answer.lookup_ok, true, `${input.record_type} should report that the DNS query completed`);
    assert.deepEqual(validateVerityResponse(result, "EMAIL_SECURITY_GENERAL"), []);
  }

  assert.deepEqual(calls, [
    ["example.com", "TXT"],
    ["_dmarc.example.com", "TXT"],
    ["selector._domainkey.example.com", "TXT"],
    ["_dmarc.example.com", "TXT"],
    ["example.com", "NAPTR"]
  ]);

  const policyRouter = createIntentRouter(createIntentHandlers({
    EMAIL_SECURITY: {
      resolveImpl: async (name, type) => {
        if (type !== "TXT") return [];
        if (name === "example.com") return [["google-site-verification=abc"], ["v=spf1 -all"]];
        if (name === "_dmarc.example.com") return [["v=DMARC1; p=reject"], ["unrelated=value"]];
        return [["v=DKIM1; k=rsa; p=public-key"], ["unrelated=value"]];
      }
    }
  }));
  for (const [input, expected] of [
    [{ domain: "example.com", record_type: "SPF" }, [["v=spf1 -all"]]],
    [{ domain: "example.com", record_type: "DMARC" }, [["v=DMARC1; p=reject"]]],
    [{ domain: "selector._domainkey.example.com", record_type: "DKIM" }, [["v=DKIM1; k=rsa; p=public-key"]]]
  ]) {
    const result = await policyRouter.dispatch({ intent: "EMAIL_SECURITY_GENERAL", input });
    assert.equal(result.answer.record_exists, true);
    assert.deepEqual(result.answer.records, expected);
  }

  const noSelector = await router.dispatch({
    intent: "EMAIL_SECURITY_GENERAL",
    input: { domain: "example.com", record_type: "DKIM" }
  });
  assert.equal(noSelector.answer.lookup_ok, false);
  assert.equal(noSelector.uncertainty[0]?.code, "dkim_selector_required");
  assert.deepEqual(validateVerityResponse(noSelector, "EMAIL_SECURITY_GENERAL"), []);
});

test("SLA abstains without uptime evidence and regression compares injected GitHub checks with a baseline", async () => {
  const headSha = "abcdef0123456789";
  const baselineSha = "1111111111111111";
  const router = createIntentRouter(createIntentHandlers({
    REGRESSION_VERIFY: {
      fetchImpl: async input => {
        const url = new URL(String(input));
        if (url.pathname.endsWith(`/commits/${headSha}`)) return Response.json({ parents: [{ sha: baselineSha }] });
        if (url.pathname.endsWith(`/commits/${headSha}/check-runs`)) return Response.json({
          total_count: 1,
          check_runs: [{ name: "tests", app: { name: "CI" }, status: "completed", conclusion: "failure", completed_at: "2026-11-05T12:00:00Z", html_url: "https://github.com/owner/repo/actions/runs/2" }]
        });
        if (url.pathname.endsWith(`/commits/${baselineSha}/check-runs`)) return Response.json({
          total_count: 1,
          check_runs: [{ name: "tests", app: { name: "CI" }, status: "completed", conclusion: "success", completed_at: "2026-11-04T12:00:00Z", html_url: "https://github.com/owner/repo/actions/runs/1" }]
        });
        throw new Error(`Unexpected GitHub API path: ${url.pathname}`);
      },
      now: () => "2026-11-05T13:00:00Z"
    }
  }));
  const sla = await router.dispatch({
    intent: "SLA_COMPLIANCE_GENERAL",
    input: { service: "example-api", period: "2026-10" }
  });
  assert.equal(sla.verdict, "insufficient_evidence");
  assert.equal(sla.answer.service, "example-api");
  assert.equal(sla.answer.period, "2026-10");
  assert.equal(Object.hasOwn(sla.answer, "uptime_pct"), false);
  assert.equal(Object.hasOwn(sla.answer, "compliant"), false);
  assert.deepEqual(validateVerityResponse(sla, "SLA_COMPLIANCE_GENERAL"), []);

  const regression = await router.dispatch({
    intent: "REGRESSION_VERIFY_GENERAL",
    input: { change: `owner/repo@${headSha}` }
  });
  assert.equal(regression.verdict, "confirmed");
  assert.equal(regression.answer.regression_found, true);
  assert.equal(regression.answer.verdict, "fail");
  assert.deepEqual(regression.answer.failing_tests, ["CI: tests"]);
  assert.deepEqual(validateVerityResponse(regression, "REGRESSION_VERIFY_GENERAL"), []);

  const unsupportedReference = await router.dispatch({
    intent: "REGRESSION_VERIFY_GENERAL",
    input: { change: "The latest update made login slower. Did it introduce a regression?" }
  });
  assert.equal(unsupportedReference.answer.verdict, "inconclusive");
  assert.equal(unsupportedReference.answer.regression_found, false);
  assert.equal(unsupportedReference.uncertainty[0]?.code, "regression_reference_unsupported");
  assert.deepEqual(validateVerityResponse(unsupportedReference, "REGRESSION_VERIFY_GENERAL"), []);
});

test("canonical URL reputation reports Unknown for non-matches and counts one queried provider", async () => {
  const router = createIntentRouter({ URL_SAFE: async () => ({
    intent: "URL_SAFE", verdict: "not_found", confidence: 0.85,
    answer: { input_url: "https://example.com/", normalized_url: "https://example.com/", matches: [], safe_on_checked_feeds: true },
    evidence: [], uncertainty: [], retrieved_at: "2026-11-05T00:00:00.000Z"
  }) });
  const result = await router.dispatch({ intent: "URL_SAFE_GENERAL", input: { url: "https://example.com" } });
  assert.equal(result.answer.verdict, "Unknown");
  assert.equal(result.answer.detections, 0);
  assert.deepEqual(validateVerityResponse(result, "URL_SAFE_GENERAL"), []);
});

test("canonical code patch preserves valid neutral and skipped CI conclusions", async () => {
  for (const conclusion of ["neutral", "skipped"]) {
    const router = createIntentRouter({ CODE_PATCH_VERIFY: async input => ({
      intent: "CODE_PATCH_VERIFY",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: {
        repository: input.repository,
        commit_sha: input.commit_sha,
        conclusion: "inconclusive",
        checks: [{ name: "tests", status: "completed", conclusion, url: "https://github.com/owner/project/actions/runs/1" }]
      },
      evidence: [{
        source_id: "github-check:owner/project:abcdef0:tests",
        source_type: "github-check-run",
        title: `tests: ${conclusion}`,
        url: "https://github.com/owner/project/actions/runs/1",
        excerpt: `conclusion=${conclusion}`,
        retrieved_at: "2026-11-07T00:00:00.000Z"
      }],
      uncertainty: [{ code: "checks_did_not_all_succeed", message: "Not all checks succeeded." }],
      retrieved_at: "2026-11-07T00:00:00.000Z"
    }) });

    const result = await router.dispatch({
      intent: "CODE_PATCH_VERIFY_GENERAL",
      input: { patch: "owner/project@abcdef0" }
    });
    assert.equal(result.answer.conclusion, conclusion);
    assert.equal(result.answer.passed, false);
    assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
  }
});

test("URL_SCAN_VERDICT scopes an empty successful lookup without claiming general safety", async () => {
  const safeRouter = createIntentRouter(createIntentHandlers({
    URL_SAFE: {
      lookupImpl: async () => [],
      now: () => "2026-11-05T00:00:00.000Z"
    }
  }));
  const safe = await safeRouter.dispatch({ intent: "URL_SCAN_VERDICT", input: { url: "https://example.com" } });
  assert.equal(safe.verdict, "uncertain");
  assert.equal(safe.safe, true);
  assert.equal(safe.answer.safe, true);
  assert.equal(safe.answer.assessment, "no_match");
  assert.equal(safe.answer.detections, 0);
  assert.equal(safe.answer.provider, "google-safe-browsing");
  assert.equal(safe.answer.checked_at, "2026-11-05T00:00:00.000Z");
  assert.match(safe.answer.summary, /no-match result, not a guarantee/i);
  assert.match(safe.uncertainty[0].message, /no match in the queried lists at retrieval time/i);
  assert.match(safe.uncertainty[0].message, /not proof|not a guarantee/i);
  assert.deepEqual(validateVerityResponse(safe, "URL_SCAN_VERDICT"), []);

  const partialRouter = createIntentRouter(createIntentHandlers({
    URL_SAFE: {
      lookupImpl: async () => [],
      certLookupImpl: async () => { throw new Error("test feed unavailable"); }
    }
  }));
  const partial = await partialRouter.dispatch({ intent: "URL_SCAN_VERDICT", input: { url: "https://example.com" } });
  assert.equal(partial.verdict, "insufficient_evidence");
  assert.equal(partial.safe, false);
  assert.equal(partial.answer.safe, false);
  assert.equal(partial.answer.assessment, "unavailable");
  assert.match(partial.answer.summary, /at least one URL reputation feed was unavailable/i);
  assert.deepEqual(validateVerityResponse(partial, "URL_SCAN_VERDICT"), []);

  const flaggedRouter = createIntentRouter(createIntentHandlers({
    URL_SAFE: { lookupImpl: async () => [{ threat_type: "MALWARE" }] }
  }));
  const flagged = await flaggedRouter.dispatch({ intent: "URL_SCAN_VERDICT", input: { url: "https://example.com" } });
  assert.equal(flagged.safe, false);
  assert.equal(flagged.answer.assessment, "flagged");
  assert.equal(flagged.answer.detections, 1);
  assert.deepEqual(flagged.answer.matches, [{ threat_type: "MALWARE", source: "google-safe-browsing" }]);
  assert.deepEqual(validateVerityResponse(flagged, "URL_SCAN_VERDICT"), []);

  const unavailableRouter = createIntentRouter({ URL_SCAN: async () => ({
    intent: "URL_SAFE", verdict: "insufficient_evidence", confidence: 0,
    answer: { normalized_url: "https://example.com/", matches: [] }, evidence: [],
    uncertainty: [{ code: "provider_unavailable", message: "No result." }],
    retrieved_at: "2026-11-05T00:00:00.000Z"
  }) });
  const unavailable = await unavailableRouter.dispatch({ intent: "URL_SCAN_VERDICT", input: { url: "https://example.com" } });
  assert.equal(unavailable.verdict, "insufficient_evidence");
  assert.equal(unavailable.safe, false);
  assert.equal(unavailable.answer.safe, false);
  assert.equal(unavailable.answer.assessment, "unavailable");
  assert.deepEqual(validateVerityResponse(unavailable, "URL_SCAN_VERDICT"), []);

  const invalidRouter = createIntentRouter({ URL_SCAN: async () => ({
    intent: "URL_SAFE", verdict: "rejected", confidence: 1,
    answer: { normalized_url: "", matches: [], provider: "google-safe-browsing" }, evidence: [],
    uncertainty: [{ code: "invalid_url", message: "Only HTTP(S) URLs can be checked." }],
    retrieved_at: "2026-11-05T00:00:00.000Z"
  }) });
  const invalid = await invalidRouter.dispatch({ intent: "URL_SCAN_VERDICT", input: { url: "ftp://example.com" } });
  assert.equal(invalid.verdict, "insufficient_evidence");
  assert.equal(invalid.safe, false);
  assert.equal(invalid.answer.assessment, "invalid_or_unsupported");
  assert.deepEqual(validateVerityResponse(invalid, "URL_SCAN_VERDICT"), []);
});

test("MALWARE_DETECTION_HASH does not turn a feed no-match into malicious=false", async () => {
  const hash = "a".repeat(64);
  const positiveRouter = createIntentRouter(createIntentHandlers({
    MALWARE_DETECTION: { lookupImpl: async () => [{ source_id: `test:${hash}`, label: "Known malware sample" }] }
  }));
  const positive = await positiveRouter.dispatch({ intent: "MALWARE_DETECTION_HASH", input: { indicator: hash } });
  assert.equal(positive.malicious, true);
  assert.deepEqual(validateVerityResponse(positive, "MALWARE_DETECTION_HASH"), []);

  const noMatchRouter = createIntentRouter(createIntentHandlers({
    MALWARE_DETECTION: { lookupImpl: async () => [] }
  }));
  const noMatch = await noMatchRouter.dispatch({ intent: "MALWARE_DETECTION_HASH", input: { indicator: hash } });
  assert.equal(noMatch.verdict, "insufficient_evidence");
  assert.equal(Object.hasOwn(noMatch, "malicious"), false);
  assert.match(noMatch.answer.summary, /does not establish that the file is benign/i);
  assert.deepEqual(validateVerityResponse(noMatch, "MALWARE_DETECTION_HASH"), []);
});

test("judgment adapters keep canonical enums and fields in the answer object", async () => {
  const now = "2026-11-05T00:00:00.000Z";
  const media = createIntentRouter({ DEEPFAKE_DETECTION: async () => ({
    intent: "DEEPFAKE_DETECTION", verdict: "likely", confidence: 0.82,
    answer: { signal: "manipulated_likely", indicators: ["Frame inconsistency"] },
    evidence: [], uncertainty: [], retrieved_at: now
  }) });
  const mediaResult = await media.dispatch({ intent: "DEEPFAKE_DETECTION_GENERAL", input: { media_url: "https://example.com/clip.mp4" } });
  assert.equal(mediaResult.answer.verdict, "Likely manipulated");
  assert.equal(mediaResult.answer.confidence, 0.82);
  assert.deepEqual(validateVerityResponse(mediaResult, "DEEPFAKE_DETECTION_GENERAL"), []);

  const moderation = createIntentRouter({ CONTENT_MODERATION: async () => ({
    intent: "CONTENT_MODERATION", verdict: "confirmed", confidence: 0.91,
    answer: { flagged: true, findings: [{ category: "hate", score: 0.91, rationale: "A policy-relevant phrase." }] },
    evidence: [], uncertainty: [], retrieved_at: now
  }) });
  const moderationResult = await moderation.dispatch({ intent: "CONTENT_MODERATION_GENERAL", input: { text: "Example text." } });
  assert.deepEqual(moderationResult.answer, { verdict: "Flagged", flagged: true, categories: ["hate"], reason: "Flagged categories: hate." });
  assert.deepEqual(validateVerityResponse(moderationResult, "CONTENT_MODERATION_GENERAL"), []);
});

test("CODE_PATCH_VERIFY_GENERAL parses a repository commit reference and maps CI evidence", async () => {
  const now = "2026-11-05T00:00:00.000Z";
  let observed;
  const router = createIntentRouter({ CODE_PATCH_VERIFY: async input => {
    observed = input;
    return {
      intent: "CODE_PATCH_VERIFY", verdict: "confirmed", confidence: 0.9,
      answer: { repository: "owner/repo", commit_sha: "abcdef0123456789", total_checks: 1, successful: 1, failed: 0, pending: 0, conclusion: "success", checks: [{ name: "CI", app: "GitHub Actions", status: "completed", conclusion: "success", url: "https://github.com/owner/repo/actions/runs/1" }] },
      evidence: [{ source_id: "check:1", source_type: "github-check-run", title: "CI passed", url: "https://github.com/owner/repo/actions/runs/1", retrieved_at: now }],
      uncertainty: [], retrieved_at: now
    };
  } });
  const result = await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "owner/repo@abcdef0123456789" } });
  assert.deepEqual(observed, { repository: "owner/repo", commit_sha: "abcdef0123456789" });
  assert.deepEqual(result.answer, { conclusion: "success", passed: true, commit: "abcdef0123456789", pipeline: "https://github.com/owner/repo/actions/runs/1" });
});

test("CODE_PATCH_VERIFY_GENERAL maps legacy status evidence into the canonical scored fields", async () => {
  const router = createIntentRouter({ CODE_PATCH_VERIFY: input => verifyCodePatch(input, {
    fetchImpl: async url => String(url).endsWith("/status")
      ? Response.json({ state: "success", statuses: [
          { context: "ci/build", state: "success", target_url: "https://ci.example/build/7" }
        ] })
      : Response.json({ total_count: 0, check_runs: [] })
  }) });

  const result = await router.dispatch({
    intent: "CODE_PATCH_VERIFY_GENERAL",
    input: { patch: "owner/repo@abcdef0123456789" }
  });

  assert.deepEqual(result.answer, {
    conclusion: "success",
    passed: true,
    commit: "abcdef0123456789",
    pipeline: "https://ci.example/build/7"
  });
  assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
});

test("CODE_PATCH_VERIFY_GENERAL preserves a completed neutral check without marking it passed", async () => {
  const router = createIntentRouter({ CODE_PATCH_VERIFY: async () => ({
    intent: "CODE_PATCH_VERIFY", verdict: "insufficient_evidence", confidence: 0,
    answer: { repository: "owner/repo", commit_sha: "abcdef0123456789", total_checks: 1, successful: 0, failed: 0, pending: 0, conclusion: "inconclusive", checks: [{ name: "CI", app: "GitHub Actions", status: "completed", conclusion: "neutral" }] },
    evidence: [], uncertainty: [{ code: "checks_did_not_all_succeed", message: "At least one completed GitHub check was neutral or skipped." }],
    retrieved_at: "2026-11-05T00:00:00.000Z"
  }) });
  const result = await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "owner/repo@abcdef0123456789" } });
  assert.equal(result.answer.conclusion, "neutral");
  assert.equal(result.answer.passed, false);
  assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
});

test("CODE_PATCH_VERIFY_GENERAL maps missing CI evidence to an allowed neutral conclusion", async () => {
  const router = createIntentRouter({ CODE_PATCH_VERIFY: async input => ({
    intent: "CODE_PATCH_VERIFY",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer: {
      repository: input.repository,
      commit_sha: input.commit_sha,
      total_checks: 0,
      successful: 0,
      failed: 0,
      pending: 0,
      conclusion: "no_checks",
      checks: []
    },
    evidence: [],
    uncertainty: [{ code: "no_check_runs", message: "No GitHub check runs were found for this commit." }],
    retrieved_at: "2026-11-08T00:00:00.000Z"
  }) });

  const result = await router.dispatch({
    intent: "CODE_PATCH_VERIFY_GENERAL",
    input: { patch: "owner/project@abcdef0123456789" }
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.deepEqual(result.answer, {
    conclusion: "neutral",
    passed: false,
    commit: "abcdef0123456789",
    pipeline: "https://github.com/owner/project/actions"
  });
  assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
});

test("CODE_PATCH_VERIFY_GENERAL accepts pull request and GitHub Actions run references", async () => {
  const observed = [];
  const router = createIntentRouter({ CODE_PATCH_VERIFY: async input => {
    observed.push(input);
    return {
      intent: "CODE_PATCH_VERIFY", verdict: "insufficient_evidence", confidence: 0,
      answer: { repository: input.repository, commit_sha: "", conclusion: "no_checks", checks: [] },
      evidence: [], uncertainty: [{ code: "no_check_runs", message: "No final CI evidence was available." }],
      retrieved_at: "2026-11-22T00:00:00.000Z"
    };
  } });

  await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "https://github.com/owner/project/pull/17" } });
  await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "Review run https://github.com/owner/project/actions/runs/123/attempts/2" } });
  await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "https://github.com/owner/project/actions/runs/456?attempt=3" } });
  await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "owner/project/actions/runs/789?attempt=4" } });

  assert.deepEqual(observed[0], { repository: "owner/project", pull_number: "17", patch_reference: "https://github.com/owner/project/pull/17" });
  assert.deepEqual(observed[1], { repository: "owner/project", run_id: "123", attempt_number: "2", patch_reference: "Review run https://github.com/owner/project/actions/runs/123/attempts/2" });
  assert.deepEqual(observed[2], { repository: "owner/project", run_id: "456", attempt_number: "3", patch_reference: "https://github.com/owner/project/actions/runs/456?attempt=3" });
  assert.deepEqual(observed[3], { repository: "owner/project", run_id: "789", attempt_number: "4", patch_reference: "owner/project/actions/runs/789?attempt=4" });
});

test("CODE_PATCH_VERIFY_GENERAL returns a schema-valid neutral result for unsupported patch text", async () => {
  const router = createIntentRouter({ CODE_PATCH_VERIFY: input => verifyCodePatch(input, {
    fetchImpl: async () => { throw new Error("GitHub should not be called for an unsupported reference"); }
  }) });
  const result = await router.dispatch({ intent: "CODE_PATCH_VERIFY_GENERAL", input: { patch: "A source diff with no repository, pull request, or CI run reference." } });

  assert.equal(result.answer.conclusion, "neutral");
  assert.equal(result.answer.passed, false);
  assert.equal(result.answer.pipeline, "");
  assert.ok(result.uncertainty.some(item => item.code === "unsupported_patch_reference"));
  assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
});

test("CODE_PATCH_VERIFY_GENERAL returns neutral when shared-call parameters are missing", async () => {
  const result = await createIntentRouter(createIntentHandlers()).dispatch({
    intent: "CODE_PATCH_VERIFY_GENERAL",
    input: {}
  });
  assert.equal(result.answer.conclusion, "neutral");
  assert.equal(result.answer.passed, false);
  assert.ok(result.uncertainty.some(item => item.code === "invalid_patch_request"));
  assert.deepEqual(validateVerityResponse(result, "CODE_PATCH_VERIFY_GENERAL"), []);
});

test("SECURITY_REVIEW_GENERAL serves exact package lookups and keeps OSV outages inconclusive", async () => {
  const noMatchRouter = createIntentRouter({ SECURITY_REVIEW: input => reviewSecurity(input, {
    fetch: async () => new Response(JSON.stringify({}), { status: 200 })
  }) });
  const noMatch = await noMatchRouter.dispatch({ intent: "SECURITY_REVIEW_GENERAL", input: { target: "pkg:pypi/jinja2@3.1.5" } });
  assert.equal(noMatch.answer.verdict, "Secure");
  assert.equal(noMatch.answer.vulnerability_count, 0);
  assert.match(noMatch.answer.summary, /does not prove/i);
  assert.deepEqual(validateVerityResponse(noMatch, "SECURITY_REVIEW_GENERAL"), []);

  const unavailableRouter = createIntentRouter({ SECURITY_REVIEW: input => reviewSecurity(input, {
    fetch: async () => { throw new Error("OSV unavailable"); }
  }) });
  const unavailable = await unavailableRouter.dispatch({ intent: "SECURITY_REVIEW_GENERAL", input: { target: "minimist 1.2.5 from npm" } });
  assert.equal(unavailable.answer.verdict, "Needs changes");
  assert.equal(unavailable.answer.vulnerability_count, 0);
  assert.match(unavailable.answer.summary, /not a confirmed zero/i);
  assert.deepEqual(validateVerityResponse(unavailable, "SECURITY_REVIEW_GENERAL"), []);
});

test("canonical academic search maps titles, identifiable DOIs, returned count, and stable brief", async () => {
  const handlers = createIntentHandlers({
    ACADEMIC_SEARCH: {
      searchImpl: async query => {
        assert.equal(query, "graph neural networks");
        return [
          {
            title: "Paper with DOI",
            url: "https://doi.org/10.5555/example.1",
            source_id: "doi:10.5555/example.1",
            authors: ["A. Author"],
            published_at: "2025-06-01T00:00:00.000Z",
            abstract: "An abstract grounded in a Crossref record."
          },
          {
            title: "Paper without DOI",
            url: "https://publisher.example/paper",
            source_id: "crossref:paper-2",
            authors: [],
            published_at: null,
            abstract: null
          }
        ];
      },
      now: () => "2026-11-05T12:00:00.000Z"
    }
  });
  const router = createIntentRouter(handlers);
  const request = { intent: "ACADEMIC_SEARCH_GENERAL", input: { query: "graph neural networks" } };
  const result = await router.dispatch(request);
  const repeated = await router.dispatch(request);

  assert.equal(result.query, "graph neural networks");
  assert.deepEqual(result.paper_titles, ["Paper with DOI", "Paper without DOI"]);
  assert.deepEqual(result.dois, ["10.5555/example.1"]);
  assert.equal(result.total_matches, 2);
  assert.match(result.answer, /An abstract grounded in a Crossref record/);
  assert.match(result.answer, /No abstract was provided by the source/);
  assert.deepEqual(validateVerityResponse(result, "ACADEMIC_SEARCH_GENERAL"), []);
  for (const field of ["answer", "paper_titles", "dois", "total_matches", "brief"]) {
    assert.deepEqual(result[field], repeated[field], `${field} should be stable for the same provider result`);
  }

  const unavailableRouter = createIntentRouter(createIntentHandlers({ ACADEMIC_SEARCH: {} }));
  const unavailable = await unavailableRouter.dispatch({
    intent: "ACADEMIC_SEARCH_GENERAL",
    input: { query: "graph neural networks" }
  });
  assert.equal(unavailable.verdict, "insufficient_evidence");
  assert.equal(unavailable.total_matches, 0);
  assert.deepEqual(unavailable.paper_titles, []);
  assert.deepEqual(unavailable.dois, []);
  assert.equal(unavailable.answer, "");
  assert.deepEqual(validateVerityResponse(unavailable, "ACADEMIC_SEARCH_GENERAL"), []);
});

test("canonical fact check preserves claim verdict and source evidence separately from transport verdict", async () => {
  const handlers = createIntentHandlers({
    FACT_CHECK: {
      checkImpl: async () => ({
        verdict: "false",
        explanation: "The cited public record contradicts the claim.",
        evidence: [{
          source_id: "factcheck:1",
          source_type: "fact-check-review",
          title: "Published review",
          url: "https://factcheck.example/review/1",
          excerpt: "The published review says the claim is false."
        }]
      }),
      now: () => "2026-11-05T12:00:00.000Z"
    }
  });
  const router = createIntentRouter(handlers);
  const result = await router.dispatch({
    intent: "FACT_CHECK_GENERAL",
    input: { claim: "A verifiable claim." }
  });

  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.verdict, "False");
  assert.equal(result.answer.claim, "A verifiable claim.");
  assert.equal(result.answer.reasoning, "The cited public record contradicts the claim.");
  assert.equal(result.claim, "A verifiable claim.");
  assert.equal(result.sources.length, 1);
  assert.deepEqual(validateVerityResponse(result, "FACT_CHECK_GENERAL"), []);

  const unverifiedRouter = createIntentRouter(createIntentHandlers({
    FACT_CHECK: { checkImpl: async () => ({ verdict: "unverified", explanation: "Insufficient sources.", evidence: [] }) }
  }));
  const unverified = await unverifiedRouter.dispatch({
    intent: "FACT_CHECK_GENERAL",
    input: { claim: "A claim without evidence." }
  });
  assert.equal(unverified.verdict, "insufficient_evidence");
  assert.equal(unverified.answer.verdict, "Unverified");
  assert.deepEqual(unverified.sources, []);
  assert.deepEqual(validateVerityResponse(unverified, "FACT_CHECK_GENERAL"), []);
});

test("canonical code review maps static findings without claiming approval on a clean heuristic scan", async () => {
  const router = createIntentRouter(createIntentHandlers());
  const flagged = await router.dispatch({
    intent: "CODE_REVIEW_GENERAL",
    input: { code: 'const api_key = "secret-value-long-enough";' }
  });
  assert.equal(flagged.answer.verdict, "Request changes");
  assert.equal(flagged.findings.length, 1);
  assert.match(flagged.summary, /static heuristic review/i);
  assert.deepEqual(validateVerityResponse(flagged, "CODE_REVIEW_GENERAL"), []);

  const noMatches = await router.dispatch({
    intent: "CODE_REVIEW_GENERAL",
    input: { code: "const value = 1;" }
  });
  assert.equal(noMatches.answer.verdict, "Comment");
  assert.match(noMatches.summary, /not an approval/i);
  assert.deepEqual(validateVerityResponse(noMatches, "CODE_REVIEW_GENERAL"), []);
});

test("canonical code review detects request-derived network and file targets plus insecure cookie flags", async () => {
  const router = createIntentRouter(createIntentHandlers());
  const cases = [
    ["await fetch(req.query.url);", "request-derived-ssrf-target", "high"],
    ["readFile(req.params.path);", "request-derived-file-path", "high"],
    ["res.cookie('session', token, { httpOnly: false, secure: false });", "insecure-cookie-flags", "medium"],
    ["const claims = jwt.decode(token);", "jwt-unverified-decode", "high"],
    ["return <div dangerouslySetInnerHTML={{ __html: userInput }} />;", "template-render-untrusted-html", "high"]
  ];
  for (const [code, expectedRule, expectedSeverity] of cases) {
    const result = await router.dispatch({ intent: "CODE_REVIEW_GENERAL", input: { code } });
    const finding = result.findings.find(item => item.rule_id === expectedRule);
    assert.ok(finding, `${expectedRule} should be reported`);
    assert.equal(finding.severity, expectedSeverity);
    assert.equal(result.answer.verdict, "Request changes");
    assert.deepEqual(validateVerityResponse(result, "CODE_REVIEW_GENERAL"), []);
  }
});

test("canonical code review fetches public GitHub changes and reports unavailable links honestly", async () => {
  const patch = [
    "diff --git a/app.js b/app.js",
    "--- a/app.js",
    "+++ b/app.js",
    "@@ -1 +1 @@",
    "-const value = 1;",
    "+eval(userInput);"
  ].join("\n");
  const router = createIntentRouter(createIntentHandlers({
    CODE_REVIEW: { fetcher: async () => new Response(patch, { status: 200 }) }
  }));
  const reviewed = await router.dispatch({
    intent: "CODE_REVIEW_GENERAL",
    input: { code: "https://github.com/acme/widget/pull/17" }
  });
  assert.equal(reviewed.answer.verdict, "Request changes");
  assert.equal(reviewed.findings[0].rule_id, "dynamic-code-execution");
  assert.deepEqual(validateVerityResponse(reviewed, "CODE_REVIEW_GENERAL"), []);

  const unavailableRouter = createIntentRouter(createIntentHandlers({
    CODE_REVIEW: { fetcher: async () => { throw new Error("network failure with private details"); } }
  }));
  const unavailable = await unavailableRouter.dispatch({
    intent: "CODE_REVIEW_GENERAL",
    input: { code: "https://github.com/acme/widget/pull/18" }
  });
  assert.equal(unavailable.answer.verdict, "Comment");
  assert.deepEqual(unavailable.findings, []);
  assert.match(unavailable.summary, /could not be retrieved or reviewed/i);
  assert.doesNotMatch(unavailable.summary, /private details/i);
  assert.deepEqual(validateVerityResponse(unavailable, "CODE_REVIEW_GENERAL"), []);
});

test("canonical security review limits target input to source text and labels heuristic findings", async () => {
  const router = createIntentRouter({
    SECURITY_REVIEW: input => reviewSecurity(input, {
      siteProbe: async url => ({
        status: "observed",
        url,
        http_status: 200,
        tls_valid: true,
        headers: {
          "strict-transport-security": "max-age=31536000",
          "content-security-policy": "default-src 'self'; frame-ancestors 'none'",
          "x-content-type-options": "nosniff"
        }
      })
    })
  });
  const result = await router.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: 'const config = { password: "secret-value-long-enough" };' }
  });
  assert.equal(result.answer.vulnerability_count, 1);
  assert.equal(result.issues.length, 1);
  assert.deepEqual(result.issues, ["possible-hardcoded-secret"]);
  assert.equal(typeof result.issues[0], "string");
  assert.match(result.summary, /potential issue/i);
  assert.match(result.summary, /no dependency or remote-target scan/i);
  assert.deepEqual(validateVerityResponse(result, "SECURITY_REVIEW_GENERAL"), []);

  const noMatches = await router.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "const value = 1;" }
  });
  assert.equal(noMatches.answer.verdict, "Needs changes");
  assert.equal(noMatches.answer.vulnerability_count, 0);
  assert.match(noMatches.answer.summary, /cannot certify the target as secure/i);
  assert.deepEqual(validateVerityResponse(noMatches, "SECURITY_REVIEW_GENERAL"), []);

  const site = await router.dispatch({ intent: "SECURITY_REVIEW_GENERAL", input: { target: "https://example.org/repo" } });
  assert.equal(site.answer.verdict, "Secure");
  assert.equal(site.answer.vulnerability_count, 0);
  assert.match(site.summary, /bounded HTTP\/TLS/i);
  assert.ok(site.evidence.some(item => item.source_type === "site-security-header-snapshot"));
  assert.ok(site.uncertainty.some(item => item.code === "site_header_snapshot_scope"));
  assert.deepEqual(validateVerityResponse(site, "SECURITY_REVIEW_GENERAL"), []);

  const proseTarget = await router.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "Review this service for authentication and input validation risks." }
  });
  assert.equal(proseTarget.answer.verdict, "Needs changes");
  assert.match(proseTarget.summary, /static security heuristic/i);
  assert.deepEqual(validateVerityResponse(proseTarget, "SECURITY_REVIEW_GENERAL"), []);
});

test("SECURITY_REVIEW_GENERAL inspects bounded site headers and answers unavailable observations", async () => {
  const makeRouter = siteProbe => createIntentRouter({
    SECURITY_REVIEW: input => reviewSecurity(input, { siteProbe })
  });
  const observedRouter = makeRouter(async url => ({
    status: "observed",
    url,
    http_status: 200,
    tls_valid: true,
    headers: { "content-type": "text/html; charset=utf-8", "x-powered-by": "ExampleServer" }
  }));
  const observed = await observedRouter.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "example.test" }
  });
  assert.equal(observed.answer.verdict, "Needs changes");
  assert.equal(observed.answer.vulnerability_count, observed.issues.length);
  assert.ok(observed.issues.includes("site-missing-csp"));
  assert.ok(observed.issues.includes("site-discloses-platform-header"));
  assert.deepEqual(validateVerityResponse(observed, "SECURITY_REVIEW_GENERAL"), []);

  const apiRouter = makeRouter(async url => ({
    status: "observed",
    url,
    http_status: 200,
    tls_valid: true,
    headers: { "content-type": "application/json" }
  }));
  const apiResponse = await apiRouter.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "https://api.example.test/status" }
  });
  assert.ok(!apiResponse.issues.includes("site-missing-csp"));
  assert.ok(!apiResponse.issues.includes("site-missing-framing-control"));
  assert.deepEqual(validateVerityResponse(apiResponse, "SECURITY_REVIEW_GENERAL"), []);

  const unavailableRouter = makeRouter(async url => ({ status: "unavailable", url }));
  const unavailable = await unavailableRouter.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "https://example.test" }
  });
  assert.equal(unavailable.answer.verdict, "Needs changes");
  assert.equal(unavailable.answer.vulnerability_count, 0);
  assert.match(unavailable.summary, /not a clean security result/i);
  assert.ok(unavailable.uncertainty.some(item => item.code === "site_observation_unavailable"));
  assert.deepEqual(validateVerityResponse(unavailable, "SECURITY_REVIEW_GENERAL"), []);
});

test("SECURITY_REVIEW_GENERAL detects scoped Solidity risk patterns with line evidence", async () => {
  const router = createIntentRouter(createIntentHandlers());
  const result = await router.dispatch({
    intent: "SECURITY_REVIEW_GENERAL",
    input: { target: "pragma solidity ^0.8.0; contract Vault { function withdraw() public { require(tx.origin == owner); } }" }
  });
  assert.ok(result.issues.includes("solidity-tx-origin-authorization"));
  assert.equal(result.answer.vulnerability_count, result.issues.length);
  assert.deepEqual(validateVerityResponse(result, "SECURITY_REVIEW_GENERAL"), []);
});

test("HTTP request contract rejects requests without an intent", () => {
  assert.equal(requestToIntentRequest({ input: {} }), null);
  assert.equal(requestToIntentRequest("not-an-object"), null);
});

test("Verity response contract rejects invalid confidence", () => {
  const errors = validateVerityResponse({
    intent: "CVE_LOOKUP",
    verdict: "confirmed",
    confidence: 1.5,
    answer: {},
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-10-07T00:00:00.000Z"
  });
  assert.ok(errors.includes("confidence must be between 0 and 1"));
});

test("Verity response contract accepts a normalized response", () => {
  const errors = validateVerityResponse({
    intent: "CVE_LOOKUP",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer: {},
    evidence: [],
    uncertainty: [{ code: "provider_unavailable", message: "No provider configured." }],
    retrieved_at: "2026-10-07T00:00:00.000Z"
  });
  assert.deepEqual(errors, []);
});

test("Verity response contract accepts a canonical Telegraph intent name", () => {
  const errors = validateVerityResponse({
    intent: "RESEARCH_QUERY_GENERAL",
    verdict: "confirmed",
    confidence: 1,
    answer: "Result",
    source_count: 1,
    sources: ["https://example.com/source"],
    brief: "A short result.",
    evidence: [],
    uncertainty: [],
    retrieved_at: "2026-11-04T00:00:00.000Z"
  }, "RESEARCH_QUERY_GENERAL");
  assert.deepEqual(errors, []);
});

test("FACT_CHECK_GENERAL preserves every published verdict label in its response schema", async () => {
  const verdicts = [
    ["true", "True"],
    ["mostly_true", "Mostly True"],
    ["mixed", "Mixed"],
    ["misleading", "Misleading"],
    ["mostly_false", "Mostly False"],
    ["false", "False"],
    ["unverified", "Unverified"]
  ];

  for (const [internalVerdict, canonicalVerdict] of verdicts) {
    const router = createIntentRouter(createIntentHandlers({
      FACT_CHECK: {
        checkImpl: async () => ({
          verdict: internalVerdict,
          explanation: "A test explanation backed by a published review.",
          evidence: [{
            source_id: "factcheck:test",
            source_type: "fact-check-review",
            title: "Published review",
            url: "https://factcheck.example/review",
            excerpt: "Test source rating."
          }]
        })
      }
    }));
    const result = await router.dispatch({ intent: "FACT_CHECK_GENERAL", input: { claim: "A testable claim." } });

    assert.equal(result.answer.verdict, canonicalVerdict);
    assert.deepEqual(validateVerityResponse(result, "FACT_CHECK_GENERAL"), []);
  }
});
