import test from "node:test";
import assert from "node:assert/strict";
import { reviewSecurity } from "../dist/intents/security-review.js";

test("SECURITY_REVIEW flags dangerous patterns with line evidence", async () => {
  const result = await reviewSecurity({
    code: [
      'const api_key = "abcdefghijklmnop";',
      'const query = "SELECT * FROM users WHERE id = " + userId;',
      'process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";'
    ].join("\n"),
  }, { now: () => "2026-10-12T00:00:00.000Z" });

  assert.equal(result.intent, "SECURITY_REVIEW");
  assert.equal(result.verdict, "likely");
  assert.ok(result.answer.findings.some(f => f.rule_id === "possible-hardcoded-secret"));
  assert.ok(result.answer.findings.some(f => f.rule_id === "sql-injection-risk"));
  assert.ok(result.answer.findings.some(f => f.rule_id === "disabled-tls-validation"));
  assert.ok(result.evidence.length >= 3);
});

test("SECURITY_REVIEW rejects missing source and labels its scope", async () => {
  const empty = await reviewSecurity({});
  const clean = await reviewSecurity({ configuration: "server.port=3000\nlogging.level=info" });
  assert.equal(empty.verdict, "rejected");
  assert.equal(clean.answer.scope, "static-security-heuristics");
  assert.equal(clean.answer.dependency_scan_performed, false);
  assert.ok(clean.uncertainty.some(item => item.code === "dependency_scan_not_performed"));
});

test("SECURITY_REVIEW looks up exact PyPI package versions in OSV and returns advisory evidence", async () => {
  let requestBody;
  const result = await reviewSecurity({ target: "pkg:pypi/jinja2@3.1.5" }, {
    now: () => "2026-11-22T00:00:00.000Z",
    fetch: async (url, init) => {
      assert.equal(url, "https://api.osv.dev/v1/query");
      requestBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ vulns: [{ id: "GHSA-example-1234", database_specific: { severity: "HIGH" } }] }), { status: 200 });
    }
  });

  assert.deepEqual(requestBody, { package: { name: "jinja2", ecosystem: "PyPI" }, version: "3.1.5" });
  assert.equal(result.answer.package_lookup.status, "matched");
  assert.deepEqual(result.answer.package_lookup.advisory_ids, ["GHSA-example-1234"]);
  assert.equal(result.answer.dependency_scan_performed, true);
  assert.equal(result.evidence[0].url, "https://osv.dev/vulnerability/GHSA-example-1234");
});

test("SECURITY_REVIEW looks up RubyGems package URLs and natural-language targets in OSV", async () => {
  for (const { target, version } of [
    { target: "pkg:gem/nokogiri@1.19.7", version: "1.19.7" },
    { target: "pkg:gem/nokogiri@1.9.1", version: "1.9.1" },
    { target: "nokogiri 1.9.1 from RubyGems", version: "1.9.1" }
  ]) {
    let requestBody;
    const result = await reviewSecurity({ target }, {
      fetch: async (url, init) => {
        assert.equal(url, "https://api.osv.dev/v1/query");
        requestBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ vulns: [{ id: "GHSA-ruby-example", database_specific: { severity: "HIGH" } }] }), { status: 200 });
      }
    });

    assert.deepEqual(requestBody, { package: { name: "nokogiri", ecosystem: "RubyGems" }, version });
    assert.equal(result.answer.package_lookup.status, "matched");
    assert.deepEqual(result.answer.package_lookup.package, { name: "nokogiri", version, ecosystem: "RubyGems" });
    assert.deepEqual(result.answer.package_lookup.advisory_ids, ["GHSA-ruby-example"]);
  }
});

test("SECURITY_REVIEW records OSV no-match and provider failure as distinct outcomes", async () => {
  const noMatch = await reviewSecurity({ target: "minimist 1.2.5 from npm" }, {
    fetch: async () => new Response(JSON.stringify({}), { status: 200 })
  });
  const unavailable = await reviewSecurity({ target: "minimist 1.2.5 from npm" }, {
    fetch: async () => { throw new Error("network unavailable"); }
  });

  assert.equal(noMatch.answer.package_lookup.status, "no_matches");
  assert.ok(noMatch.uncertainty.some(item => item.code === "osv_no_matching_advisories"));
  assert.equal(unavailable.answer.package_lookup.status, "unavailable");
  assert.equal(unavailable.verdict, "uncertain");
  assert.equal(unavailable.confidence, 0);
  assert.ok(unavailable.uncertainty.some(item => item.code === "dependency_lookup_unavailable"));
});
