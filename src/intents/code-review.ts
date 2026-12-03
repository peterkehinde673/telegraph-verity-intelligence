import type { VerityEvidence, VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export interface CodeReviewFinding {
  rule_id: string;
  severity: "high" | "medium" | "low";
  line: number;
  message: string;
  recommendation: string;
}

export interface CodeReviewAnswer {
  findings: CodeReviewFinding[];
  files_or_snippets_reviewed: number;
  lines_reviewed: number;
  review_status: "completed" | "unavailable";
  source_kind: "inline" | "diff" | "github_pull_request" | "github_commit" | "unavailable";
  scope: "static-heuristics";
}

export interface CodeReviewOptions {
  now?: () => string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxSourceBytes?: number;
}

type ReviewLine = { text: string; line: number; file?: string };
type GithubTarget = { kind: "github_pull_request" | "github_commit"; apiUrl: string; accept: string };

const MAX_SOURCE_BYTES = 512_000;
const DEFAULT_TIMEOUT_MS = 7_000;
const SEVERITY_ORDER: Record<CodeReviewFinding["severity"], number> = { high: 0, medium: 1, low: 2 };

const RULES: Array<{
  id: string;
  severity: CodeReviewFinding["severity"];
  pattern: RegExp;
  message: string;
  recommendation: string;
}> = [
  {
    id: "possible-hardcoded-secret",
    severity: "high",
    pattern: /(?:api[_-]?key|secret(?:[_-]?(?:key|access[_-]?key))?|password|access[_-]?token|client[_-]?secret|private[_-]?key|authorization)\s*[:=]\s*["'`][^"'`]{8,}["'`]/i,
    message: "Possible hard-coded credential or secret.",
    recommendation: "Move secrets to a secret manager or environment variable and rotate any exposed credential."
  },
  {
    id: "dynamic-code-execution",
    severity: "high",
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    message: "Dynamic code execution can execute untrusted input.",
    recommendation: "Avoid eval and dynamic Function construction; use explicit parsing or allow-listed operations."
  },
  {
    id: "sql-string-concatenation",
    severity: "high",
    pattern: /(?:SELECT|INSERT|UPDATE|DELETE|WHERE)\b[^;]*(?:\$\{|\+\s*[a-z_$]|\bformat\s*\()/i,
    message: "Possible SQL statement built with string interpolation or concatenation.",
    recommendation: "Use parameterized queries and bind user-supplied values separately."
  },
  {
    id: "shell-command-interpolation",
    severity: "high",
    pattern: /\b(?:exec|execSync|execFile|spawn|system)\s*\([^\n]*(?:\$\{|\+\s*[a-z_$]|request\.(?:body|query|params))/i,
    message: "A shell or process invocation may include dynamically supplied input.",
    recommendation: "Avoid shell command construction; use a fixed executable with validated argument arrays and strict allow-lists."
  },
  {
    id: "request-derived-ssrf-target",
    severity: "high",
    pattern: /\b(?:fetch|axios\.(?:get|post|put|delete)|got|request)\s*\(\s*(?:req|request)\.(?:body|query|params)\b/i,
    message: "A network request target appears to come directly from caller-controlled input, which can enable server-side request forgery.",
    recommendation: "Resolve destinations through an allow-list, reject private and link-local addresses after DNS resolution, and revalidate each redirect."
  },
  {
    id: "request-derived-file-path",
    severity: "high",
    pattern: /\b(?:readFile|readFileSync|writeFile|writeFileSync|createReadStream|createWriteStream|sendFile)\s*\([^\n]*(?:req|request)\.(?:body|query|params)/i,
    message: "A file path appears to include caller-controlled input and may permit path traversal.",
    recommendation: "Resolve paths under a fixed base directory, canonicalize them, and verify the final path remains within that directory."
  },
  {
    id: "unvalidated-open-redirect",
    severity: "medium",
    pattern: /\b(?:res|response)\.redirect\s*\(\s*(?:req|request)\.(?:body|query|params)/i,
    message: "A redirect destination appears to come directly from caller-controlled input.",
    recommendation: "Use relative paths or validate redirect destinations against an explicit trusted-origin allow-list."
  },
  {
    id: "insecure-cookie-flags",
    severity: "medium",
    pattern: /\b(?:httpOnly|secure)\s*:\s*false\b/i,
    message: "A cookie security flag is explicitly disabled.",
    recommendation: "Enable HttpOnly and Secure for session cookies, and use an appropriate SameSite policy."
  },
  {
    id: "jwt-unverified-decode",
    severity: "high",
    pattern: /\b(?:jwt|jsonwebtoken)\.decode\s*\(/i,
    message: "A JWT is decoded without cryptographic signature verification in this call.",
    recommendation: "Use signature verification with an explicit algorithm allow-list and validate issuer, audience, expiry, and relevant claims before trusting token data."
  },
  {
    id: "jwt-none-algorithm",
    severity: "high",
    pattern: /\balgorithms\s*:\s*\[\s*["']none["']/i,
    message: "The JWT verifier appears to allow the unsigned `none` algorithm.",
    recommendation: "Remove `none` and allow only the specific signature algorithms required by the trusted issuer."
  },
  {
    id: "credential-logging",
    severity: "high",
    pattern: /\bconsole\.(?:log|info|debug|warn|error)\s*\([^\n]*(?:password|secret|api[_-]?key|access[_-]?token|authorization)/i,
    message: "A log statement may expose credentials or authentication material.",
    recommendation: "Remove sensitive values from logs and apply structured redaction before sending diagnostic data to a logging service."
  },
  {
    id: "dangerous-yaml-load",
    severity: "high",
    pattern: /\byaml\.load\s*\(/i,
    message: "YAML is loaded through a potentially unsafe deserialization API.",
    recommendation: "Use a safe parser mode and restrict supported tags and object construction for untrusted YAML."
  },
  {
    id: "nosql-operator-from-input",
    severity: "high",
    pattern: /\b(?:find|findOne|updateOne|deleteOne)\s*\(\s*\{[^\n]*(?:req|request)\.(?:body|query|params)/i,
    message: "A database filter appears to include an unvalidated request object, which may permit NoSQL operator injection.",
    recommendation: "Build filters from validated scalar fields and reject operator-shaped user values before querying."
  },
  {
    id: "template-render-untrusted-html",
    severity: "high",
    pattern: /\b(?:dangerouslySetInnerHTML|v-html)\b/,
    message: "A framework escape hatch inserts HTML without normal output escaping.",
    recommendation: "Avoid raw HTML rendering for untrusted content; sanitize with a vetted allow-list sanitizer when HTML is required."
  },
  {
    id: "weak-password-hash",
    severity: "high",
    pattern: /(?:createHash\s*\(\s*["'](?:md5|sha1)["']\s*\)|\b(?:md5|sha1)\s*\()[^\n]*(?:password|credential)/i,
    message: "A fast legacy hash appears to be used for password or credential material.",
    recommendation: "Use a password-hashing function designed for this purpose, such as Argon2id, scrypt, or bcrypt with an appropriate cost."
  },
  {
    id: "unrestricted-cors-origin",
    severity: "medium",
    pattern: /\b(?:Access-Control-Allow-Origin|origin)\s*[:=]\s*["']\*["']/i,
    message: "The configuration allows requests from every origin; this may expose browser-accessible APIs to untrusted sites.",
    recommendation: "Restrict allowed origins to the specific sites that need access, especially when credentials are enabled."
  },
  {
    id: "dom-html-injection",
    severity: "high",
    pattern: /\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(/,
    message: "HTML is inserted through a DOM sink that can enable cross-site scripting when content is untrusted.",
    recommendation: "Use textContent or a vetted HTML sanitizer, and do not pass untrusted content to HTML sinks."
  },
  {
    id: "tls-verification-disabled",
    severity: "high",
    pattern: /\brejectUnauthorized\s*:\s*false\b|\bverify\s*=\s*false\b/i,
    message: "TLS certificate verification appears to be disabled.",
    recommendation: "Keep certificate verification enabled and configure the trusted CA chain correctly."
  },
  {
    id: "weak-random-for-secret",
    severity: "medium",
    pattern: /(?:token|secret|password|nonce|api[_-]?key)\s*[:=][^\n]*\bMath\.random\s*\(/i,
    message: "A security-sensitive value may be generated with a non-cryptographic random source.",
    recommendation: "Use a cryptographically secure random number generator for tokens, secrets, and nonces."
  },
  {
    id: "unsafe-yaml-load",
    severity: "high",
    pattern: /\byaml\.load\s*\(/i,
    message: "YAML is loaded with a potentially unsafe deserialization API.",
    recommendation: "Use the parser's safe-loading API or explicitly restrict supported tags and types."
  },
  {
    id: "debug-output",
    severity: "low",
    pattern: /\bconsole\.(?:log|debug|info)\s*\(/,
    message: "Debug output may leak internal details or clutter production logs.",
    recommendation: "Use the application's structured logger and remove unnecessary debug output."
  },
  {
    id: "unfinished-work",
    severity: "low",
    pattern: /\b(?:TODO|FIXME|XXX)\b/,
    message: "Unfinished-work marker found.",
    recommendation: "Resolve the marker or create a tracked issue with an owner and acceptance criteria."
  },
  {
    id: "empty-catch",
    severity: "medium",
    pattern: /catch\s*(?:\([^)]*\))?\s*\{\s*\}/,
    message: "An empty catch block may silently suppress failures.",
    recommendation: "Handle the error explicitly, or document why suppression is safe."
  }
];

function isUrlLike(value: string): boolean {
  return /^https?:\/\//i.test(value) || /^(?:www\.)?github\.com\//i.test(value);
}

function parseGithubTarget(value: string): GithubTarget | undefined {
  let url: URL;
  try {
    url = new URL(/^(?:www\.)?github\.com\//i.test(value) ? `https://${value}` : value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com" || url.port || url.username || url.password) return undefined;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 4 || !/^[\w.-]+$/.test(parts[0]!) || !/^[\w.-]+$/.test(parts[1]!)) return undefined;
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  if (!repo || url.search || url.hash) return undefined;
  if (parts[2] === "pull" && parts.length === 4 && /^\d+$/.test(parts[3]!)) {
    return {
      kind: "github_pull_request",
      apiUrl: `https://api.github.com/repos/${owner}/${repo}/pulls/${parts[3]}`,
      accept: "application/vnd.github.diff"
    };
  }
  if (parts[2] === "commit" && parts.length === 4 && /^[0-9a-f]{7,40}$/i.test(parts[3]!)) {
    return {
      kind: "github_commit",
      apiUrl: `https://api.github.com/repos/${owner}/${repo}/commits/${parts[3]}`,
      accept: "application/vnd.github.patch"
    };
  }
  return undefined;
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<string | undefined> {
  const advertisedLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(advertisedLength) && advertisedLength > maxBytes) return undefined;
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(joined);
}

async function fetchGithubDiff(
  target: GithubTarget,
  options: CodeReviewOptions
): Promise<string | undefined> {
  try {
    const response = await (options.fetcher ?? fetch)(target.apiUrl, {
      method: "GET",
      headers: {
        accept: target.accept,
        "user-agent": "Telegraph-Verity-Intelligence-Code-Review",
        "x-github-api-version": "2026-03-10"
      },
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    });
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const body = await readBoundedBody(response, options.maxSourceBytes ?? MAX_SOURCE_BYTES);
    return body?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function parseDiff(source: string): ReviewLine[] | undefined {
  if (!/^diff --git |^@@ -\d/m.test(source)) return undefined;
  const result: ReviewLine[] = [];
  let currentFile: string | undefined;
  let newLine = 0;
  let inHunk = false;
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      currentFile = undefined;
      inHunk = false;
      continue;
    }
    if (!inHunk && line.startsWith("+++ ")) {
      const path = line.slice(4).trim();
      currentFile = path === "/dev/null" ? undefined : path.replace(/^b\//, "");
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || line.startsWith("\\")) continue;
    if (line.startsWith("+")) {
      result.push({ text: line.slice(1), line: newLine, ...(currentFile ? { file: currentFile } : {}) });
      newLine++;
    } else if (line.startsWith(" ")) {
      newLine++;
    }
  }
  return result;
}

function redactSensitiveLiteral(line: string): string {
  return line.replace(
    /((?:api[_-]?key|secret(?:[_-]?(?:key|access[_-]?key))?|password|access[_-]?token|client[_-]?secret|private[_-]?key|authorization)\s*[:=]\s*)(["'`])[^"'`]*\2/ig,
    "$1$2[REDACTED]$2"
  ).slice(0, 500);
}

function unavailableResponse(retrievedAt: string, code: string, message: string): VerityResponse<CodeReviewAnswer> {
  return {
    intent: "CODE_REVIEW",
    verdict: "uncertain",
    confidence: 0,
    answer: {
      findings: [], files_or_snippets_reviewed: 0, lines_reviewed: 0,
      review_status: "unavailable", source_kind: "unavailable", scope: "static-heuristics"
    },
    evidence: [],
    uncertainty: [{ code, message }],
    retrieved_at: retrievedAt
  };
}

export async function reviewCode(
  source: string,
  options: CodeReviewOptions = {}
): Promise<VerityResponse<CodeReviewAnswer>> {
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const normalized = source.trim();
  if (!normalized) {
    return {
      ...unavailableResponse(retrievedAt, "empty_code", "Provide source code, a diff, or a supported public GitHub pull request or commit link."),
      verdict: "rejected",
      confidence: 1
    };
  }

  let reviewSource = normalized;
  let sourceKind: CodeReviewAnswer["source_kind"] = "inline";
  if (isUrlLike(normalized)) {
    const target = parseGithubTarget(normalized);
    if (!target) return unavailableResponse(retrievedAt, "unsupported_source_link", "Only public github.com pull request and commit links are supported; no code was reviewed.");
    const fetched = await fetchGithubDiff(target, options);
    if (!fetched) return unavailableResponse(retrievedAt, "source_unavailable", "The public GitHub change could not be retrieved within the supported limits; no code was reviewed.");
    if (!parseDiff(fetched)) return unavailableResponse(retrievedAt, "source_unavailable", "GitHub did not return a readable unified change; no code was reviewed.");
    reviewSource = fetched;
    sourceKind = target.kind;
  }

  const diffLines = parseDiff(reviewSource);
  const lines: ReviewLine[] = diffLines ?? reviewSource.split(/\r?\n/).map((text, index) => ({ text, line: index + 1 }));
  if (diffLines) sourceKind = sourceKind === "github_pull_request" || sourceKind === "github_commit" ? sourceKind : "diff";

  const findings: CodeReviewFinding[] = [];
  const evidence: VerityEvidence[] = [];
  for (const item of lines) {
    for (const rule of RULES) {
      if (!rule.pattern.test(item.text)) continue;
      const finding: CodeReviewFinding = {
        rule_id: rule.id, severity: rule.severity, line: item.line,
        message: rule.message, recommendation: rule.recommendation
      };
      findings.push(finding);
      evidence.push(normalizeEvidence({
        source_id: `code-review:${item.file ? `${item.file}:` : ""}line:${item.line}:${rule.id}`,
        source_type: "static-code-review",
        title: `${item.file ? `${item.file}: ` : ""}Line ${item.line}: ${rule.id}`,
        excerpt: redactSensitiveLiteral(item.text.trim()),
        retrieved_at: retrievedAt,
        metadata: { line: item.line, severity: rule.severity, rule_id: rule.id, ...(item.file ? { file: item.file } : {}) }
      }));
    }
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.line - b.line || a.rule_id.localeCompare(b.rule_id));
  evidence.sort((a, b) => {
    const left = Number(a.metadata?.line ?? 0);
    const right = Number(b.metadata?.line ?? 0);
    return left - right || String(a.metadata?.rule_id ?? "").localeCompare(String(b.metadata?.rule_id ?? ""));
  });
  const highFindings = findings.filter((finding) => finding.severity === "high").length;
  const mediumFindings = findings.filter((finding) => finding.severity === "medium").length;
  const uniqueFiles = diffLines ? new Set(diffLines.map((line) => line.file).filter(Boolean)).size : 1;
  const reviewedFiles = diffLines && diffLines.length > 0 ? Math.max(1, uniqueFiles) : uniqueFiles;
  const reviewedLines = diffLines ? diffLines.length : lines.length;
  if (diffLines && reviewedLines === 0) {
    return unavailableResponse(retrievedAt, "no_added_lines", "The supplied change contained no added source lines for this static review; no findings were produced and this is not an approval.");
  }

  return {
    intent: "CODE_REVIEW",
    verdict: highFindings > 0 ? "likely" : "uncertain",
    confidence: findings.length === 0 ? 0.55 : Math.min(0.9, 0.65 + findings.length * 0.05),
    answer: {
      findings,
      files_or_snippets_reviewed: reviewedFiles || (diffLines ? 0 : 1),
      lines_reviewed: reviewedLines,
      review_status: "completed",
      source_kind: sourceKind,
      scope: "static-heuristics"
    },
    evidence,
    uncertainty: [
      {
        code: "static_review_only",
        message: "This is a bounded heuristic review, not a full semantic security audit. Findings may be false positives, and absence of findings does not prove the code is safe."
      },
      ...(mediumFindings > 0 ? [{ code: "manual_validation_needed", message: "Review medium-severity findings in context before taking action." }] : [])
    ],
    retrieved_at: retrievedAt
  };
}
