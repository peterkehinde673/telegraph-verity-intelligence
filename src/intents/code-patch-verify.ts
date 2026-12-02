import type { VerityEvidence, VerityResponse } from "../contracts/verity-response.js";

type CheckRun = { name?: string; status?: string; conclusion?: string | null; html_url?: string; started_at?: string | null; completed_at?: string | null; app?: { name?: string } };
type CommitStatus = { context?: string; state?: string; target_url?: string | null; updated_at?: string | null };
type Answer = { repository: string; commit_sha: string; total_checks: number; successful: number; failed: number; pending: number; conclusion: "success" | "failure" | "cancelled" | "skipped" | "neutral" | "timed_out" | "pending" | "inconclusive" | "no_checks"; checks: Array<{ name: string; app: string; status: string; conclusion: string; url?: string }> };
type Options = { fetchImpl?: typeof fetch; now?: () => string; timeoutMs?: number };

type GitHubLookup = { payload?: Record<string, unknown>; error?: { code: string; message: string } };

const SUPPORTED_CONCLUSIONS = new Set(["success", "failure", "cancelled", "skipped", "neutral", "timed_out"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function verifyCodePatch(input: unknown, options: Options = {}): Promise<VerityResponse<Answer>> {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const repository = typeof value.repository === "string" ? value.repository.trim() : "";
  let sha = typeof value.commit_sha === "string" ? value.commit_sha.trim() : "";
  const pullNumber = typeof value.pull_number === "string" ? value.pull_number : "";
  const runId = typeof value.run_id === "string" ? value.run_id : "";
  const attemptNumber = typeof value.attempt_number === "string" ? value.attempt_number : "";
  const patchReference = typeof value.patch === "string"
    ? value.patch.trim()
    : typeof value.patch_reference === "string" ? value.patch_reference.trim() : "";
  const empty = (conclusion: Answer["conclusion"]): Answer => ({
    repository, commit_sha: sha, total_checks: 0, successful: 0, failed: 0, pending: 0, conclusion, checks: []
  });
  const respond = (verdict: VerityResponse<Answer>["verdict"], code: string, message: string, answer = empty("no_checks")): VerityResponse<Answer> => ({
    intent: "CODE_PATCH_VERIFY", verdict, confidence: verdict === "rejected" ? 1 : 0,
    answer, evidence: [], uncertainty: [{ code, message }], retrieved_at: retrievedAt
  });
  const canonicalReference = Boolean(patchReference);
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) || repository.includes("..")) {
    if (canonicalReference) return respond("insufficient_evidence", "unsupported_patch_reference", "Could not identify a GitHub repository commit, pull request, or workflow run. Provide a GitHub commit URL, pull request URL, Actions run URL, or owner/repo@commit.");
    return respond("rejected", "invalid_repository", "Provide a public GitHub repository in owner/repo format.");
  }
  const isPullReference = /^[1-9]\d*$/.test(pullNumber);
  const isRunReference = /^[1-9]\d*$/.test(runId) && (!attemptNumber || /^[1-9]\d*$/.test(attemptNumber));
  if (!sha && !isPullReference && !isRunReference) {
    if (canonicalReference) return respond("insufficient_evidence", "unsupported_patch_reference", "The patch reference was not a supported commit, pull request, or GitHub Actions run. No CI result was inferred.");
    return respond("rejected", "invalid_commit_sha", "Provide a commit SHA of 7–64 hexadecimal characters.");
  }
  if (sha && !/^[a-fA-F0-9]{7,64}$/.test(sha)) {
    if (canonicalReference) return respond("insufficient_evidence", "invalid_commit_reference", "The patch reference did not contain a valid commit SHA. No CI result was inferred.");
    return respond("rejected", "invalid_commit_sha", "Provide a commit SHA of 7–64 hexadecimal characters.");
  }
  const fetcher = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const startedAt = Date.now();
  const timeoutMs = Math.max(1, options.timeoutMs ?? 8_000);
  const getJson = async (url: string): Promise<GitHubLookup> => {
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) return { error: { code: "github_checks_timeout", message: "The GitHub lookup exceeded its time limit." } };
    let response: Response;
    try {
      response = await fetcher(url, { method: "GET", headers, redirect: "error", signal: AbortSignal.timeout(remainingMs) });
    } catch {
      return { error: { code: "github_checks_unavailable", message: "Could not retrieve the requested GitHub CI evidence." } };
    }
    if (response.status === 404) return { error: { code: "commit_or_checks_not_found", message: "GitHub could not find the public repository, reference, or CI evidence." } };
    if (response.status === 401 || response.status === 403 || response.status === 429) return { error: { code: "github_rate_limited", message: "GitHub API access was limited. Retry later or configure a scoped GITHUB_TOKEN." } };
    if (!response.ok) return { error: { code: "github_api_error", message: `GitHub returned HTTP ${response.status} while retrieving CI evidence.` } };
    try {
      const payload: unknown = await response.json();
      return isRecord(payload) ? { payload } : { error: { code: "github_invalid_response", message: "GitHub returned an invalid CI response." } };
    } catch {
      return { error: { code: "github_invalid_response", message: "GitHub returned an invalid CI response." } };
    }
  };

  if (isPullReference) {
    const lookup = await getJson(`https://api.github.com/repos/${repository}/pulls/${pullNumber}`);
    if (lookup.error) return respond("insufficient_evidence", lookup.error.code, lookup.error.message);
    const head = isRecord(lookup.payload?.head) ? lookup.payload.head : {};
    const headSha = typeof head.sha === "string" ? head.sha : "";
    if (!/^[a-fA-F0-9]{7,64}$/.test(headSha)) return respond("insufficient_evidence", "pull_request_head_unavailable", "GitHub returned no valid pull request head commit; CI evidence could not be checked.");
    sha = headSha;
  }

  if (isRunReference) {
    const attemptPath = attemptNumber ? `/attempts/${attemptNumber}` : "";
    const lookup = await getJson(`https://api.github.com/repos/${repository}/actions/runs/${runId}${attemptPath}`);
    if (lookup.error) return respond("insufficient_evidence", lookup.error.code, lookup.error.message);
    const run = lookup.payload ?? {};
    const headSha = typeof run.head_sha === "string" ? run.head_sha : "";
    const status = typeof run.status === "string" ? run.status : "unknown";
    const rawConclusion = typeof run.conclusion === "string" ? run.conclusion.toLowerCase() : "";
    if (headSha && /^[a-fA-F0-9]{7,64}$/.test(headSha)) sha = headSha;
    if (status !== "completed") {
      const pendingCheck: CheckRun = {
        name: typeof run.name === "string" ? run.name : "GitHub Actions workflow run",
        app: { name: "GitHub Actions" }, status, conclusion: "pending",
        ...(typeof run.html_url === "string" ? { html_url: run.html_url } : {})
      };
      return summarizeChecks(repository, sha, [pendingCheck], retrievedAt);
    }
    if (!SUPPORTED_CONCLUSIONS.has(rawConclusion)) {
      const rawState = rawConclusion || "missing";
      return respond("insufficient_evidence", "unsupported_run_conclusion", `GitHub completed this run with unsupported conclusion '${rawState}'. No pass or failure was inferred.`);
    }
    const runCheck: CheckRun = {
      name: typeof run.name === "string" ? run.name : "GitHub Actions workflow run",
      app: { name: "GitHub Actions" }, status: "completed", conclusion: rawConclusion,
      ...(typeof run.html_url === "string" ? { html_url: run.html_url } : {})
    };
    return summarizeChecks(repository, sha, [runCheck], retrievedAt);
  }

  const [checksLookup, statusesLookup] = await Promise.all([
    getJson(`https://api.github.com/repos/${repository}/commits/${sha}/check-runs?per_page=100`),
    getJson(`https://api.github.com/repos/${repository}/commits/${sha}/status`)
  ]);
  const checkRuns = Array.isArray(checksLookup.payload?.check_runs) ? checksLookup.payload.check_runs as CheckRun[] : [];
  const statuses = Array.isArray(statusesLookup.payload?.statuses) ? statusesLookup.payload.statuses as CommitStatus[] : [];
  const statusChecks: CheckRun[] = statuses.flatMap((status) => {
    const state = typeof status.state === "string" ? status.state.toLowerCase() : "";
    if (!["success", "failure", "error", "pending"].includes(state)) return [];
    return [{
      name: typeof status.context === "string" && status.context.trim() ? status.context : "GitHub commit status",
      app: { name: "GitHub Commit Status" },
      status: state === "pending" ? "in_progress" : "completed",
      conclusion: state === "error" ? "failure" : state,
      ...(typeof status.target_url === "string" && status.target_url ? { html_url: status.target_url } : {})
    }];
  });
  const allChecks = [...checkRuns, ...statusChecks];
  if (!allChecks.length) {
    const error = checksLookup.error ?? statusesLookup.error;
    if (error) return respond("insufficient_evidence", error.code, error.message);
    return respond("insufficient_evidence", "no_check_runs", "GitHub returned no check runs or commit status contexts for this commit; this is not proof that the patch builds or passes tests.");
  }
  return summarizeChecks(repository, sha, allChecks, retrievedAt);
}

function summarizeChecks(repository: string, sha: string, runs: CheckRun[], retrievedAt: string): VerityResponse<Answer> {
  const checks = runs.map(run => ({
    name: typeof run.name === "string" ? run.name : "unnamed check",
    app: typeof run.app?.name === "string" ? run.app.name : "unknown CI app",
    status: typeof run.status === "string" ? run.status : "unknown",
    conclusion: typeof run.conclusion === "string" ? run.conclusion : "pending",
    ...(typeof run.html_url === "string" ? { url: run.html_url } : {})
  }));
  const successful = checks.filter(c => c.status === "completed" && c.conclusion === "success").length;
  const inconclusive = checks.filter(c => c.status === "completed" && ["neutral", "skipped"].includes(c.conclusion)).length;
  const failed = checks.filter(c => c.status === "completed" && !["success", "neutral", "skipped"].includes(c.conclusion)).length;
  const pending = checks.length - successful - inconclusive - failed;
  const conclusion: Answer["conclusion"] = pending ? "pending" : failed ? "failure" : inconclusive ? "inconclusive" : "success";
  const answer: Answer = { repository, commit_sha: sha, total_checks: checks.length, successful, failed, pending, conclusion, checks };
  const evidence: VerityEvidence[] = checks.filter(c => c.url).map(c => ({
    source_id: `${c.app === "GitHub Commit Status" ? "github-commit-status" : "github-check-run"}:${repository}:${sha}:${c.name}`,
    source_type: c.app === "GitHub Commit Status" ? "github-commit-status" : "github-check-run",
    title: `${c.app}: ${c.name} — ${c.conclusion}`,
    url: c.url!,
    excerpt: `status=${c.status}; conclusion=${c.conclusion}`,
    retrieved_at: retrievedAt,
    metadata: { status: c.status, conclusion: c.conclusion }
  }));
  const verdict = pending ? "uncertain" : inconclusive ? "insufficient_evidence" : "confirmed";
  return {
    intent: "CODE_PATCH_VERIFY", verdict, confidence: pending ? 0.7 : failed ? 0.95 : inconclusive ? 0 : 0.9,
    answer, evidence,
    uncertainty: inconclusive
      ? [{ code: "checks_did_not_all_succeed", message: "At least one completed GitHub check was neutral or skipped. Those outcomes do not establish that all checks passed." }]
      : [{
          code: "ci_checks_not_full_semantic_proof",
          message: "This verifies reported GitHub check runs for the specified commit. It does not run code itself, guarantee checks cover all risks, or independently prove that a named defect is fixed; inspect the workflow definitions and test coverage."
        }],
    retrieved_at: retrievedAt
  };
}
