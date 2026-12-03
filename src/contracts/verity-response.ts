import type { VerityIntent } from "../intents/catalogue.js";
import { VERITY_INTENTS } from "../intents/catalogue.js";
import { TELEGRAPH_CANONICAL_NAME } from "../intents/canonical-name.js";

const CANONICAL_INTENTS = new Set<string>(Object.values(TELEGRAPH_CANONICAL_NAME));

export type VerityVerdict =
  | "confirmed"
  | "likely"
  | "uncertain"
  | "not_found"
  | "insufficient_evidence"
  | "rejected";

export interface VerityEvidence {
  source_id: string;
  source_type: string;
  title?: string;
  url?: string;
  excerpt?: string;
  retrieved_at: string;
  published_at?: string;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface VerityUncertainty {
  code: string;
  message: string;
}

export interface VerityResponse<TAnswer = unknown> {
  intent: VerityIntent | (typeof TELEGRAPH_CANONICAL_NAME)[VerityIntent];
  verdict: VerityVerdict;
  confidence: number;
  answer: TAnswer;
  evidence: VerityEvidence[];
  uncertainty: VerityUncertainty[];
  retrieved_at: string;
  /** Canonical successful result fields are mirrored at top level for Telegraph's parser. */
  malicious?: boolean;
  safe?: boolean;
  certificate_valid?: boolean;
  has_record?: boolean;
  cvss_score?: number;
  cvss_base_score?: number;
  sentiment?: "Positive" | "Negative" | "Neutral" | "Mixed";
  score?: number;
  reason?: string;
  details?: unknown;
  query?: string;
  topic?: string;
  source_count?: number;
  result_count?: number;
  sources?: string[];
  brief?: string;
  headlines?: unknown[];
  urls?: string[];
  window?: string;
  top_headline?: string;
  posts?: unknown[];
  authors?: string[];
  paper_titles?: string[];
  dois?: string[];
  total_matches?: number;
  claim?: string;
  reasoning?: string;
  canonical_verdict?: string;
  findings?: unknown[];
  issues?: unknown[];
  vulnerability_count?: number;
  summary?: string;
  title?: string;
  content?: string;
  url?: string;
  entities?: unknown[];
  reasons?: string[];
  ai_likelihood?: number;
  cues?: string[];
  flagged?: boolean;
  categories?: string[];
  detections?: number;
  cve_id?: string;
  severity?: "NONE" | "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  description?: string;
  published?: string;
  references?: string[];
  lookup_ok?: boolean;
  passed?: boolean;
  commit?: string;
  pipeline?: string;
  conclusion?: string;
  regression_found?: boolean;
  failing_tests?: string[];
}

const VERDICTS: readonly VerityVerdict[] = [
  "confirmed",
  "likely",
  "uncertain",
  "not_found",
  "insufficient_evidence",
  "rejected"
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isTimestamp(value: unknown): value is string {
  return nonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function validateCanonicalAnswer(intent: string, response: Record<string, unknown>): string[] {
  if (response.verdict === "insufficient_evidence" || response.verdict === "rejected") return [];

  const fields: Record<string, Array<{ name: string; type: "string" | "list" | "integer" | "number" | "boolean" | "enum"; allowed?: string[]; min?: number; max?: number; maxLength?: number; decimals?: number }>> = {
    FACT_CHECK_GENERAL: [
      { name: "claim", type: "string" }, { name: "verdict", type: "enum", allowed: ["True", "Mostly True", "Mixed", "Misleading", "Mostly False", "False", "Unverified"] },
      { name: "reasoning", type: "string" }, { name: "sources", type: "list" }
    ],
    RESEARCH_QUERY_GENERAL: [
      { name: "answer", type: "string" }, { name: "source_count", type: "integer", min: 0, max: 1000 }, { name: "sources", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    RESEARCH_SYNTHESIS_GENERAL: [
      { name: "answer", type: "string" }, { name: "source_count", type: "integer", min: 0, max: 1000 }, { name: "sources", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    NEWS_HEADLINES_GENERAL: [
      { name: "topic", type: "string" }, { name: "headlines", type: "list" }, { name: "urls", type: "list" }, { name: "window", type: "string" }, { name: "top_headline", type: "string" }
    ],
    NEWS_SEARCH_GENERAL: [
      { name: "answer", type: "string" }, { name: "result_count", type: "integer", min: 0, max: 1000 }, { name: "sources", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    WEB_SEARCH_GENERAL: [
      { name: "answer", type: "string" }, { name: "sources", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    TWITTER_SEARCH_GENERAL: [
      { name: "answer", type: "string" }, { name: "posts", type: "list" }, { name: "authors", type: "list" }, { name: "urls", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    SENTIMENT_ANALYSIS_GENERAL: [
      { name: "sentiment", type: "enum", allowed: ["Positive", "Negative", "Neutral", "Mixed"] }, { name: "score", type: "number", min: -1, max: 1, decimals: 6 }, { name: "reason", type: "string" }
    ],
    ONCHAIN_METRIC_VERIFY_GENERAL: [
      { name: "balance_gwei", type: "number", min: 0, max: 100000000000000000000, decimals: 6 }, { name: "address", type: "string" }, { name: "block", type: "string" }, { name: "chain", type: "string" }
    ],
    SLA_COMPLIANCE_GENERAL: [
      { name: "service", type: "string" }, { name: "uptime_pct", type: "number", min: 0, max: 100, decimals: 6 }, { name: "sla_target_pct", type: "number", min: 0, max: 100, decimals: 6 }, { name: "compliant", type: "boolean" }, { name: "period", type: "string" }
    ],
    ACADEMIC_SEARCH_GENERAL: [
      { name: "answer", type: "string" }, { name: "paper_titles", type: "list" }, { name: "dois", type: "list" }, { name: "total_matches", type: "integer", min: 0, max: 100000000 }, { name: "brief", type: "string", maxLength: 80 }
    ],
    CONTENT_EXTRACTION_GENERAL: [
      { name: "title", type: "string" }, { name: "content", type: "string" }, { name: "url", type: "string" }, { name: "entities", type: "list" }, { name: "brief", type: "string", maxLength: 80 }
    ],
    CONTENT_VERIFICATION_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["Verified", "Unverified", "Misleading", "False", "Inconclusive"] }, { name: "confidence", type: "number", min: 0, max: 1 }, { name: "answer", type: "string" }, { name: "evidence", type: "list" }
    ],
    TEXT_AUTHENTICITY_CHECK_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["Authentic", "Likely authentic", "Likely fabricated", "Fabricated", "Unverifiable"] }, { name: "reasons", type: "list" }, { name: "confidence", type: "number", min: 0, max: 1 }
    ],
    AI_TEXT_DETECTION_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["AI-generated", "Likely AI-generated", "Mixed", "Likely human", "Human"] }, { name: "ai_likelihood", type: "number", min: 0, max: 1 }, { name: "cues", type: "list" }
    ],
    DEEPFAKE_DETECTION_GENERAL: [], MEDIA_AUTHENTICITY_CHECK_GENERAL: [], IMAGE_VERIFICATION_GENERAL: [], VIDEO_VERIFICATION_GENERAL: [],
    CONTENT_MODERATION_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["Safe", "Flagged"] }, { name: "flagged", type: "boolean" }, { name: "categories", type: "list" }, { name: "reason", type: "string" }
    ],
    URL_SCAN_VERDICT: [{ name: "safe", type: "boolean" }],
    EMAIL_SECURITY_GENERAL: [{ name: "lookup_ok", type: "boolean" }],
    MALWARE_DETECTION_HASH: [{ name: "malicious", type: "boolean" }],
    CVE_LOOKUP_CVSS: [
      { name: "cve_id", type: "string" }, { name: "cvss_score", type: "number", min: 0, max: 10, decimals: 6 }
    ],
    SSL_VERIFICATION_CERT: [{ name: "certificate_valid", type: "boolean" }],
    DNS_RECORD_LOOKUP_GENERAL: [{ name: "has_record", type: "boolean" }],
    CODE_REVIEW_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["Approve", "Request changes", "Comment"] }, { name: "findings", type: "list" }, { name: "summary", type: "string" }
    ],
    URL_SAFE_GENERAL: [
      { name: "url", type: "string" }, { name: "verdict", type: "enum", allowed: ["Safe", "Suspicious", "Malicious", "Unknown"] }, { name: "detections", type: "integer", min: 0, max: 1000 }, { name: "summary", type: "string" }
    ],
    THREAT_INTELLIGENCE_INDICATOR: [{ name: "malicious", type: "boolean" }],
    SECURITY_REVIEW_GENERAL: [
      { name: "verdict", type: "enum", allowed: ["Secure", "Needs changes", "Insecure"] }, { name: "vulnerability_count", type: "integer", min: 0, max: 100000 }, { name: "issues", type: "list" }, { name: "summary", type: "string" }
    ],
    REGRESSION_VERIFY_GENERAL: [
      { name: "regression_found", type: "boolean" }, { name: "verdict", type: "enum", allowed: ["pass", "fail", "inconclusive"] }, { name: "failing_tests", type: "list" }, { name: "summary", type: "string" }
    ],
    VULNERABILITY_TRIAGE_GENERAL: [{ name: "cvss_base_score", type: "number", min: 0, max: 10 }]
  };
  const responseContract = fields[intent];
  if (responseContract && !["DEEPFAKE_DETECTION_GENERAL", "MEDIA_AUTHENTICITY_CHECK_GENERAL", "IMAGE_VERIFICATION_GENERAL", "VIDEO_VERIFICATION_GENERAL"].includes(intent)) {
    const errors: string[] = [];
    const nestedAnswer = isRecord(response.answer) ? response.answer : null;
    for (const fieldSpec of responseContract) {
      const value = nestedAnswer && Object.hasOwn(nestedAnswer, fieldSpec.name)
        ? nestedAnswer[fieldSpec.name]
        : response[fieldSpec.name];
      const unavailableOnchainBalance = intent === "ONCHAIN_METRIC_VERIFY_GENERAL"
        && fieldSpec.name === "balance_gwei"
        && response.verdict === "insufficient_evidence";
      if (value === undefined || (value === null && !unavailableOnchainBalance)) {
        errors.push(`${intent} response.${fieldSpec.name} is required`);
        continue;
      }
      if (value === null) continue;
      if (fieldSpec.type === "string" && (typeof value !== "string" || (fieldSpec.maxLength !== undefined && value.length > fieldSpec.maxLength))) errors.push(`${intent} response.${fieldSpec.name} must be a string${fieldSpec.maxLength ? ` of at most ${fieldSpec.maxLength} characters` : ""}`);
      if (fieldSpec.type === "list" && !Array.isArray(value)) errors.push(`${intent} response.${fieldSpec.name} must be a list`);
      if (fieldSpec.type === "boolean" && typeof value !== "boolean") errors.push(`${intent} response.${fieldSpec.name} must be a boolean`);
      if (fieldSpec.type === "integer" && (!Number.isSafeInteger(value) || Number(value) < (fieldSpec.min ?? -Infinity) || Number(value) > (fieldSpec.max ?? Infinity))) errors.push(`${intent} response.${fieldSpec.name} must be an in-range integer`);
      if (fieldSpec.type === "number" && (typeof value !== "number" || !Number.isFinite(value) || value < (fieldSpec.min ?? -Infinity) || value > (fieldSpec.max ?? Infinity) || (fieldSpec.decimals !== undefined && Number(value.toFixed(fieldSpec.decimals)) !== value))) errors.push(`${intent} response.${fieldSpec.name} must be an in-range number${fieldSpec.decimals !== undefined ? ` with at most ${fieldSpec.decimals} decimal places` : ""}`);
      if (fieldSpec.type === "enum" && !fieldSpec.allowed?.includes(String(value))) errors.push(`${intent} response.${fieldSpec.name} must be one of the canonical enum values`);
    }
    if (errors.length) return errors;
  }

  const mediaIntent = ["DEEPFAKE_DETECTION_GENERAL", "MEDIA_AUTHENTICITY_CHECK_GENERAL", "IMAGE_VERIFICATION_GENERAL", "VIDEO_VERIFICATION_GENERAL"].includes(intent);
  if (mediaIntent) {
    const answer = isRecord(response.answer) ? response.answer : undefined;
    const allowed = ["Authentic", "Likely authentic", "Manipulated", "Likely manipulated", "Synthetic", "Inconclusive"];
    if (!answer || !allowed.includes(String(answer.verdict)) || typeof answer.confidence !== "number" || answer.confidence < 0 || answer.confidence > 1 || !Array.isArray(answer.evidence) || typeof answer.summary !== "string") {
      return [`${intent} answer must contain canonical verdict, confidence, evidence, and summary fields`];
    }
  }

  if (intent === "CODE_REVIEW_GENERAL") {
    const answer = isRecord(response.answer) ? response.answer : undefined;
    if (!answer) return ["CODE_REVIEW_GENERAL answer must be an object"];
    const errors: string[] = [];
    if (!["Approve", "Request changes", "Comment"].includes(String(answer.verdict))) {
      errors.push("CODE_REVIEW_GENERAL answer.verdict must be Approve, Request changes, or Comment");
    }
    if (!Array.isArray(answer.findings)) errors.push("CODE_REVIEW_GENERAL answer.findings must be an array");
    if (!nonEmptyString(answer.summary)) errors.push("CODE_REVIEW_GENERAL answer.summary must be a non-empty string");
    if (response.canonical_verdict !== answer.verdict) errors.push("CODE_REVIEW_GENERAL canonical_verdict must match answer.verdict");
    return errors;
  }

  if (intent === "SECURITY_REVIEW_GENERAL") {
    const answer = isRecord(response.answer) ? response.answer : undefined;
    if (!answer) return ["SECURITY_REVIEW_GENERAL answer must be an object"];
    const errors: string[] = [];
    if (!nonEmptyString(answer.verdict)) errors.push("SECURITY_REVIEW_GENERAL answer.verdict must be a non-empty string");
    if (!Number.isInteger(answer.vulnerability_count) || Number(answer.vulnerability_count) < 0) {
      errors.push("SECURITY_REVIEW_GENERAL answer.vulnerability_count must be a non-negative integer");
    }
    if (!Array.isArray(answer.issues)) errors.push("SECURITY_REVIEW_GENERAL answer.issues must be an array");
    if (!nonEmptyString(answer.summary)) errors.push("SECURITY_REVIEW_GENERAL answer.summary must be a non-empty string");
    if (response.canonical_verdict !== answer.verdict) errors.push("SECURITY_REVIEW_GENERAL canonical_verdict must match answer.verdict");
    return errors;
  }

  const canonicalFields: Record<string, { field: string; type: "boolean" | "score" | "sentiment" }> = {
    THREAT_INTELLIGENCE_INDICATOR: { field: "malicious", type: "boolean" },
    SSL_VERIFICATION_CERT: { field: "certificate_valid", type: "boolean" },
    DNS_RECORD_LOOKUP_GENERAL: { field: "has_record", type: "boolean" },
    CVE_LOOKUP_CVSS: { field: "cvss_score", type: "score" },
    VULNERABILITY_TRIAGE_GENERAL: { field: "cvss_base_score", type: "score" },
    SENTIMENT_ANALYSIS_GENERAL: { field: "sentiment", type: "sentiment" }
  };
  const contract = canonicalFields[intent];
  if (!contract) return [];
  const errors: string[] = [];
  const answer = isRecord(response.answer) ? response.answer : undefined;
  if (!answer) return [`${intent} answer must be an object`];
  const fieldValue = answer[contract.field];
  const topLevelValue = response[contract.field];
  if (!Object.hasOwn(response, contract.field) || topLevelValue !== fieldValue) {
    errors.push(`${intent} top-level ${contract.field} must match answer.${contract.field}`);
  }

  if (contract.type === "boolean") {
    if (typeof fieldValue !== "boolean") {
      errors.push(`${intent} answer.${contract.field} must be boolean on a successful response`);
    }
  } else if (contract.type === "score") {
    if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue) || fieldValue < 0 || fieldValue > 10) {
      errors.push(`${intent} answer.${contract.field} must be a finite number from 0 to 10`);
    }
  } else {
    if (!["Positive", "Negative", "Neutral", "Mixed"].includes(String(fieldValue))) {
      errors.push(`${intent} answer.sentiment must be Positive, Negative, Neutral, or Mixed`);
    }
    const score = answer.score;
    if (!Object.hasOwn(response, "score") || response.score !== score) {
      errors.push(`${intent} top-level score must match answer.score`);
    }
    if (!Object.hasOwn(response, "reason") || response.reason !== answer.reason) {
      errors.push(`${intent} top-level reason must match answer.reason`);
    }
    if (typeof score !== "number" || !Number.isFinite(score) || score < -1 || score > 1) {
      errors.push(`${intent} answer.score must be a finite number from -1 to 1`);
    }
    if (!nonEmptyString(answer.reason)) errors.push(`${intent} answer.reason must be a non-empty string`);
  }
  return errors;
}

export function validateVerityResponse(
  response: unknown,
  expectedIntent?: string
): string[] {
  const errors: string[] = [];

  if (!isRecord(response)) return ["response must be an object"];

  if (typeof response.confidence !== "number" || !Number.isFinite(response.confidence)) {
    errors.push("confidence must be a finite number");
  } else if (response.confidence < 0 || response.confidence > 1) {
    errors.push("confidence must be between 0 and 1");
  }

  if (typeof response.intent !== "string" || (
    !(VERITY_INTENTS as readonly string[]).includes(response.intent) &&
    !CANONICAL_INTENTS.has(response.intent)
  )) {
    errors.push("intent must be a supported Verity Intent");
  } else if (expectedIntent !== undefined && response.intent !== expectedIntent) {
    errors.push("intent must match the requested Intent");
  }

  if (typeof response.intent === "string") errors.push(...validateCanonicalAnswer(response.intent, response));

  if (typeof response.verdict !== "string" || !(VERDICTS as readonly string[]).includes(response.verdict)) {
    errors.push("verdict must be a supported Verity verdict");
  }

  if (!Object.hasOwn(response, "answer") || response.answer === undefined) {
    errors.push("answer is required");
  }

  if (!Array.isArray(response.evidence)) {
    errors.push("evidence must be an array");
  } else {
    response.evidence.forEach((item, index) => {
      if (!isRecord(item)) {
        errors.push(`evidence[${index}] must be an object`);
        return;
      }
      if (!nonEmptyString(item.source_id)) errors.push(`evidence[${index}].source_id is required`);
      if (!nonEmptyString(item.source_type)) errors.push(`evidence[${index}].source_type is required`);
      if (!isTimestamp(item.retrieved_at)) errors.push(`evidence[${index}].retrieved_at must be a valid timestamp`);
      for (const field of ["title", "url", "excerpt", "published_at"] as const) {
        if (item[field] !== undefined && typeof item[field] !== "string") {
          errors.push(`evidence[${index}].${field} must be a string`);
        }
      }
      if (item.metadata !== undefined) {
        if (!isRecord(item.metadata)) {
          errors.push(`evidence[${index}].metadata must be an object`);
        } else if (Object.values(item.metadata).some(value =>
          value !== null && typeof value !== "string" && typeof value !== "boolean" &&
          !(typeof value === "number" && Number.isFinite(value))
        )) {
          errors.push(`evidence[${index}].metadata values must be JSON scalars`);
        }
      }
    });
  }

  if (!Array.isArray(response.uncertainty)) {
    errors.push("uncertainty must be an array");
  } else {
    response.uncertainty.forEach((item, index) => {
      if (!isRecord(item)) {
        errors.push(`uncertainty[${index}] must be an object`);
        return;
      }
      if (!nonEmptyString(item.code)) errors.push(`uncertainty[${index}].code is required`);
      if (!nonEmptyString(item.message)) errors.push(`uncertainty[${index}].message is required`);
    });
  }

  if (!isTimestamp(response.retrieved_at)) {
    errors.push("retrieved_at must be a valid timestamp");
  }

  return errors;
}
