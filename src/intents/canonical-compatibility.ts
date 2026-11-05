import { isIP } from "node:net";
import type { VerityResponse } from "../contracts/verity-response.js";
import { IntentRequestRejectedError } from "../api.js";
import type { CveLookupAnswer, CveLookupOptions } from "./cve-lookup.js";
import { lookupCve } from "./cve-lookup.js";
import type { SentimentAnalysisOptions, SentimentAnswer } from "./sentiment-analysis.js";
import { sentimentAnalysis } from "./sentiment-analysis.js";
import type { ThreatIntelligenceOptions, ThreatIndicatorType } from "./threat-intelligence.js";
import { lookupThreatIntelligence } from "./threat-intelligence.js";
import type { MalwareDetectionOptions } from "./malware-detection.js";
import { detectMalware } from "./malware-detection.js";
import type { UrlSafeOptions } from "./url-safe.js";
import { checkUrlSafe } from "./url-safe.js";

type CanonicalThreatAnswer = {
  indicator: string;
  indicator_type: ThreatIndicatorType;
  assessment: "inconclusive" | "confirmed_malicious";
  malicious?: boolean;
  source?: string;
  pulse_count: number;
  pulses: Array<{ name: string; description?: string; created?: string; modified?: string; tags: string[] }>;
  provider?: "alienvault-otx";
  summary?: string;
};
export interface ThreatIndicatorOptions {
  otx?: ThreatIntelligenceOptions;
  malware?: MalwareDetectionOptions;
  url?: UrlSafeOptions;
}
type CanonicalCveAnswer = { cvss_score: number | null };
type CanonicalVulnerabilityAnswer = { cvss_base_score: number | null };
type CanonicalSentimentAnswer = {
  sentiment: "Positive" | "Negative" | "Neutral" | "Mixed" | null;
  score: number | null;
  reason: string;
};

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function indicatorType(indicator: string): ThreatIndicatorType | undefined {
  const value = indicator.trim();
  if (!value || value.length > 2048) return undefined;
  if (/^CVE-\d{4}-\d{4,}$/i.test(value)) return "cve";
  if (/^[a-f0-9]{64}$/i.test(value)) return "sha256";
  if (/^[a-f0-9]{40}$/i.test(value)) return "sha1";
  if (/^[a-f0-9]{32}$/i.test(value)) return "md5";
  if (isIP(value) !== 0) return "ip";
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return "url";
  } catch {
    // Continue with a domain check; arbitrary schemes are not treated as URLs.
  }
  if (/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))+\.?$/i.test(value)) return "domain";
  return undefined;
}

function emptyScoreResponse<T extends CanonicalCveAnswer | CanonicalVulnerabilityAnswer>(
  intent: "CVE_LOOKUP_CVSS" | "VULNERABILITY_TRIAGE_GENERAL",
  field: "cvss_score" | "cvss_base_score",
  result: VerityResponse<CveLookupAnswer>
): VerityResponse<T> {
  const score = result.answer.cvss?.version === "3.1" ? result.answer.cvss.base_score : undefined;
  const hasScore = typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 10;
  const missingScoreOnRecord = !hasScore && result.verdict === "confirmed";
  const uncertainty = !missingScoreOnRecord ? result.uncertainty : [
    ...result.uncertainty,
    ...(result.uncertainty.some(item => item.code === "cvss_unavailable") ? [] : [{
      code: "cvss_v31_unavailable",
      message: "NVD did not provide a usable CVSS v3.1 base score for this CVE."
    }])
  ];
  const abstentionVerdict = result.verdict === "rejected" || result.verdict === "not_found"
    ? result.verdict
    : "insufficient_evidence";
  return {
    ...result,
    intent,
    [field]: hasScore ? score : null,
    verdict: hasScore ? result.verdict : abstentionVerdict,
    confidence: hasScore || result.verdict === "rejected" || result.verdict === "not_found" ? result.confidence : 0,
    answer: { [field]: hasScore ? score : null } as T,
    details: result.answer,
    uncertainty
  };
}

async function lookupCanonicalCvss(
  intent: "CVE_LOOKUP_CVSS" | "VULNERABILITY_TRIAGE_GENERAL",
  field: "cvss_score" | "cvss_base_score",
  input: unknown,
  options: CveLookupOptions = {}
): Promise<VerityResponse<CanonicalCveAnswer | CanonicalVulnerabilityAnswer>> {
  const value = record(input);
  const result = await lookupCve(typeof value.cve_id === "string" ? value.cve_id : "", {
    ...options,
    cvssVersion: "3.1",
    includeKev: false
  });
  const response = emptyScoreResponse(intent, field, result);
  if (response[field] === null) {
    throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "A reliable CVSS v3.1 score is unavailable.");
  }
  return response;
}

export function cveLookupCvss(input: unknown, options?: CveLookupOptions): Promise<VerityResponse<CanonicalCveAnswer>> {
  return lookupCanonicalCvss("CVE_LOOKUP_CVSS", "cvss_score", input, options) as Promise<VerityResponse<CanonicalCveAnswer>>;
}

export function vulnerabilityTriageGeneral(input: unknown, options?: CveLookupOptions): Promise<VerityResponse<CanonicalVulnerabilityAnswer>> {
  return lookupCanonicalCvss("VULNERABILITY_TRIAGE_GENERAL", "cvss_base_score", input, options) as Promise<VerityResponse<CanonicalVulnerabilityAnswer>>;
}

export async function threatIntelligenceIndicator(
  input: unknown,
  options: ThreatIndicatorOptions = {}
): Promise<VerityResponse<CanonicalThreatAnswer>> {
  const raw = record(input).indicator;
  const indicator = typeof raw === "string" ? raw.trim() : "";
  const type = indicatorType(indicator);
  const retrievedAt = new Date().toISOString();
  if (!type) {
    const unsupportedActor = /\b(actor|apt\d+|apt|threat group)\b/i.test(indicator);
    throw new IntentRequestRejectedError(unsupportedActor
          ? "Actor attribution is not supported by the configured indicator feed. Provide an IP, domain, URL, CVE, or file hash."
          : "Provide a valid IP address, domain, HTTP(S) URL, CVE identifier, or MD5, SHA-1, or SHA-256 file hash.");
  }

  if (["md5", "sha1", "sha256"].includes(type) && (options.malware || process.env.MALWAREBAZAAR_AUTH_KEY)) {
    const result = await detectMalware(indicator, options.malware);
    const details = record(result.answer);
    if (result.verdict === "confirmed" && details.known_malicious === true && result.evidence.length > 0) {
      return {
        intent: "THREAT_INTELLIGENCE_INDICATOR",
        verdict: "confirmed",
        confidence: result.confidence,
        answer: {
          indicator,
          indicator_type: type,
          assessment: "confirmed_malicious",
          malicious: true,
          source: "MalwareBazaar",
          pulse_count: 0,
          pulses: [],
          summary: "The exact file hash matched an attributable MalwareBazaar malware record."
        },
        evidence: result.evidence,
        uncertainty: result.uncertainty,
        retrieved_at: result.retrieved_at
      };
    }
    return {
      intent: "THREAT_INTELLIGENCE_INDICATOR",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: {
        indicator,
        indicator_type: type,
        assessment: "inconclusive",
        pulse_count: 0,
        pulses: [],
        source: "MalwareBazaar",
        summary: result.verdict === "not_found"
          ? "MalwareBazaar returned no exact hash match. The result does not establish that the file is benign."
          : "MalwareBazaar did not return a usable result for this hash."
      },
      evidence: result.evidence,
      uncertainty: result.uncertainty.length ? result.uncertainty : [{
        code: "hash_feed_no_match",
        message: "No exact MalwareBazaar hash match was found; a no-match does not establish that the file is benign."
      }],
      retrieved_at: result.retrieved_at
    };
  }

  if ((type === "url" || type === "domain") && (options.url || process.env.GOOGLE_SAFE_BROWSING_API_KEY)) {
    const lookupUrl = type === "url" ? indicator : `https://${indicator}/`;
    const result = await checkUrlSafe(lookupUrl, options.url);
    const details = record(result.answer);
    const matches = Array.isArray(details.matches) ? details.matches : [];
    if (result.verdict === "confirmed" && matches.length > 0 && result.evidence.length > 0) {
      return {
        intent: "THREAT_INTELLIGENCE_INDICATOR",
        verdict: "confirmed",
        confidence: result.confidence,
        answer: {
          indicator,
          indicator_type: type,
          assessment: "confirmed_malicious",
          malicious: true,
          source: "Google Safe Browsing",
          pulse_count: 0,
          pulses: [],
          summary: `Google Safe Browsing returned ${matches.length} threat match record(s) for the queried ${type === "domain" ? "domain root URL" : "URL"}.`
        },
        evidence: result.evidence,
        uncertainty: result.uncertainty,
        retrieved_at: result.retrieved_at
      };
    }
    return {
      intent: "THREAT_INTELLIGENCE_INDICATOR",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: {
        indicator,
        indicator_type: type,
        assessment: "inconclusive",
        pulse_count: 0,
        pulses: [],
        source: "Google Safe Browsing",
        summary: result.verdict === "not_found"
          ? "Google Safe Browsing returned no match. This does not establish that the indicator is safe."
          : "Google Safe Browsing did not return a usable result for this indicator."
      },
      evidence: result.evidence,
      uncertainty: result.uncertainty.length ? result.uncertainty : [{
        code: "url_feed_no_match",
        message: "No Google Safe Browsing match was found; a no-match does not establish that the indicator is safe."
      }],
      retrieved_at: result.retrieved_at
    };
  }

  const result = await lookupThreatIntelligence({ indicator, indicator_type: type }, options.otx);
  if (result.verdict === "rejected") {
    throw new IntentRequestRejectedError(result.uncertainty[0]?.message ?? "The indicator was rejected by the configured threat-intelligence handler.");
  }
  const answer = record(result.answer);
  const pulseCount = typeof answer.pulse_count === "number" ? answer.pulse_count : 0;
  const pulses = Array.isArray(answer.pulses) ? answer.pulses as CanonicalThreatAnswer["pulses"] : [];
  const uncertainty = result.verdict === "insufficient_evidence"
    ? result.uncertainty
    : [{
        code: pulseCount > 0 ? "contextual_threat_reports" : "threat_feed_no_match",
        message: pulseCount > 0
          ? "AlienVault OTX returned contextual pulse reports, but these do not by themselves establish that the indicator is malicious."
          : "AlienVault OTX returned no matching evidence. A no-match does not establish that the indicator is benign."
      }];
  return {
    intent: "THREAT_INTELLIGENCE_INDICATOR",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer: {
      indicator: typeof answer.indicator === "string" ? answer.indicator : indicator,
      indicator_type: type,
      assessment: "inconclusive",
      pulse_count: pulseCount,
      pulses,
      provider: "alienvault-otx"
    },
    evidence: result.evidence,
    uncertainty,
    retrieved_at: result.retrieved_at
  };
}

export async function sentimentAnalysisGeneral(
  input: unknown,
  options: SentimentAnalysisOptions = {}
): Promise<VerityResponse<CanonicalSentimentAnswer>> {
  const rawText = typeof input === "string" ? input : record(input).text;
  const result = await sentimentAnalysis(rawText, options);
  const answer = record(result.answer) as unknown as Partial<SentimentAnswer>;
  if (result.verdict === "rejected" || result.verdict === "insufficient_evidence" || !Array.isArray(answer.class_scores)) {
    const reason = result.uncertainty[0]?.message ?? "The text could not be classified with available evidence.";
    throw new IntentRequestRejectedError(reason);
  }

  const scores = new Map(answer.class_scores.map(item => [item.label, item.score]));
  const positive = scores.get("positive") ?? 0;
  const negative = scores.get("negative") ?? 0;
  const neutral = scores.get("neutral") ?? 0;
  const mixed = positive > neutral && negative > neutral;
  const predicted = mixed
    ? "Mixed"
    : positive > negative && positive > neutral
      ? "Positive"
      : negative > neutral
        ? "Negative"
        : "Neutral";
  const signedScore = Number((positive - negative).toFixed(6));
  const reason = mixed
    ? `The classifier assigned positive (${positive.toFixed(3)}) and negative (${negative.toFixed(3)}) scores above neutral (${neutral.toFixed(3)}).`
    : `The English sentiment classifier's highest class score was ${predicted.toLowerCase()} (${Math.max(positive, negative, neutral).toFixed(3)}).`;
  return {
    ...result,
    intent: "SENTIMENT_ANALYSIS_GENERAL",
    sentiment: predicted,
    score: signedScore,
    reason,
    answer: { sentiment: predicted, score: signedScore, reason }
  };
}
