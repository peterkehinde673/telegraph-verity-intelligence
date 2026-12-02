import { VERITY_INTENTS, type VerityIntent } from "./catalogue.js";
import { TELEGRAPH_CANONICAL_NAME } from "./canonical-name.js";

export type TelegraphCanonicalIntent = (typeof TELEGRAPH_CANONICAL_NAME)[VerityIntent];

const LOCAL_INTENTS = new Set<string>(VERITY_INTENTS);
const CANONICAL_TO_LOCAL = new Map<string, VerityIntent>();

for (const localIntent of VERITY_INTENTS) {
  const canonicalIntent = TELEGRAPH_CANONICAL_NAME[localIntent];
  // Prefer an exact local handler when a canonical name is also in the local
  // catalogue; otherwise use the first explicit legacy alias.
  if (!CANONICAL_TO_LOCAL.has(canonicalIntent) || localIntent === canonicalIntent) {
    CANONICAL_TO_LOCAL.set(canonicalIntent, localIntent);
  }
}

const REQUEST_FIELD_ALIASES: Record<string, Record<string, string>> = {
  RESEARCH_QUERY_GENERAL: { question: "query" },
  SSL_VERIFICATION_CERT: { host: "hostname" },
  DNS_RECORD_LOOKUP_GENERAL: { name: "hostname" },
  CONTENT_EXTRACTION_GENERAL: { content: "source" },
  DEEPFAKE_DETECTION_GENERAL: { media_url: "input" },
  MEDIA_AUTHENTICITY_CHECK_GENERAL: { media_url: "input" },
  IMAGE_VERIFICATION_GENERAL: { image_url: "input" },
  VIDEO_VERIFICATION_GENERAL: { video_url: "input" },
  SECURITY_REVIEW_GENERAL: { target: "code" }
};

type ParamSpec = { name: string; type: "string" | "integer" | "enum"; allowed?: string[]; min?: number; max?: number };
const CANONICAL_REQUEST_PARAMS: Record<string, ParamSpec[]> = {
  FACT_CHECK_GENERAL: [{ name: "claim", type: "string" }],
  RESEARCH_QUERY_GENERAL: [{ name: "question", type: "string" }],
  RESEARCH_SYNTHESIS_GENERAL: [{ name: "question", type: "string" }],
  NEWS_HEADLINES_GENERAL: [{ name: "topic", type: "string" }],
  NEWS_SEARCH_GENERAL: [{ name: "query", type: "string" }],
  WEB_SEARCH_GENERAL: [{ name: "query", type: "string" }],
  TWITTER_SEARCH_GENERAL: [{ name: "query", type: "string" }],
  SENTIMENT_ANALYSIS_GENERAL: [{ name: "text", type: "string" }],
  ONCHAIN_METRIC_VERIFY_GENERAL: [{ name: "address", type: "string" }, { name: "block", type: "integer", min: 0, max: 1_000_000_000_000 }],
  SLA_COMPLIANCE_GENERAL: [{ name: "service", type: "string" }, { name: "period", type: "string" }],
  ACADEMIC_SEARCH_GENERAL: [{ name: "query", type: "string" }],
  CONTENT_EXTRACTION_GENERAL: [{ name: "content", type: "string" }, { name: "fields", type: "string" }],
  CONTENT_VERIFICATION_GENERAL: [{ name: "content", type: "string" }],
  TEXT_AUTHENTICITY_CHECK_GENERAL: [{ name: "text", type: "string" }],
  AI_TEXT_DETECTION_GENERAL: [{ name: "text", type: "string" }],
  DEEPFAKE_DETECTION_GENERAL: [{ name: "media_url", type: "string" }],
  MEDIA_AUTHENTICITY_CHECK_GENERAL: [{ name: "media_url", type: "string" }],
  IMAGE_VERIFICATION_GENERAL: [{ name: "image_url", type: "string" }],
  VIDEO_VERIFICATION_GENERAL: [{ name: "video_url", type: "string" }],
  CONTENT_MODERATION_GENERAL: [{ name: "text", type: "string" }],
  URL_SCAN_VERDICT: [{ name: "url", type: "string" }],
  EMAIL_SECURITY_GENERAL: [{ name: "domain", type: "string" }, { name: "record_type", type: "string" }],
  MALWARE_DETECTION_HASH: [{ name: "indicator", type: "string" }],
  CVE_LOOKUP_CVSS: [{ name: "cve_id", type: "string" }],
  SSL_VERIFICATION_CERT: [{ name: "host", type: "string" }],
  DNS_RECORD_LOOKUP_GENERAL: [{ name: "name", type: "string" }, { name: "record_type", type: "enum", allowed: ["A", "AAAA", "CNAME", "MX", "NS", "TXT", "SOA", "CAA", "SRV", "PTR"] }],
  CODE_REVIEW_GENERAL: [{ name: "code", type: "string" }],
  URL_SAFE_GENERAL: [{ name: "url", type: "string" }],
  THREAT_INTELLIGENCE_INDICATOR: [{ name: "indicator", type: "string" }],
  SECURITY_REVIEW_GENERAL: [{ name: "target", type: "string" }],
  REGRESSION_VERIFY_GENERAL: [{ name: "change", type: "string" }],
  CODE_PATCH_VERIFY_GENERAL: [{ name: "patch", type: "string" }],
  VULNERABILITY_TRIAGE_GENERAL: [{ name: "cve_id", type: "string" }]
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function isTelegraphIntent(value: string): boolean {
  return LOCAL_INTENTS.has(value) || CANONICAL_TO_LOCAL.has(value);
}

export function validateCanonicalInput(canonicalIntent: string, input: unknown): string | null {
  const params = CANONICAL_REQUEST_PARAMS[canonicalIntent];
  // Telegraph has not published typed fields for these three intents.
  if (!params) return null;
  const record = asRecord(input);
  if (!record) return `${canonicalIntent} params must be an object.`;
  for (const param of params) {
    const value = record[param.name];
    if (param.type === "string") {
      if (typeof value !== "string" || !value.trim()) return `${canonicalIntent} requires a non-empty string parameter: ${param.name}.`;
    } else if (param.type === "integer") {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < (param.min ?? -Infinity) || value > (param.max ?? Infinity)) {
        return `${canonicalIntent} requires ${param.name} to be an integer from ${param.min} to ${param.max}.`;
      }
    } else if (typeof value !== "string" || !param.allowed?.includes(value)) {
      return `${canonicalIntent} requires ${param.name} to be one of: ${param.allowed?.join(", ")}.`;
    }
  }
  return null;
}

export function resolveTelegraphIntent(value: string): {
  localIntent: VerityIntent;
  canonicalIntent: TelegraphCanonicalIntent | null;
} | null {
  if (LOCAL_INTENTS.has(value)) {
    return {
      localIntent: value as VerityIntent,
      canonicalIntent: value === TELEGRAPH_CANONICAL_NAME[value as VerityIntent]
        ? value as TelegraphCanonicalIntent
        : null
    };
  }
  const localIntent = CANONICAL_TO_LOCAL.get(value);
  if (!localIntent) return null;
  return { localIntent, canonicalIntent: value as TelegraphCanonicalIntent };
}

export function canonicalInputToLocal(
  canonicalIntent: string,
  input: unknown
): unknown {
  if (canonicalIntent === "URL_SCAN_VERDICT") {
    const record = asRecord(input);
    return record ? { ...record, __canonical_url_verdict: true } : input;
  }
  if (canonicalIntent === "CODE_PATCH_VERIFY_GENERAL") {
    const record = asRecord(input);
    const rawPatch = typeof input === "string" ? input : record?.patch;
    if (typeof rawPatch !== "string") return input;
    const value = rawPatch.trim();
    const embeddedUrl = value.match(/https:\/\/(?:www\.)?github\.com\/[^\s<>"']+/i)?.[0]?.replace(/[),.;]+$/, "");
    const referenceValue = embeddedUrl || value;
    const shorthand = referenceValue.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)@([a-fA-F0-9]{7,64})$/);
    const pullShorthand = referenceValue.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#([1-9]\d*)$/);
    const runShorthand = referenceValue.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/actions\/runs\/([1-9]\d*)(?:\/attempts\/([1-9]\d*))?(?:\?attempt=([1-9]\d*))?$/);
    if (shorthand?.[1] && shorthand[2]) {
      return { repository: shorthand[1], commit_sha: shorthand[2] };
    }
    if (pullShorthand?.[1] && pullShorthand[2]) {
      return { repository: pullShorthand[1], pull_number: pullShorthand[2], patch_reference: value };
    }
    if (runShorthand?.[1] && runShorthand[2]) {
      return {
        repository: runShorthand[1],
        run_id: runShorthand[2],
        ...(runShorthand[3] || runShorthand[4] ? { attempt_number: runShorthand[3] ?? runShorthand[4] } : {}),
        patch_reference: value
      };
    }
    if (/^https:\/\//i.test(referenceValue)) {
      try {
        const url = new URL(referenceValue);
        if (!(["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) || url.username || url.password) {
          return { patch: value };
        }
        const segments = url.pathname.split("/").filter(Boolean);
        const owner = segments[0];
        const repo = segments[1]?.replace(/\.git$/i, "");
        if (!owner || !repo || !/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
          return { patch: value };
        }
        const repository = `${owner}/${repo}`;
        if (segments[2] === "commit" && /^[a-fA-F0-9]{7,64}$/.test(segments[3] ?? "") && segments.length === 4) {
          return { repository, commit_sha: segments[3] };
        }
        if (segments[2] === "pull" && /^[1-9]\d*$/.test(segments[3] ?? "")) {
          return { repository, pull_number: segments[3], patch_reference: value };
        }
        if (segments[2] === "actions" && segments[3] === "runs" && /^[1-9]\d*$/.test(segments[4] ?? "")) {
          const attemptIndex = segments[5] === "attempts" ? 6 : -1;
          const pathAttempt = attemptIndex >= 0 ? segments[attemptIndex] : undefined;
          const queryAttempt = url.searchParams.get("attempt") ?? undefined;
          if (queryAttempt && !/^[1-9]\d*$/.test(queryAttempt)) return { patch: value };
          if (pathAttempt && queryAttempt && pathAttempt !== queryAttempt) return { patch: value };
          const attempt = pathAttempt ?? queryAttempt;
          if (attemptIndex >= 0 && !/^[1-9]\d*$/.test(attempt ?? "")) return { patch: value };
          if (segments.length > (attemptIndex >= 0 ? 7 : 5)) return { patch: value };
          return {
            repository,
            run_id: segments[4],
            ...(attempt ? { attempt_number: attempt } : {}),
            patch_reference: value
          };
        }
      } catch {
        // The handler returns a typed validation error for unsupported change references.
      }
    }
    return { patch: value };
  }
  const aliases = REQUEST_FIELD_ALIASES[canonicalIntent];
  if (!aliases) return input;

  const record = asRecord(input);
  if (!record) return input;
  const normalized = { ...record };
  if (canonicalIntent === "SECURITY_REVIEW_GENERAL" && typeof record.target === "string") {
    const target = record.target.trim();
    const looksLikeRemoteTarget = /^(?:https?:\/\/|www\.)/i.test(target) ||
      (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(target) && !/[{}();=<>\n]/.test(target));
    const looksLikeSourceText = /[{}();=<>\n]|\b(?:function|const|let|var|import|export|SELECT|INSERT|UPDATE|DELETE)\b/i.test(target);
    if (looksLikeRemoteTarget || !looksLikeSourceText) return normalized;
  }
  for (const [canonicalField, localField] of Object.entries(aliases)) {
    if (!Object.hasOwn(normalized, localField) && Object.hasOwn(normalized, canonicalField)) {
      normalized[localField] = normalized[canonicalField];
    }
  }
  return normalized;
}
