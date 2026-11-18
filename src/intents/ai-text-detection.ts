import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export type AiTextDetectionSignal = "ai_likely" | "human_likely" | "mixed" | "indeterminate";

export interface AiTextDetectionAnswer {
  text: string;
  signal: AiTextDetectionSignal;
  ai_probability: number | null;
  indicators: string[];
}

export interface AiTextDetectionOptions {
  detectImpl?: (text: string) => Promise<{
    signal: AiTextDetectionSignal;
    ai_probability: number | null;
    ai_assisted_fraction?: number | null;
    indicators: string[];
    source_id?: string;
  }>;
  now?: () => string;
}

function validProbability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function unavailable(text: string, retrievedAt: string, code: string, message: string): VerityResponse<AiTextDetectionAnswer> {
  return {
    intent: "AI_TEXT_DETECTION",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer: { text, signal: "indeterminate", ai_probability: null, indicators: [] },
    evidence: [],
    uncertainty: [{ code, message }],
    retrieved_at: retrievedAt
  };
}

export async function detectAiText(
  text: string,
  options: AiTextDetectionOptions = {}
): Promise<VerityResponse<AiTextDetectionAnswer>> {
  const normalized = text.trim();
  const retrievedAt = options.now?.() ?? new Date().toISOString();

  if (!normalized) {
    return {
      intent: "AI_TEXT_DETECTION",
      verdict: "rejected",
      confidence: 1,
      answer: { text: "", signal: "indeterminate", ai_probability: null, indicators: [] },
      evidence: [],
      uncertainty: [{ code: "empty_content", message: "Text to analyze is required." }],
      retrieved_at: retrievedAt
    };
  }

  if (Buffer.byteLength(normalized, "utf8") > 256) {
    return {
      intent: "AI_TEXT_DETECTION",
      verdict: "rejected",
      confidence: 1,
      answer: { text: normalized, signal: "indeterminate", ai_probability: null, indicators: [] },
      evidence: [],
      uncertainty: [{ code: "ai_text_too_large", message: "Text must be 256 UTF-8 bytes or fewer for this Intent." }],
      retrieved_at: retrievedAt
    };
  }

  if (!options.detectImpl) {
    return {
      intent: "AI_TEXT_DETECTION",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { text: normalized, signal: "indeterminate", ai_probability: null, indicators: [] },
      evidence: [],
      uncertainty: [{
        code: "ai_detector_unconfigured",
        message: "No AI-text detector is configured for this deployment."
      }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const detection = await options.detectImpl(normalized);
    if (!detection || !["ai_likely", "human_likely", "mixed", "indeterminate"].includes(detection.signal) ||
        !Array.isArray(detection.indicators) ||
        (detection.signal !== "indeterminate" && !validProbability(detection.ai_probability)) ||
        (detection.signal === "indeterminate" && detection.ai_probability !== null && !validProbability(detection.ai_probability)) ||
        (detection.ai_assisted_fraction !== undefined && detection.ai_assisted_fraction !== null && !validProbability(detection.ai_assisted_fraction))) {
      return unavailable(normalized, retrievedAt, "ai_detector_invalid_response", "The configured AI-text detector returned an invalid signal or probability.");
    }
    const probability = validProbability(detection.ai_probability) ? detection.ai_probability : null;
    const indicators = detection.indicators
      .filter((indicator): indicator is string => typeof indicator === "string" && indicator.trim().length > 0)
      .slice(0, 20)
      .map(indicator => indicator.trim().slice(0, 500));
    const sourceId = typeof detection.source_id === "string" && detection.source_id.trim()
      ? detection.source_id.trim()
      : "ai-text-detector";
    const confidence = detection.signal === "ai_likely"
      ? probability ?? 0
      : detection.signal === "human_likely"
        ? 1 - (probability ?? 1)
        : detection.signal === "mixed"
          ? Math.max(probability ?? 0, detection.ai_assisted_fraction ?? 0)
        : 0;

    return {
      intent: "AI_TEXT_DETECTION",
      verdict:
        detection.signal === "ai_likely"
          ? "likely"
          : detection.signal === "human_likely"
            ? "confirmed"
            : detection.signal === "mixed"
              ? "likely"
            : "insufficient_evidence",
      confidence,
      answer: {
        text: normalized,
        signal: detection.signal,
        ai_probability: probability,
        indicators
      },
      evidence: indicators.map((indicator, index) => normalizeEvidence({
        source_id: sourceId + ":" + index,
        source_type: "ai-text-detection",
        title: "AI-text detection indicator",
        excerpt: indicator,
        retrieved_at: retrievedAt
      })),
      uncertainty:
        detection.signal === "indeterminate"
          ? [{
              code: "ai_detection_indeterminate",
              message: "The configured detector could not produce a reliable AI-text classification."
            }]
          : [{
              code: "detector_is_not_authorship_proof",
              message: "AI-text detection is probabilistic and does not establish authorship or provenance by itself."
            }],
      retrieved_at: retrievedAt
    };
  } catch (error) {
    const providerCode = error instanceof Error && /^pangram_(?:(?:models_)?http_(?:400|401|402|403|404|422|429|5\d\d)|models_invalid_response|timeout|task_failed|invalid_response|invalid_fractions|response_too_large|input_too_large)$/.test(error.message)
      ? error.message
      : "pangram_unavailable";
    const upstreamStatus = providerCode.match(/http_(\d{3})$/)?.[1];
    const message = upstreamStatus === "401"
      ? "Pangram rejected the configured API credential."
      : upstreamStatus === "402"
        ? "Pangram reports that the API account has insufficient credits."
        : upstreamStatus === "403"
          ? "Pangram denied access to the selected model or task for this API account."
        : upstreamStatus === "422"
          ? "Pangram rejected the text or selected model; the provider returned no classification."
        : upstreamStatus === "429"
          ? "Pangram rate limit was reached."
          : upstreamStatus?.startsWith("5")
            ? "Pangram's detection service is temporarily unavailable."
          : providerCode === "pangram_timeout"
            ? "Pangram did not complete the detection before the request timeout."
            : "Pangram could not provide a valid AI-text detection result.";
    // Keep production diagnostics useful without logging user text or credentials.
    console.warn(JSON.stringify({ event: "ai_text_detection_provider_failure", provider_code: providerCode }));
    return unavailable(normalized, retrievedAt, providerCode, message);
  }
}
