import type { VerityEvidence, VerityResponse } from "../contracts/verity-response.js";
import { IntentRequestRejectedError } from "../api.js";

type Check = { name: string; path: string; status: "passed" | "failed" | "error"; actual_status?: number; expected_status: number; detail: string };
type Answer = { checks_run: number; passed: number; failed: number; errors: number; results: Check[]; execution_mode: "allowlisted_https_get" };
export type RegressionVerifyOptions = { allowedHosts?: string[]; fetchImpl?: typeof fetch; now?: () => string };
type CanonicalRegressionAnswer = {
  regression_found: boolean;
  verdict: "pass" | "fail" | "inconclusive";
  failing_tests: string[];
  summary: string;
};
type GitHubCheck = {
  name: string;
  app: string;
  status: string;
  conclusion: string | null;
  completed_at: string | null;
  url?: string;
};
type GitHubRef = { repository: string; kind: "commit" | "pull" | "run"; value: string };

function parseGitHubChange(change: string): GitHubRef | null {
  const shorthand = change.trim().match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([a-fA-F0-9]{7,64})$/);
  if (shorthand && !shorthand[1]!.includes("..")) return { repository: shorthand[1]!, kind: "commit", value: shorthand[2]! };
  try {
    const url = new URL(change.trim());
    if (url.hostname.toLowerCase() !== "github.com" || url.username || url.password) return null;
    const match = url.pathname.match(/^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(commit\/([a-fA-F0-9]{7,64})|pull\/(\d+)|actions\/runs\/(\d+))\/?$/);
    if (!match || match[1]!.includes("..") || match[2]!.includes("..")) return null;
    const repository = `${match[1]}/${match[2]}`;
    if (match[4]) return { repository, kind: "commit", value: match[4] };
    if (match[5]) return { repository, kind: "pull", value: match[5] };
    if (match[6]) return { repository, kind: "run", value: match[6] };
    return null;
  } catch {
    return null;
  }
}

class GitHubRequestError extends Error {
  constructor(readonly status: number) { super(`GitHub API returned HTTP ${status}.`); }
}

async function githubJson(url: string, fetcher: typeof fetch): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN?.trim()) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
  const response = await fetcher(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(7_000) });
  if (!response.ok) throw new GitHubRequestError(response.status);
  const payload: unknown = await response.json();
  return payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
}

function latestChecks(payload: Record<string, unknown>): GitHubCheck[] {
  if (!Array.isArray(payload.check_runs)) return [];
  const checks = payload.check_runs.flatMap((value): GitHubCheck[] => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const run = value as Record<string, unknown>;
    const app = run.app && typeof run.app === "object" && !Array.isArray(run.app) ? run.app as Record<string, unknown> : {};
    if (typeof run.name !== "string" || typeof run.status !== "string") return [];
    return [{
      name: run.name,
      app: typeof app.name === "string" ? app.name : "unknown app",
      status: run.status,
      conclusion: typeof run.conclusion === "string" ? run.conclusion : null,
      completed_at: typeof run.completed_at === "string" ? run.completed_at : null,
      ...(typeof run.html_url === "string" ? { url: run.html_url } : {})
    }];
  });
  const byName = new Map<string, GitHubCheck>();
  for (const check of checks) {
    const key = `${check.app}\u0000${check.name}`;
    const prior = byName.get(key);
    if (!prior || (check.completed_at ?? "") >= (prior.completed_at ?? "")) byName.set(key, check);
  }
  return [...byName.values()];
}

/** Canonical regression check: compare a commit/PR's reported CI checks with a baseline. */
export async function verifyCanonicalRegression(input: unknown, options: Pick<RegressionVerifyOptions, "fetchImpl" | "now"> = {}): Promise<VerityResponse<CanonicalRegressionAnswer>> {
  const value = obj(input);
  const change = typeof value.change === "string" ? value.change.trim() : "";
  if (!change) throw new IntentRequestRejectedError("Provide a repository and change reference to check.");
  if (Buffer.byteLength(change, "utf8") > 256) {
    throw new IntentRequestRejectedError("The change reference must be 256 UTF-8 bytes or fewer.");
  }

  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const fetcher = options.fetchImpl ?? fetch;
  const respond = (
    verdict: CanonicalRegressionAnswer["verdict"],
    summary: string,
    failingTests: string[] = [],
    evidence: VerityEvidence[] = [],
    uncertaintyCode = "regression_evidence_incomplete"
  ): VerityResponse<CanonicalRegressionAnswer> => {
    const answer: CanonicalRegressionAnswer = { regression_found: verdict === "fail", verdict, failing_tests: failingTests, summary };
    return {
      intent: "REGRESSION_VERIFY_GENERAL",
      verdict: verdict === "inconclusive" ? "insufficient_evidence" : "confirmed",
      confidence: verdict === "inconclusive" ? 0 : 0.9,
      answer,
      regression_found: answer.regression_found,
      failing_tests: failingTests,
      summary,
      canonical_verdict: verdict,
      evidence,
      uncertainty: verdict === "inconclusive"
        ? [{ code: uncertaintyCode, message: summary }]
        : [{ code: "ci_evidence_scope", message: "This compares published GitHub check runs only. Green checks do not prove complete test coverage, and a new failure is evidence of a candidate regression rather than proof of causation." }],
      retrieved_at: retrievedAt
    };
  };

  const ref = parseGitHubChange(change);
  if (!ref) {
    return respond(
      "inconclusive",
      "The supplied change description did not identify a GitHub commit, pull request, Actions run, or owner/repository@commit-SHA reference, so no CI evidence could be checked.",
      [],
      [],
      "regression_reference_unsupported"
    );
  }

  try {
    const baseUrl = `https://api.github.com/repos/${ref.repository}`;
    let headSha = ref.value;
    let baselineSha = "";
    if (ref.kind === "pull") {
      const pull = await githubJson(`${baseUrl}/pulls/${ref.value}`, fetcher);
      const head = pull.head && typeof pull.head === "object" ? pull.head as Record<string, unknown> : {};
      const base = pull.base && typeof pull.base === "object" ? pull.base as Record<string, unknown> : {};
      headSha = typeof head.sha === "string" ? head.sha : "";
      baselineSha = typeof base.sha === "string" ? base.sha : "";
    } else {
      if (ref.kind === "run") {
        const run = await githubJson(`${baseUrl}/actions/runs/${ref.value}`, fetcher);
        headSha = typeof run.head_sha === "string" ? run.head_sha : "";
      }
      const commit = await githubJson(`${baseUrl}/commits/${encodeURIComponent(headSha)}`, fetcher);
      const parents = Array.isArray(commit.parents) ? commit.parents : [];
      const parent = parents[0] && typeof parents[0] === "object" ? parents[0] as Record<string, unknown> : {};
      baselineSha = typeof parent.sha === "string" ? parent.sha : "";
    }
    if (!/^[a-f0-9]{7,64}$/i.test(headSha) || !/^[a-f0-9]{7,64}$/i.test(baselineSha)) {
      return respond("inconclusive", "GitHub did not provide both the change commit and a comparable baseline commit.", [], [], "regression_baseline_missing");
    }

    const [currentPayload, baselinePayload] = await Promise.all([
      githubJson(`${baseUrl}/commits/${encodeURIComponent(headSha)}/check-runs?per_page=100`, fetcher),
      githubJson(`${baseUrl}/commits/${encodeURIComponent(baselineSha)}/check-runs?per_page=100`, fetcher)
    ]);
    const current = latestChecks(currentPayload);
    const baseline = latestChecks(baselinePayload);
    if (!current.length || (typeof currentPayload.total_count === "number" && currentPayload.total_count > 100) ||
        (typeof baselinePayload.total_count === "number" && baselinePayload.total_count > 100)) {
      return respond("inconclusive", "GitHub returned no complete set of check runs for the change commit.", [], [], "regression_checks_missing");
    }
    if (current.some(check => check.status !== "completed")) {
      return respond("inconclusive", "One or more checks for the change commit are still pending.", [], [], "regression_checks_pending");
    }
    const inconclusive = current.filter(check => check.conclusion !== "success" && check.conclusion !== "failure");
    const failed = current.filter(check => check.conclusion === "failure");
    const evidenceFrom = (check: GitHubCheck, sha: string): VerityEvidence | null => check.url ? {
      source_id: `github-check:${ref.repository}:${sha}:${check.app}:${check.name}`,
      source_type: "github-check-run",
      title: `${check.app}: ${check.name} — ${check.conclusion ?? check.status}`,
      url: check.url,
      excerpt: `commit=${sha}; status=${check.status}; conclusion=${check.conclusion ?? "pending"}`,
      retrieved_at: retrievedAt,
      metadata: { commit_sha: sha, status: check.status, conclusion: check.conclusion }
    } : null;
    const currentEvidence = current.flatMap(check => evidenceFrom(check, headSha) ?? []);

    if (!failed.length && !inconclusive.length) {
      return respond("pass", `All ${current.length} reported checks completed successfully for the change commit.`, [], currentEvidence);
    }
    if (failed.length && baseline.length) {
      const baseByKey = new Map(baseline.map(check => [`${check.app}\u0000${check.name}`, check]));
      const newFailures = failed.filter(check => baseByKey.get(`${check.app}\u0000${check.name}`)?.conclusion === "success");
      if (newFailures.length) {
        const names = newFailures.map(check => `${check.app}: ${check.name}`);
        const baselineEvidence = newFailures.flatMap(check => {
          const prior = baseByKey.get(`${check.app}\u0000${check.name}`);
          return prior ? evidenceFrom(prior, baselineSha) ?? [] : [];
        });
        return respond("fail", `Checks that passed on the baseline failed on the change commit: ${names.join(", ")}.`, names, [...currentEvidence, ...baselineEvidence]);
      }
    }
    if (inconclusive.length) return respond("inconclusive", "At least one reported check was skipped, neutral, or did not provide a terminal conclusion.", [], currentEvidence, "regression_checks_inconclusive");
    return respond("inconclusive", "The current commit has failed checks, but no matching successful baseline establishes that this change introduced them.", failed.map(check => `${check.app}: ${check.name}`), currentEvidence, "regression_causality_unverified");
  } catch (error) {
    const code = error instanceof GitHubRequestError
      ? error.status === 404 ? "regression_reference_not_found" : error.status === 403 || error.status === 429 ? "regression_github_rate_limited" : "regression_github_api_error"
      : "regression_github_unavailable";
    const message = error instanceof GitHubRequestError
      ? error.status === 404 ? "GitHub could not find the repository, change reference, or check runs." : error.status === 403 || error.status === 429 ? "GitHub API access was limited; retry later or configure a scoped GITHUB_TOKEN." : `GitHub API could not complete the check (HTTP ${error.status}).`
      : "GitHub could not be reached or returned an invalid response.";
    return respond("inconclusive", message, [], [], code);
  }
}
const obj = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
function atPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined, value);
}
export async function verifyRegression(input: unknown, options: RegressionVerifyOptions = {}): Promise<VerityResponse<Answer>> {
  const value = obj(input);
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const hosts = options.allowedHosts ?? (process.env.REGRESSION_ALLOWED_HOSTS ?? "").split(",").map(x => x.trim()).filter(Boolean);
  const empty: Answer = { checks_run: 0, passed: 0, failed: 0, errors: 0, results: [], execution_mode: "allowlisted_https_get" };
  const response = (verdict: VerityResponse<Answer>["verdict"], code: string, message: string): VerityResponse<Answer> => ({
    intent: "REGRESSION_VERIFY", verdict, confidence: verdict === "rejected" ? 1 : 0, answer: empty, evidence: [],
    uncertainty: [{ code, message }], retrieved_at: retrievedAt
  });
  if (!hosts.length) return response("insufficient_evidence", "regression_hosts_not_configured", "Set REGRESSION_ALLOWED_HOSTS to comma-separated HTTPS hostnames before enabling live regression probes.");
  let base: URL;
  try { base = new URL(typeof value.base_url === "string" ? value.base_url : ""); }
  catch { return response("rejected", "invalid_base_url", "Provide a valid HTTPS base_url."); }
  if (base.protocol !== "https:" || !new Set(hosts.map(x => x.toLowerCase())).has(base.hostname.toLowerCase()) || base.username || base.password || base.search || base.hash)
    return response("rejected", "base_url_not_allowlisted", "Only HTTPS URLs on an exact hostname in REGRESSION_ALLOWED_HOSTS are accepted; credentials, query strings and fragments are disallowed.");
  const checks = Array.isArray(value.checks) ? value.checks.slice(0, 10) : [];
  if (!checks.length || checks.some(v => {
    const c = obj(v);
    return typeof c.path !== "string" || !c.path.startsWith("/") || c.path.startsWith("//") || c.path.includes("\\") ||
      (c.expected_status !== undefined && (!Number.isInteger(c.expected_status) || Number(c.expected_status) < 100 || Number(c.expected_status) > 599)) ||
      (c.json_path !== undefined && (typeof c.json_path !== "string" || !Object.prototype.hasOwnProperty.call(c, "equals"))) || (c.contains !== undefined && typeof c.contains !== "string");
  })) return response("rejected", "invalid_checks", "Provide 1–10 checks with paths such as /health, optional expected_status, and optional json_path/equals or contains assertions.");
  const fetcher = options.fetchImpl ?? fetch;
  const results: Check[] = [];
  const evidence: VerityEvidence[] = [];
  for (let i = 0; i < checks.length; i++) {
    const c = obj(checks[i]), path = c.path as string;
    const name = typeof c.name === "string" && c.name.trim() ? c.name.trim().slice(0, 100) : `check-${i + 1}`;
    const expected = typeof c.expected_status === "number" ? c.expected_status : 200;
    try {
      const target = new URL(path, base);
      if (target.origin !== base.origin) throw new Error("Check path must remain on the allowlisted origin.");
      const res = await fetcher(target, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(5000) });
      const text = (await res.text()).slice(0, 200000);
      let body: unknown = text;
      try { body = JSON.parse(text); } catch { /* response may be plain text */ }
      let passed = res.status === expected;
      let detail = `HTTP status ${res.status}; expected ${expected}.`;
      if (passed && typeof c.json_path === "string") {
        passed = JSON.stringify(atPath(body, c.json_path)) === JSON.stringify(c.equals);
        detail += passed ? ` JSON field ${c.json_path} matched.` : ` JSON field ${c.json_path} mismatched.`;
      }
      if (passed && typeof c.contains === "string") {
        passed = text.includes(c.contains);
        detail += passed ? " Expected text found." : " Expected text not found.";
      }
      results.push({ name, path, status: passed ? "passed" : "failed", actual_status: res.status, expected_status: expected, detail });
      evidence.push({ source_id: `regression:${base.hostname}:${name}`, source_type: "live-regression-probe", title: name, url: target.toString(), excerpt: detail, retrieved_at: retrievedAt, metadata: { actual_status: res.status, expected_status: expected, passed } });
    } catch (err) {
      results.push({ name, path, status: "error", expected_status: expected, detail: err instanceof Error ? err.message.slice(0, 300) : "Request failed." });
    }
  }
  const passed = results.filter(x => x.status === "passed").length;
  const failed = results.filter(x => x.status === "failed").length;
  const errors = results.filter(x => x.status === "error").length;
  return {
    intent: "REGRESSION_VERIFY", verdict: passed === results.length ? "confirmed" : passed ? "uncertain" : "not_found",
    confidence: passed === results.length ? 0.9 : 0.75,
    answer: { checks_run: results.length, passed, failed, errors, results, execution_mode: "allowlisted_https_get" }, evidence,
    uncertainty: [{ code: "http_probe_scope_only", message: "Runs allowlisted HTTPS GET probes with response assertions only. It does not execute a code test suite, mutate the target, or prove a build is regression-free." }],
    retrieved_at: retrievedAt
  };
}
