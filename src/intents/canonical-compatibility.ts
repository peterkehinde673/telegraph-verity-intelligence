import { isIP } from "node:net";
import type { VerityEvidence, VerityResponse } from "../contracts/verity-response.js";
import { IntentProviderUnavailableError, IntentRequestRejectedError } from "../api.js";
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
  assessment: "no_match" | "reported_malicious";
  malicious: boolean;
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
type ThreatFeedOutcome = {
  provider: "MalwareBazaar" | "Google Safe Browsing" | "AlienVault OTX";
  matched: boolean;
  definitive: boolean;
  confidence: number;
  evidence: VerityEvidence[];
  pulse_count: number;
  pulses: CanonicalThreatAnswer["pulses"];
};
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
  // The canonical CVSS intents require a numeric score for a scored answer.
  // A valid CVE with no v3.1 score (or no NVD record) cannot satisfy that
  // contract; return an explicit abstention rather than a not_found envelope
  // that the response validator would reject for its missing score.
  const abstentionVerdict = result.verdict === "rejected" ? "rejected" : "insufficient_evidence";
  return {
    ...result,
    intent,
    [field]: hasScore ? score : null,
    verdict: hasScore ? result.verdict : abstentionVerdict,
    confidence: hasScore || result.verdict === "rejected" ? result.confidence : 0,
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
  if (response.verdict === "rejected") {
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
  if (!type) {
    const unsupportedActor = /\b(actor|apt\d+|apt|threat group)\b/i.test(indicator);
    throw new IntentRequestRejectedError(unsupportedActor
          ? "Actor attribution is not supported by the configured indicator feed. Provide an IP, domain, URL, CVE, or file hash."
          : "Provide a valid IP address, domain, HTTP(S) URL, CVE identifier, or MD5, SHA-1, or SHA-256 file hash.");
  }

  const hasHashProvider = ["md5", "sha1", "sha256"].includes(type) && Boolean(options.malware?.lookupImpl || process.env.MALWAREBAZAAR_AUTH_KEY);
  const hasUrlProvider = ["url", "domain"].includes(type) && Boolean(options.url?.lookupImpl || process.env.GOOGLE_SAFE_BROWSING_API_KEY);
  const hasOtxProvider = Boolean(options.otx?.lookupImpl || process.env.OTX_API_KEY);
  const jobs: Array<Promise<ThreatFeedOutcome | null>> = [];

  if (hasHashProvider) {
    jobs.push((async () => {
      const result = await detectMalware(indicator, options.malware);
      const answer = record(result.answer);
      if (result.verdict === "insufficient_evidence" || result.verdict === "rejected" || typeof answer.known_malicious !== "boolean") return null;
      if ((result.verdict === "confirmed") !== answer.known_malicious) return null;
      const evidence = result.evidence.length ? result.evidence : [{
        source_id: `malwarebazaar:${type}:${indicator.toLowerCase()}`,
        source_type: "malware-reputation",
        title: "No exact MalwareBazaar hash match",
        url: "https://bazaar.abuse.ch/",
        retrieved_at: result.retrieved_at,
        metadata: { match_count: 0, indicator_type: type }
      }];
      return { provider: "MalwareBazaar", matched: answer.known_malicious, definitive: true, confidence: result.confidence, evidence, pulse_count: 0, pulses: [] };
    })());
  }

  if (hasUrlProvider) {
    jobs.push((async () => {
      const lookupUrl = type === "url" ? indicator : `https://${indicator}/`;
      const result = await checkUrlSafe(lookupUrl, options.url);
      const answer = record(result.answer);
      const matches = Array.isArray(answer.matches) ? answer.matches : [];
      if (result.verdict === "insufficient_evidence" || result.verdict === "rejected") return null;
      if (result.verdict === "confirmed" && matches.length > 0 && result.evidence.length > 0) {
        return { provider: "Google Safe Browsing", matched: true, definitive: true, confidence: result.confidence, evidence: result.evidence, pulse_count: 0, pulses: [] };
      }
      if (result.verdict === "not_found" && matches.length === 0 && result.evidence.length > 0) {
        return { provider: "Google Safe Browsing", matched: false, definitive: true, confidence: result.confidence, evidence: result.evidence, pulse_count: 0, pulses: [] };
      }
      return null;
    })());
  }

  if (hasOtxProvider) {
    jobs.push((async () => {
      const result = await lookupThreatIntelligence({ indicator, indicator_type: type }, options.otx);
      const answer = record(result.answer);
      const pulseCount = answer.pulse_count;
      const pulses = Array.isArray(answer.pulses) ? answer.pulses as CanonicalThreatAnswer["pulses"] : null;
      if ((result.verdict !== "likely" && result.verdict !== "not_found") || !Number.isInteger(pulseCount) || Number(pulseCount) < 0 || !pulses || result.evidence.length === 0) return null;
      if ((result.verdict === "likely") !== (Number(pulseCount) > 0)) return null;
      return {
        provider: "AlienVault OTX",
        matched: Number(pulseCount) > 0,
        definitive: false,
        confidence: result.confidence,
        evidence: result.evidence,
        pulse_count: Number(pulseCount),
        pulses
      };
    })());
  }

  if (jobs.length === 0) {
    throw new IntentProviderUnavailableError("No threat-intelligence provider is configured for this indicator type.");
  }

  const settled = await Promise.allSettled(jobs);
  const outcomes = settled.flatMap(item => item.status === "fulfilled" && item.value ? [item.value] : []);
  const failedProviderCount = settled.length - outcomes.length;
  if (outcomes.length === 0) {
    throw new IntentProviderUnavailableError("No configured threat-intelligence provider returned a usable result.");
  }

  const matches = outcomes.filter(item => item.matched);
  const malicious = matches.length > 0;
  const providers = [...new Set(outcomes.map(item => item.provider))];
  const pulseOutcome = outcomes.find(item => item.provider === "AlienVault OTX");
  const confidence = malicious
    ? Math.max(...matches.map(item => item.confidence))
    : Math.min(...outcomes.map(item => item.confidence));
  const uncertainty = malicious
    ? [{ code: "feed_match_not_proof", message: "At least one checked threat-intelligence feed returned a match. This is a source report, not independent proof of harmful intent or activity." }]
    : [{ code: "feed_no_match_not_benign", message: "The checked feed(s) returned no match. This does not establish that the indicator is benign or absent from other feeds." }];
  if (malicious && outcomes.some(item => !item.matched)) {
    uncertainty.push({ code: "feed_disagreement", message: "At least one checked feed matched while another returned no match; the response preserves the positive feed report and records the disagreement." });
  }
  if (failedProviderCount > 0) {
    uncertainty.push({ code: "partial_feed_unavailable", message: `${failedProviderCount} configured feed(s) did not return a usable result; the assessment reflects only the successful feed(s).` });
  }
  const definitiveMatch = matches.some(item => item.definitive);
  const summary = malicious
    ? `Threat feed match reported by ${matches.map(item => item.provider).join(", ")}. A feed match is not independent proof of harmful intent or activity.`
    : `No match was returned by ${providers.join(", ")}. This does not establish that the indicator is benign.`;
  const retrievedAt = new Date().toISOString();
  return {
    intent: "THREAT_INTELLIGENCE_INDICATOR",
    verdict: malicious ? (definitiveMatch ? "confirmed" : "likely") : "not_found",
    confidence,
    answer: {
      indicator,
      indicator_type: type,
      assessment: malicious ? "reported_malicious" : "no_match",
      malicious,
      source: providers.join(", "),
      pulse_count: pulseOutcome?.pulse_count ?? 0,
      pulses: pulseOutcome?.pulses ?? [],
      summary
    },
    evidence: outcomes.flatMap(item => item.evidence),
    uncertainty,
    retrieved_at: retrievedAt
  };
}

export async function sentimentAnalysisGeneral(
  input: unknown,
  options: SentimentAnalysisOptions = {}
): Promise<VerityResponse<CanonicalSentimentAnswer>> {
  const rawText = typeof input === "string" ? input : record(input).text;
  const result = await sentimentAnalysis(rawText, options);
  const answer = record(result.answer) as unknown as Partial<SentimentAnswer>;
  if (result.verdict === "rejected") {
    const reason = result.uncertainty[0]?.message ?? "The text could not be classified with available evidence.";
    throw new IntentRequestRejectedError(reason);
  }
  if (result.verdict === "insufficient_evidence" || !Array.isArray(answer.class_scores)) {
    const reason = result.uncertainty[0]?.message ?? "The text could not be classified with available evidence.";
    return {
      ...result,
      intent: "SENTIMENT_ANALYSIS_GENERAL",
      verdict: "insufficient_evidence",
      confidence: 0,
      reason,
      answer: { sentiment: null, score: null, reason }
    };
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
