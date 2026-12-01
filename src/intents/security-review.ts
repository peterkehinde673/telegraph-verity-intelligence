import type { VerityEvidence, VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";

export interface SecurityReviewFinding {
  rule_id: string;
  severity: "critical" | "high" | "medium" | "low";
  line: number;
  message: string;
  recommendation: string;
}

export interface SecurityReviewAnswer {
  findings: SecurityReviewFinding[];
  lines_reviewed: number;
  scope: "static-security-heuristics" | "package-version-lookup" | "site-header-snapshot" | "combined";
  dependency_scan_performed: boolean;
  package_lookup?: {
    status: "matched" | "no_matches" | "unavailable";
    package?: { name: string; version: string; ecosystem: "npm" | "PyPI" | "RubyGems" };
    advisory_ids: string[];
    advisory_count: number;
    highest_severity: "critical" | "high" | "medium" | "low" | "unknown";
    source: "OSV";
    retrieved_at: string;
  };
  site_lookup?: {
    status: "observed" | "unavailable";
    url: string;
    http_status?: number;
    tls_valid?: boolean;
    content_type?: string;
    retrieved_at: string;
  };
}

export interface SecurityReviewOptions {
  now?: () => string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  siteProbe?: (url: string) => Promise<SecuritySiteObservation>;
}

export interface SecuritySiteObservation {
  status: "observed" | "unavailable";
  url: string;
  http_status?: number;
  tls_valid?: boolean;
  headers?: Record<string, string>;
}

interface PackageVersionTarget {
  name: string;
  version: string;
  ecosystem: "npm" | "PyPI" | "RubyGems";
}

interface OsvVulnerability {
  id?: unknown;
  database_specific?: unknown;
  severity?: unknown;
}

const OSV_QUERY_URL = "https://api.osv.dev/v1/query";
const PACKAGE_VERSION_PATTERN = "v?\\d+(?:\\.\\d+){1,3}(?:[-+][0-9A-Za-z.-]+)?";
const SEVERITY_RANK = { critical: 4, high: 3, medium: 2, low: 1, unknown: 0 } as const;

function siteUrl(target: string): URL | null {
  const value = target.trim();
  if (!value || /\s/.test(value)) return null;
  const candidate = /^https?:\/\//i.test(value)
    ? value
    : /^www\./i.test(value) || /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(value)
      ? `https://${value}`
      : "";
  if (!candidate) return null;
  try {
    const url = new URL(candidate);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.hash) return null;
    if (isIP(url.hostname) !== 0 || !url.hostname.includes(".")) return null;
    const expectedPort = url.protocol === "https:" ? "443" : "80";
    if (url.port && url.port !== expectedPort) return null;
    return url;
  } catch {
    return null;
  }
}

function isPublicIpv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 0 || b === 88 || b === 168)) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

async function probePublicSite(url: string, timeoutMs: number): Promise<SecuritySiteObservation> {
  const parsed = siteUrl(url);
  if (!parsed) return { status: "unavailable", url };

  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      lookup(parsed.hostname, { all: true, family: 4, verbatim: true }),
      new Promise<never>((_, reject) => {
        dnsTimer = setTimeout(() => reject(new Error("DNS lookup timed out")), timeoutMs);
      })
    ]);
    if (!records.length || records.some(record => !isPublicIpv4(record.address))) {
      return { status: "unavailable", url: parsed.toString() };
    }
    const address = records[0]?.address;
    if (!address) return { status: "unavailable", url: parsed.toString() };

    const port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    const requestOptions = {
      hostname: address,
      port,
      path: `${parsed.pathname}${parsed.search}` || "/",
      method: "GET",
      headers: { host: parsed.host, range: "bytes=0-0", "user-agent": "Telegraph-Verity-Security-Review/1.0" },
      ...(parsed.protocol === "https:"
        ? {
            servername: parsed.hostname,
            checkServerIdentity: (_hostname: string, certificate: Parameters<typeof checkServerIdentity>[1]) =>
              checkServerIdentity(parsed.hostname, certificate)
          }
        : {})
    };

    const response = await new Promise<{ status: number; headers: Record<string, string> }>((resolve, reject) => {
      let settled = false;
      const request = (parsed.protocol === "https:" ? httpsRequest : httpRequest)(requestOptions, incoming => {
        const headers: Record<string, string> = {};
        for (const name of ["content-security-policy", "strict-transport-security", "x-content-type-options", "x-frame-options", "referrer-policy", "content-type", "server", "x-powered-by"]) {
          const value = incoming.headers[name];
          if (typeof value === "string") headers[name] = value.slice(0, 500);
        }
        settled = true;
        incoming.destroy();
        resolve({ status: incoming.statusCode ?? 0, headers });
      });
      const timer = setTimeout(() => request.destroy(new Error("Site request timed out")), timeoutMs);
      request.once("error", error => {
        clearTimeout(timer);
        if (!settled) reject(error);
      });
      request.once("close", () => clearTimeout(timer));
      request.end();
    });
    return {
      status: "observed",
      url: parsed.toString(),
      http_status: response.status,
      tls_valid: parsed.protocol === "https:",
      headers: response.headers
    };
  } catch {
    return { status: "unavailable", url: parsed.toString() };
  } finally {
    if (dnsTimer) clearTimeout(dnsTimer);
  }
}

function siteFindings(observation: SecuritySiteObservation, retrievedAt: string): {
  findings: SecurityReviewFinding[];
  evidence: VerityEvidence[];
} {
  if (observation.status !== "observed") return { findings: [], evidence: [] };
  const headers = observation.headers ?? {};
  const findings: SecurityReviewFinding[] = [];
  const add = (ruleId: string, severity: SecurityReviewFinding["severity"], message: string, recommendation: string) => {
    findings.push({ rule_id: ruleId, severity, line: 0, message, recommendation });
  };
  if (!observation.url.startsWith("https://")) {
    add("site-cleartext-http", "high", "The site was observed over HTTP without transport encryption.", "Serve the site over HTTPS and redirect HTTP requests to the HTTPS origin.");
  } else {
    if (!headers["strict-transport-security"]) {
      add("site-missing-hsts", "medium", "The HTTPS response did not include a Strict-Transport-Security header.", "Consider a correctly scoped HSTS policy after confirming all subdomains support HTTPS.");
    }
  }
  const htmlResponse = /^(?:text\/html|application\/xhtml\+xml)\b/i.test(headers["content-type"] ?? "");
  if (htmlResponse && !headers["content-security-policy"]) {
    add("site-missing-csp", "medium", "The HTML response did not include a Content-Security-Policy header.", "Review whether the site can deploy a restrictive Content-Security-Policy for its content.");
  }
  if (!/^nosniff\b/i.test(headers["x-content-type-options"] ?? "")) {
    add("site-missing-nosniff", "low", "The response did not set X-Content-Type-Options: nosniff.", "Set X-Content-Type-Options to nosniff where compatible with the site.");
  }
  const cspHasFrameAncestors = /(?:^|;)\s*frame-ancestors\s+/i.test(headers["content-security-policy"] ?? "");
  if (htmlResponse && !headers["x-frame-options"] && !cspHasFrameAncestors) {
    add("site-missing-framing-control", "medium", "No X-Frame-Options or CSP frame-ancestors directive was observed for the HTML response.", "Set an appropriate framing policy to reduce clickjacking exposure.");
  }
  if (headers["x-powered-by"]) {
    add("site-discloses-platform-header", "low", "The response exposes an X-Powered-By platform header.", "Remove the header if it is not needed; this is an information-disclosure observation, not proof of a vulnerability.");
  }
  const excerpt = `HTTP ${observation.http_status ?? "unknown"}; TLS ${observation.tls_valid ? "valid" : "not used"}; observed headers: ${Object.keys(headers).sort().join(", ") || "none of the checked headers"}.`;
  const evidence = [normalizeEvidence({
    source_id: `site-security-snapshot:${observation.url}`,
    source_type: "site-security-header-snapshot",
    title: `HTTP/TLS security-header snapshot for ${observation.url}`,
    url: observation.url,
    excerpt,
    retrieved_at: retrievedAt,
    metadata: {
      http_status: observation.http_status ?? "unknown",
      tls_valid: observation.tls_valid === undefined ? "unknown" : String(observation.tls_valid),
      observed_headers: Object.keys(headers).sort().join(",")
    }
  })];
  return { findings, evidence };
}

function parsePackageVersionTarget(target: string): PackageVersionTarget | null {
  const purl = target.match(/\bpkg:(npm|pypi|gem)\/((?:%40|@)[^/]+\/)?([^@/\s?#]+)@([^\s?#]+)/i);
  if (purl) {
    const rawEcosystem = purl[1];
    const name = purl[3];
    const version = purl[4];
    if (!rawEcosystem || !name || !version) return null;
    const normalizedEcosystem = rawEcosystem.toLowerCase();
    const ecosystem = normalizedEcosystem === "npm" ? "npm" : normalizedEcosystem === "gem" ? "RubyGems" : "PyPI";
    const scope = (purl[2] ?? "").replace(/^%40/i, "@");
    return { name: `${scope}${name}`, version, ecosystem };
  }

  const ecosystemMatches = [...target.matchAll(/\b(npm|node(?:\.js)?|pypi|pip|python|rubygems|gem)\b/gi)]
    .map(match => {
      const value = match[1] ?? "";
      return /^(?:npm|node)/i.test(value) ? "npm" : /^(?:rubygems|gem)$/i.test(value) ? "RubyGems" : "PyPI";
    });
  const ecosystems = [...new Set(ecosystemMatches)];
  if (ecosystems.length !== 1) return null;
  const ecosystem = ecosystems[0];
  if (!ecosystem) return null;

  const pairPattern = new RegExp(
    `(?:^|[^A-Za-z0-9_.-])(?<name>@[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+|[A-Za-z0-9_.-]+)(?:@|\\s+(?:version\\s*)?)(?<version>${PACKAGE_VERSION_PATTERN})(?=$|[^A-Za-z0-9.+-])`,
    "gi"
  );
  const pairs = [...target.matchAll(pairPattern)]
    .map(match => ({ name: match.groups?.name ?? "", version: match.groups?.version ?? "" }))
    .filter(({ name }) => !/^(?:package|dependency|version|npm|pypi|python|pip|rubygems|gem)$/i.test(name));
  const unique = [...new Map(pairs.map(pair => [`${pair.name.toLowerCase()}@${pair.version}`, pair])).values()];
  if (unique.length !== 1) return null;
  const exactPair = unique[0];
  if (!exactPair) return null;

  return { ...exactPair, ecosystem };
}

function osvSeverity(vulnerability: OsvVulnerability): "critical" | "high" | "medium" | "low" | "unknown" {
  const databaseSpecific = vulnerability.database_specific && typeof vulnerability.database_specific === "object"
    ? vulnerability.database_specific as Record<string, unknown>
    : {};
  const labels: unknown[] = [databaseSpecific.severity];
  if (Array.isArray(vulnerability.severity)) {
    for (const item of vulnerability.severity) {
      if (item && typeof item === "object") labels.push((item as Record<string, unknown>).score);
    }
  }
  for (const label of labels) {
    if (typeof label !== "string") continue;
    const normalized = label.trim().toLowerCase();
    if (/\bcritical\b/.test(normalized)) return "critical";
    if (/\bhigh\b/.test(normalized)) return "high";
    if (/\b(?:moderate|medium)\b/.test(normalized)) return "medium";
    if (/\blow\b/.test(normalized)) return "low";
    const numeric = normalized.match(/^(10(?:\.0)?|[0-9](?:\.[0-9])?)$/);
    if (numeric) {
      const score = Number(numeric[1]);
      if (score >= 9) return "critical";
      if (score >= 7) return "high";
      if (score >= 4) return "medium";
      if (score > 0) return "low";
    }
  }
  return "unknown";
}

async function queryOsvPackage(
  target: PackageVersionTarget,
  options: SecurityReviewOptions,
  retrievedAt: string
): Promise<NonNullable<SecurityReviewAnswer["package_lookup"]>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 4_000);
  try {
    const response = await (options.fetch ?? fetch)(OSV_QUERY_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ package: { name: target.name, ecosystem: target.ecosystem }, version: target.version }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`OSV returned HTTP ${response.status}`);
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("OSV returned an invalid response");
    const rawVulnerabilities = (payload as Record<string, unknown>).vulns;
    if (rawVulnerabilities !== undefined && !Array.isArray(rawVulnerabilities)) throw new Error("OSV returned invalid vulnerability data");
    const vulnerabilities = (rawVulnerabilities ?? []) as OsvVulnerability[];
    if (vulnerabilities.some(vulnerability => !vulnerability || typeof vulnerability !== "object" || typeof vulnerability.id !== "string" || !vulnerability.id.trim())) {
      throw new Error("OSV returned a vulnerability without an identifier");
    }
    const ranked = vulnerabilities.map(vulnerability => ({
      id: (vulnerability.id as string).trim(),
      severity: osvSeverity(vulnerability)
    })).sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.id.localeCompare(b.id));
    const advisoryIds = [...new Set(ranked.map(item => item.id))];
    const highestSeverity = ranked.reduce<"critical" | "high" | "medium" | "low" | "unknown">(
      (highest, item) => SEVERITY_RANK[item.severity] > SEVERITY_RANK[highest] ? item.severity : highest,
      "unknown"
    );
    return {
      status: advisoryIds.length ? "matched" : "no_matches",
      package: target,
      advisory_ids: advisoryIds.slice(0, 50),
      advisory_count: advisoryIds.length,
      highest_severity: highestSeverity,
      source: "OSV",
      retrieved_at: retrievedAt
    };
  } catch {
    return {
      status: "unavailable",
      package: target,
      advisory_ids: [],
      advisory_count: 0,
      highest_severity: "unknown",
      source: "OSV",
      retrieved_at: retrievedAt
    };
  } finally {
    clearTimeout(timeout);
  }
}

const RULES: Array<{
  id: string;
  severity: SecurityReviewFinding["severity"];
  pattern: RegExp;
  message: string;
  recommendation: string;
}> = [
  {
    id: "possible-hardcoded-secret",
    severity: "critical",
    pattern: /(?:api[_-]?key|client[_-]?secret|password|access[_-]?token|private[_-]?key)\s*[:=]\s*["'`][^"'`\s]{8,}["'`]/i,
    message: "Possible hard-coded secret or credential.",
    recommendation: "Remove the secret from source history, rotate it, and load the replacement from a secret manager."
  },
  {
    id: "command-injection-risk",
    severity: "high",
    pattern: /(?:exec|execSync|spawn|spawnSync)\s*\([^\n]*(?:\+\s*[a-z_$]|\$\{)/i,
    message: "Command execution appears to interpolate a variable into a shell command.",
    recommendation: "Avoid shell interpretation for untrusted data; use argument arrays, strict allow-lists, and safe APIs."
  },
  {
    id: "sql-injection-risk",
    severity: "high",
    pattern: /(?:SELECT|INSERT|UPDATE|DELETE)\b[^\n]*(?:\$\{|\+\s*[a-z_$])/i,
    message: "SQL statement may be constructed using string interpolation or concatenation.",
    recommendation: "Use parameterized queries and bind user-controlled values separately."
  },
  {
    id: "dynamic-code-execution",
    severity: "high",
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    message: "Dynamic code execution can turn untrusted input into executable code.",
    recommendation: "Replace dynamic execution with explicit parsing and allow-listed operations."
  },
  {
    id: "disabled-tls-validation",
    severity: "high",
    pattern: /(?:rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*[=:]\s*["']?0)/i,
    message: "TLS certificate validation appears to be disabled.",
    recommendation: "Enable certificate validation and fix the certificate chain instead of bypassing verification."
  },
  {
    id: "permissive-cors",
    severity: "medium",
    pattern: /(?:Access-Control-Allow-Origin|origin)\s*[:=]\s*["']\*["']/i,
    message: "A permissive CORS wildcard may expose browser-accessible APIs more broadly than intended.",
    recommendation: "Restrict allowed origins to the trusted domains that need access; avoid wildcard origins with credentials."
  },
  {
    id: "weak-hash",
    severity: "medium",
    pattern: /\b(?:md5|sha1)\s*\(/i,
    message: "A legacy hash function appears in use and may be unsuitable for security-sensitive integrity or password use.",
    recommendation: "Use a modern cryptographic hash for integrity checks and a dedicated password-hashing algorithm for passwords."
  },
  {
    id: "insecure-randomness",
    severity: "medium",
    pattern: /Math\.random\s*\(/,
    message: "Non-cryptographic randomness appears in code that may need security-grade randomness.",
    recommendation: "For tokens, secrets, or security-sensitive identifiers, use a cryptographically secure random generator."
  },
  {
    id: "debug-output",
    severity: "low",
    pattern: /\bconsole\.(?:log|debug|info)\s*\(/,
    message: "Debug output may expose internal details in production logs.",
    recommendation: "Use structured logging with appropriate redaction and log levels."
  },
  {
    id: "solidity-tx-origin-authorization",
    severity: "high",
    pattern: /\btx\s*\.\s*origin\b/i,
    message: "Solidity code references tx.origin; using it for authorization can expose users to phishing-style call-chain attacks.",
    recommendation: "Use msg.sender for authorization and review the full call flow."
  },
  {
    id: "solidity-delegatecall",
    severity: "high",
    pattern: /\bdelegatecall\s*\(/i,
    message: "Solidity code uses delegatecall, which executes code in the caller's storage context.",
    recommendation: "Verify the target is trusted and immutable, constrain callable entry points, and review storage-layout compatibility."
  },
  {
    id: "solidity-selfdestruct",
    severity: "high",
    pattern: /\bselfdestruct\s*\(/i,
    message: "Solidity code invokes selfdestruct; its effect and authorization should be reviewed against the target chain's current EVM rules.",
    recommendation: "Remove it if unnecessary and verify strict access control and chain-specific behavior if retained."
  },
  {
    id: "solidity-timestamp-dependence",
    severity: "medium",
    pattern: /\bblock\s*\.\s*timestamp\b/i,
    message: "Solidity logic reads block.timestamp, which can be unsuitable as a precise or adversarially robust source of time.",
    recommendation: "Review whether the operation tolerates timestamp variation and avoid using it as a high-value randomness source."
  }
];

export async function reviewSecurity(
  input: unknown,
  options: SecurityReviewOptions = {}
): Promise<VerityResponse<SecurityReviewAnswer>> {
  const value = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const source = [
    typeof value.code === "string" ? value.code : "",
    typeof value.source_code === "string" ? value.source_code : "",
    typeof value.configuration === "string" ? value.configuration : "",
    typeof value.config === "string" ? value.config : "",
    typeof value.dependencies === "string" ? value.dependencies : ""
  ].filter(Boolean).join("\n");
  const target = typeof value.target === "string" ? value.target.trim() : "";
  const packageTarget = target ? parsePackageVersionTarget(target) : null;
  const parsedSite = target && !packageTarget ? siteUrl(target) : null;
  const sourceTarget = target && !packageTarget && !parsedSite ? target : "";
  const sourceText = source.trim() ? source : sourceTarget;
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const lines = sourceText.trim() ? sourceText.split(/\r?\n/) : [];
  const emptyAnswer: SecurityReviewAnswer = {
    findings: [],
    lines_reviewed: 0,
    scope: "static-security-heuristics",
    dependency_scan_performed: false
  };

  if (!sourceText.trim() && !packageTarget && !parsedSite) {
    return {
      intent: "SECURITY_REVIEW",
      verdict: "rejected",
      confidence: 1,
      answer: emptyAnswer,
      evidence: [],
      uncertainty: [{ code: "security_input_missing", message: "Provide source code or configuration, or an exact package name, ecosystem, and version to review." }],
      retrieved_at: retrievedAt
    };
  }

  const findings: SecurityReviewFinding[] = [];
  const evidence: VerityEvidence[] = [];
  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (!rule.pattern.test(line)) continue;
      findings.push({
        rule_id: rule.id,
        severity: rule.severity,
        line: index + 1,
        message: rule.message,
        recommendation: rule.recommendation
      });
      evidence.push(normalizeEvidence({
        source_id: `security-review:line:${index + 1}:${rule.id}`,
        source_type: "static-security-review",
        title: `Line ${index + 1}: ${rule.id}`,
        excerpt: line.trim().slice(0, 500),
        retrieved_at: retrievedAt,
        metadata: { line: index + 1, severity: rule.severity, rule_id: rule.id }
      }));
    }
  });

  const packageLookup = packageTarget ? await queryOsvPackage(packageTarget, options, retrievedAt) : undefined;
  let siteLookup: SecurityReviewAnswer["site_lookup"];
  let siteEvidence: VerityEvidence[] = [];
  if (parsedSite) {
    let observation: SecuritySiteObservation;
    try {
      observation = await (options.siteProbe ?? (url => probePublicSite(url, options.timeoutMs ?? 4_000)))(parsedSite.toString());
    } catch {
      observation = { status: "unavailable", url: parsedSite.toString() };
    }
    siteLookup = {
      status: observation.status,
      url: observation.url,
      ...(observation.http_status !== undefined ? { http_status: observation.http_status } : {}),
      ...(observation.tls_valid !== undefined ? { tls_valid: observation.tls_valid } : {}),
      ...(observation.headers?.["content-type"] ? { content_type: observation.headers["content-type"].slice(0, 200) } : {}),
      retrieved_at: retrievedAt
    };
    const observed = siteFindings(observation, retrievedAt);
    findings.push(...observed.findings);
    siteEvidence = observed.evidence;
  }
  const lookupUncertain = packageLookup?.status === "unavailable";
  const dependencyVulnerabilitiesFound = (packageLookup?.advisory_count ?? 0) > 0;
  if (packageLookup?.status === "matched") {
    for (const advisoryId of packageLookup.advisory_ids) {
      evidence.push(normalizeEvidence({
        source_id: `osv:${advisoryId}`,
        source_type: "vulnerability-database",
        title: `OSV advisory ${advisoryId}`,
        url: `https://osv.dev/vulnerability/${encodeURIComponent(advisoryId)}`,
        retrieved_at: retrievedAt
      }));
    }
  }
  const criticalOrHigh = findings.some(item => item.severity === "critical" || item.severity === "high");
  const medium = findings.some(item => item.severity === "medium");
  return {
    intent: "SECURITY_REVIEW",
    verdict: criticalOrHigh || packageLookup?.highest_severity === "critical" || packageLookup?.highest_severity === "high"
      ? "likely"
      : "uncertain",
    confidence: lookupUncertain || siteLookup?.status === "unavailable" ? 0 : findings.length || dependencyVulnerabilitiesFound
      ? Math.min(0.92, 0.65 + (findings.length + (packageLookup?.advisory_count ?? 0)) * 0.04)
      : 0.55,
    answer: {
      findings,
      lines_reviewed: lines.length,
      scope: siteLookup
        ? (sourceText.trim() || packageLookup ? "combined" : "site-header-snapshot")
        : packageLookup
          ? (sourceText.trim() ? "combined" : "package-version-lookup")
          : "static-security-heuristics",
      dependency_scan_performed: packageLookup?.status === "matched" || packageLookup?.status === "no_matches",
      ...(packageLookup ? { package_lookup: packageLookup } : {}),
      ...(siteLookup ? { site_lookup: siteLookup } : {})
    },
    evidence: [...evidence, ...siteEvidence],
    uncertainty: [
      ...(sourceText.trim() ? [{
        code: "static_security_review_only",
        message: "This is a bounded static heuristic scan, not a full security audit. Findings require manual validation, and no findings do not prove the system is secure."
      }] : []),
      ...(sourceText.trim() && !packageLookup ? [{
        code: "dependency_scan_not_performed",
        message: "Dependency vulnerability feeds were not queried because the request did not identify an exact package and version."
      }] : []),
      ...(siteLookup?.status === "observed" ? [{
        code: "site_header_snapshot_scope",
        message: "Only the public HTTP/TLS response and selected security headers were inspected. Redirects were not followed; repository source, authenticated pages, dependencies, and application behavior were not reviewed."
      }] : []),
      ...(siteLookup?.status === "unavailable" ? [{
        code: "site_observation_unavailable",
        message: "The public site observation could not be completed. The numeric vulnerability count is not a confirmed zero."
      }] : []),
      ...(siteLookup?.http_status && siteLookup.http_status >= 300 && siteLookup.http_status < 400 ? [{
        code: "site_redirect_not_followed",
        message: "The site returned a redirect; its destination was not requested or assessed."
      }] : []),
      ...(packageLookup?.status === "no_matches" ? [{
        code: "osv_no_matching_advisories",
        message: "OSV returned no known vulnerability records for this exact package version. This is limited to OSV data and does not prove the package or application is secure."
      }] : []),
      ...(lookupUncertain ? [{
        code: "dependency_lookup_unavailable",
        message: "The OSV lookup did not complete. No clean result was inferred."
      }] : []),
      ...(medium ? [{
        code: "manual_context_review",
        message: "Review medium-severity findings in context to distinguish genuine risks from false positives."
      }] : [])
    ],
    retrieved_at: retrievedAt
  };
}
