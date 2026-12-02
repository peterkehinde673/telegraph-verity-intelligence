import test from "node:test";
import assert from "node:assert/strict";
import { reviewCode } from "../dist/intents/code-review.js";
import { validateVerityResponse } from "../dist/contracts/verity-response.js";

test("CODE_REVIEW identifies hard-coded secrets and dynamic execution", async () => {
  const result = await reviewCode(
    'const api_key = "example-super-secret-value";\neval(userInput);',
    { now: () => "2026-10-12T00:00:00.000Z" }
  );

  assert.equal(result.intent, "CODE_REVIEW");
  assert.equal(result.answer.scope, "static-heuristics");
  assert.ok(result.answer.findings.some((finding) => finding.rule_id === "possible-hardcoded-secret"));
  assert.ok(result.answer.findings.some((finding) => finding.rule_id === "dynamic-code-execution"));
  assert.ok(result.evidence.length >= 2);
  assert.ok(result.uncertainty.some((item) => item.code === "static_review_only"));
});

test("CODE_REVIEW rejects empty input without claiming a clean review", async () => {
  const result = await reviewCode("  ", { now: () => "2026-10-12T00:00:00.000Z" });

  assert.equal(result.verdict, "rejected");
  assert.equal(result.confidence, 1);
  assert.equal(result.answer.lines_reviewed, 0);
  assert.equal(result.evidence.length, 0);
});

test("CODE_REVIEW reports debug output and unfinished-work markers", async () => {
  const result = await reviewCode(
    'console.log("debug"); // TODO remove before release',
    { now: () => "2026-10-12T00:00:00.000Z" }
  );

  const rules = result.answer.findings.map((finding) => finding.rule_id);
  assert.ok(rules.includes("debug-output"));
  assert.ok(rules.includes("unfinished-work"));
});

test("CODE_REVIEW scans only added diff lines and reports new-side line numbers", async () => {
  const patch = [
    "diff --git a/src/app.js b/src/app.js",
    "index 1234567..7654321 100644",
    "--- a/src/app.js",
    "+++ b/src/app.js",
    "@@ -8,2 +8,2 @@",
    '-const password = "removed-secret-value";',
    "+++ eval(userInput);"
  ].join("\n");
  const result = await reviewCode(patch, { now: () => "2026-10-12T00:00:00.000Z" });

  assert.equal(result.answer.source_kind, "diff");
  assert.equal(result.answer.lines_reviewed, 1);
  assert.deepEqual(result.answer.findings.map((finding) => [finding.rule_id, finding.line]), [["dynamic-code-execution", 8]]);
  assert.equal(result.evidence.some((entry) => entry.excerpt?.includes("removed-secret-value")), false);
});

test("CODE_REVIEW redacts credential literals and sorts findings deterministically by severity", async () => {
  const input = [
    "// TODO: remove this",
    "try { work(); } catch (error) {}",
    'const api_key = "live-looking-secret-123456";',
    "eval(input);"
  ].join("\n");
  const first = await reviewCode(input, { now: () => "2026-10-12T00:00:00.000Z" });
  const second = await reviewCode(input, { now: () => "2026-10-12T00:00:00.000Z" });

  assert.deepEqual(first.answer.findings.map((finding) => finding.severity), ["high", "high", "medium", "low"]);
  assert.equal(first.evidence.some((entry) => entry.excerpt?.includes("live-looking-secret-123456")), false);
  assert.deepEqual(first, second);
  const canonical = {
    ...first,
    intent: "CODE_REVIEW_GENERAL",
    answer: { verdict: "Request changes", findings: first.answer.findings, summary: "Static review found potential issues." },
    canonical_verdict: "Request changes"
  };
  assert.deepEqual(validateVerityResponse(canonical, "CODE_REVIEW_GENERAL"), []);
});

test("CODE_REVIEW fetches public GitHub pull-request diffs without credentials", async () => {
  let requestedUrl;
  let requestedHeaders;
  const result = await reviewCode("https://github.com/acme/widget/pull/17", {
    now: () => "2026-10-12T00:00:00.000Z",
    fetcher: async (url, init) => {
      requestedUrl = url;
      requestedHeaders = new Headers(init?.headers);
      return new Response([
        "diff --git a/src/app.js b/src/app.js",
        "--- a/src/app.js",
        "+++ b/src/app.js",
        "@@ -1 +1 @@",
        "-const value = 1;",
        "+const html = `<div>${userInput}</div>`; element.innerHTML = html;"
      ].join("\n"), { status: 200 });
    }
  });

  assert.equal(requestedUrl, "https://api.github.com/repos/acme/widget/pulls/17");
  assert.equal(requestedHeaders.get("accept"), "application/vnd.github.diff");
  assert.equal(requestedHeaders.has("authorization"), false);
  assert.equal(result.answer.source_kind, "github_pull_request");
  assert.ok(result.answer.findings.some((finding) => finding.rule_id === "dom-html-injection"));
});

test("CODE_REVIEW fetches public GitHub commit patches and handles provider failures as unreviewed", async () => {
  let requestedUrl;
  let requestedAccept;
  const sha = "0123456789abcdef0123456789abcdef01234567";
  const completed = await reviewCode(`https://github.com/acme/widget/commit/${sha}`, {
    fetcher: async (url, init) => {
      requestedUrl = url;
      requestedAccept = new Headers(init?.headers).get("accept");
      return new Response([
        "diff --git a/app.py b/app.py",
        "--- a/app.py",
        "+++ b/app.py",
        "@@ -1 +1 @@",
        "-safe()",
        "+requests.get(user_url, verify=False)"
      ].join("\n"), { status: 200 });
    }
  });
  assert.equal(requestedUrl, `https://api.github.com/repos/acme/widget/commits/${sha}`);
  assert.equal(requestedAccept, "application/vnd.github.patch");
  assert.equal(completed.answer.source_kind, "github_commit");
  assert.ok(completed.answer.findings.some((finding) => finding.rule_id === "tls-verification-disabled"));

  const failed = await reviewCode("https://github.com/acme/private/pull/4", {
    fetcher: async () => new Response("not found", { status: 404 })
  });
  assert.equal(failed.answer.review_status, "unavailable");
  assert.equal(failed.answer.findings.length, 0);
  assert.match(failed.uncertainty[0].message, /no code was reviewed/i);
});

test("CODE_REVIEW rejects unsupported remote hosts and oversized GitHub changes without scanning the URL", async () => {
  let called = false;
  const unsupported = await reviewCode("https://evil.example/acme/repo/pull/1", {
    fetcher: async () => { called = true; return new Response("diff"); }
  });
  assert.equal(called, false);
  assert.equal(unsupported.answer.review_status, "unavailable");
  assert.equal(unsupported.answer.source_kind, "unavailable");

  const oversized = await reviewCode("https://github.com/acme/widget/pull/2", {
    maxSourceBytes: 8,
    fetcher: async () => new Response("diff --git a/a b/a\n+++ b/a\n@@ -1 +1 @@\n+eval(x)")
  });
  assert.equal(oversized.answer.review_status, "unavailable");
  assert.equal(oversized.answer.findings.length, 0);
});

test("CODE_REVIEW handles timeout errors without exposing provider details", async () => {
  let receivedAbortSignal = false;
  const result = await reviewCode("https://github.com/acme/widget/commit/0123456789abcdef0123456789abcdef01234567", {
    timeoutMs: 1000,
    fetcher: async (_url, init) => {
      receivedAbortSignal = init?.signal instanceof AbortSignal;
      const error = new Error("connect timeout with internal detail");
      error.name = "TimeoutError";
      throw error;
    }
  });

  assert.equal(receivedAbortSignal, true);
  assert.equal(result.answer.review_status, "unavailable");
  assert.equal(result.answer.findings.length, 0);
  assert.match(result.uncertainty[0].message, /no code was reviewed/i);
  assert.doesNotMatch(JSON.stringify(result), /internal detail/);
});
