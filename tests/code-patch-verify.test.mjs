import test from "node:test";
import assert from "node:assert/strict";
import { verifyCodePatch } from "../dist/intents/code-patch-verify.js";

test("CODE_PATCH_VERIFY reports successful GitHub CI checks with evidence", async () => {
  const urls = [];
  const result = await verifyCodePatch({ repository: "owner/project", commit_sha: "a".repeat(40) }, {
    now: () => "2026-10-12T00:00:00.000Z",
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      assert.match(String(url), /^https:\/\/api\.github\.com\/repos\/owner\/project\/commits\//);
      assert.equal(init.method, "GET");
      if (String(url).endsWith("/status")) return Response.json({ state: "success", statuses: [] });
      return new Response(JSON.stringify({ check_runs: [
        { name: "tests", status: "completed", conclusion: "success", html_url: "https://github.com/owner/project/actions/runs/1" },
        { name: "build", status: "completed", conclusion: "success", html_url: "https://github.com/owner/project/actions/runs/2" }
      ] }), { status: 200 });
    }
  });
  assert.equal(result.intent, "CODE_PATCH_VERIFY");
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.successful, 2);
  assert.equal(result.evidence.length, 2);
  assert.ok(urls.some(url => url.endsWith("/check-runs?per_page=100")));
  assert.ok(urls.some(url => url.endsWith("/status")));
});

test("CODE_PATCH_VERIFY uses legacy commit status contexts when check runs are absent", async () => {
  const result = await verifyCodePatch({ repository: "owner/project", commit_sha: "abcdef0" }, {
    fetchImpl: async url => String(url).endsWith("/status")
      ? Response.json({ state: "success", statuses: [
          { context: "ci/tests", state: "success", target_url: "https://ci.example/runs/17" },
          { context: "ci/build", state: "success", target_url: "https://ci.example/runs/18" }
        ] })
      : Response.json({ total_count: 0, check_runs: [] })
  });

  assert.equal(result.answer.conclusion, "success");
  assert.equal(result.answer.successful, 2);
  assert.equal(result.evidence.length, 2);
  assert.ok(result.evidence.every(item => item.source_type === "github-commit-status"));
});

test("CODE_PATCH_VERIFY combines Checks API and commit status outcomes without hiding failures", async () => {
  const result = await verifyCodePatch({ repository: "owner/project", commit_sha: "abcdef0" }, {
    fetchImpl: async url => String(url).endsWith("/status")
      ? Response.json({ state: "failure", statuses: [
          { context: "legacy/integration", state: "failure", target_url: "https://ci.example/runs/19" }
        ] })
      : Response.json({ check_runs: [
          { name: "unit tests", status: "completed", conclusion: "success", html_url: "https://github.com/owner/project/actions/runs/20" }
        ] })
  });

  assert.equal(result.answer.successful, 1);
  assert.equal(result.answer.failed, 1);
  assert.equal(result.answer.conclusion, "failure");
  assert.equal(result.verdict, "confirmed");
});

test("CODE_PATCH_VERIFY distinguishes pending checks and rejects invalid identifiers", async () => {
  const pending = await verifyCodePatch({ repository: "owner/project", commit_sha: "abcdef0" }, {
    fetchImpl: async () => new Response(JSON.stringify({ check_runs: [
      { name: "tests", status: "in_progress", conclusion: null }
    ] }), { status: 200 })
  });
  const invalid = await verifyCodePatch({ repository: "https://evil.example", commit_sha: "not-a-sha" });
  assert.equal(pending.verdict, "uncertain");
  assert.equal(pending.answer.pending, 1);
  assert.equal(invalid.verdict, "rejected");
});

test("CODE_PATCH_VERIFY does not treat neutral or skipped checks as successful test results", async () => {
  for (const conclusion of ["neutral", "skipped"]) {
    const result = await verifyCodePatch({ repository: "owner/project", commit_sha: "abcdef0" }, {
      fetchImpl: async () => new Response(JSON.stringify({ check_runs: [
        { name: "tests", status: "completed", conclusion, html_url: "https://github.com/owner/project/actions/runs/1" }
      ] }), { status: 200 })
    });
    assert.equal(result.verdict, "insufficient_evidence");
    assert.equal(result.answer.conclusion, "inconclusive");
    assert.equal(result.answer.successful, 0);
    assert.match(result.uncertainty[0].message, /neutral or skipped/);
  }
});

test("CODE_PATCH_VERIFY resolves a pull request to its head commit before reading checks", async () => {
  const urls = [];
  const result = await verifyCodePatch({ repository: "owner/project", pull_number: "17" }, {
    fetchImpl: async url => {
      urls.push(String(url));
      if (String(url).endsWith("/pulls/17")) {
        return new Response(JSON.stringify({ head: { sha: "abcdef0123456789" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ check_runs: [
        { name: "tests", status: "completed", conclusion: "success", html_url: "https://github.com/owner/project/actions/runs/20" }
      ] }), { status: 200 });
    }
  });

  assert.match(urls[0], /\/pulls\/17$/);
  assert.match(urls[1], /\/commits\/abcdef0123456789\/check-runs/);
  assert.equal(result.answer.conclusion, "success");
});

test("CODE_PATCH_VERIFY reads a specified GitHub Actions run attempt", async () => {
  let observedUrl;
  const result = await verifyCodePatch({ repository: "owner/project", run_id: "123", attempt_number: "2" }, {
    fetchImpl: async url => {
      observedUrl = String(url);
      return new Response(JSON.stringify({
        name: "CI",
        status: "completed",
        conclusion: "failure",
        head_sha: "abcdef0123456789",
        html_url: "https://github.com/owner/project/actions/runs/123/attempts/2"
      }), { status: 200 });
    }
  });

  assert.match(observedUrl, /\/actions\/runs\/123\/attempts\/2$/);
  assert.equal(result.answer.commit_sha, "abcdef0123456789");
  assert.equal(result.answer.checks[0].conclusion, "failure");
});

test("CODE_PATCH_VERIFY returns inconclusive evidence instead of rejecting an unsupported canonical patch string", async () => {
  const result = await verifyCodePatch({ patch: "A diff without a GitHub commit, PR, or run reference." }, {
    fetchImpl: async () => { throw new Error("must not call GitHub for an unparsed reference"); }
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.answer.conclusion, "no_checks");
  assert.equal(result.uncertainty[0].code, "unsupported_patch_reference");
});
