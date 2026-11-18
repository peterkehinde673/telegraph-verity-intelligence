import { isIP } from "node:net";
import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export type ThreatIndicatorType = "ip" | "domain" | "url" | "sha256" | "sha1" | "md5" | "cve";

export interface ThreatIntelligencePulse {
  name: string;
  description?: string;
  created?: string;
  modified?: string;
  tags: string[];
}

export interface ThreatIntelligenceAnswer {
  indicator: string;
  indicator_type: ThreatIndicatorType;
  pulse_count: number;
  pulses: ThreatIntelligencePulse[];
  provider: "alienvault-otx";
}

export interface ThreatIntelligenceOptions {
  lookupImpl?: (indicator: string, type: ThreatIndicatorType) => Promise<{
    pulse_count: number;
    pulses: ThreatIntelligencePulse[];
  }>;
  timeoutMs?: number;
  now?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeIndicator(input: string, type: ThreatIndicatorType): string | undefined {
  const value = input.trim();
  if (!value) return undefined;
  if (type === "ip") return isIP(value) ? value : undefined;
  if (type === "sha256") return /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : undefined;
  if (type === "sha1") return /^[a-f0-9]{40}$/i.test(value) ? value.toLowerCase() : undefined;
  if (type === "md5") return /^[a-f0-9]{32}$/i.test(value) ? value.toLowerCase() : undefined;
  if (type === "cve") return /^CVE-\d{4}-\d{4,}$/i.test(value) ? value.toUpperCase() : undefined;
  if (type === "url") {
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
      return parsed.toString();
    } catch {
      return undefined;
    }
  }
  const domain = value.toLowerCase().replace(/\.$/, "");
  if (domain.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))+$/i.test(domain)) return undefined;
  return domain;
}

export async function alienVaultOtxLookup(
  indicator: string,
  type: ThreatIndicatorType,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000
): Promise<{ pulse_count: number; pulses: ThreatIntelligencePulse[] }> {
  const otxType = type === "ip" ? (isIP(indicator) === 6 ? "IPv6" : "IPv4")
    : ["sha256", "sha1", "md5"].includes(type) ? "file"
      : type === "cve" ? "cve" : type === "url" ? "url" : "domain";
  const endpoint = new URL(
    `https://otx.alienvault.com/api/v1/indicators/${otxType}/${encodeURIComponent(indicator)}/general`
  );
  let response: Response | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fetchStartedAt = Date.now();
    try {
      response = await fetchImpl(endpoint, {
        headers: { "X-OTX-API-KEY": apiKey, accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "";
      if (attempt === 0 && errorName !== "TimeoutError" && errorName !== "AbortError") continue;
      throw error;
    }
    // Don't repeat a lookup that already consumed most of the request budget;
    // the production logs showed provider failures timing out at about 10 seconds.
    const completedQuickly = Date.now() - fetchStartedAt < 2_000;
    const transient = completedQuickly && (response.status === 408 || response.status === 429 || response.status >= 500);
    if (!transient || attempt === 1) break;
    const retryAfterHeader = response.headers.get("retry-after");
    const retryAfter = retryAfterHeader === null || retryAfterHeader.trim() === "" ? Number.NaN : Number(retryAfterHeader);
    const waitMs = Number.isFinite(retryAfter) && retryAfter >= 0
      ? Math.min(retryAfter * 1_000, 500)
      : 100;
    if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));
  }
  if (!response) throw new Error("AlienVault OTX did not return an HTTP response.");
  if (!response.ok) throw new Error(`AlienVault OTX returned HTTP ${response.status}.`);

  const data: unknown = await response.json();
  const pulseInfo = isRecord(data) && isRecord(data.pulse_info) ? data.pulse_info : undefined;
  if (!pulseInfo || !Number.isInteger(pulseInfo.count) || (pulseInfo.count as number) < 0 || !Array.isArray(pulseInfo.pulses)) {
    throw new Error("AlienVault OTX returned an invalid response.");
  }
  const validPulses = pulseInfo.pulses.every((pulse) => isRecord(pulse) &&
    (pulse.name === undefined || typeof pulse.name === "string") &&
    (pulse.description === undefined || typeof pulse.description === "string") &&
    (pulse.created === undefined || typeof pulse.created === "string") &&
    (pulse.modified === undefined || typeof pulse.modified === "string") &&
    (pulse.tags === undefined || (Array.isArray(pulse.tags) && pulse.tags.every(tag => typeof tag === "string"))));
  if (!validPulses) throw new Error("AlienVault OTX returned an invalid response.");

  const pulses = (pulseInfo.pulses as Array<{ name?: string; description?: string; created?: string; modified?: string; tags?: string[] }>).map((pulse) => ({
    name: pulse.name ?? "Untitled threat pulse",
    ...(pulse.description ? { description: pulse.description.slice(0, 1000) } : {}),
    ...(pulse.created ? { created: pulse.created } : {}),
    ...(pulse.modified ? { modified: pulse.modified } : {}),
    tags: Array.isArray(pulse.tags) ? pulse.tags.slice(0, 20) : []
  }));
  return { pulse_count: pulseInfo.count as number, pulses };
}

export async function lookupThreatIntelligence(
  input: unknown,
  options: ThreatIntelligenceOptions = {}
): Promise<VerityResponse<ThreatIntelligenceAnswer>> {
  const value = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const rawIndicator = typeof value.indicator === "string" ? value.indicator : "";
  const type = typeof value.indicator_type === "string" ? value.indicator_type.toLowerCase() as ThreatIndicatorType : "ip";
  const retrievedAt = options.now?.() ?? new Date().toISOString();

  if (!["ip", "domain", "url", "sha256", "sha1", "md5", "cve"].includes(type)) {
    return {
      intent: "THREAT_INTELLIGENCE",
      verdict: "rejected",
      confidence: 1,
      answer: { indicator: rawIndicator.trim(), indicator_type: "ip", pulse_count: 0, pulses: [], provider: "alienvault-otx" },
      evidence: [],
      uncertainty: [{ code: "invalid_indicator_type", message: "indicator_type must be one of ip, domain, url, or sha256." }],
      retrieved_at: retrievedAt
    };
  }

  const normalized = normalizeIndicator(rawIndicator, type);
  if (!normalized) {
    return {
      intent: "THREAT_INTELLIGENCE",
      verdict: "rejected",
      confidence: 1,
      answer: { indicator: rawIndicator.trim(), indicator_type: type, pulse_count: 0, pulses: [], provider: "alienvault-otx" },
      evidence: [],
      uncertainty: [{ code: "invalid_indicator", message: "Provide a valid indicator matching indicator_type." }],
      retrieved_at: retrievedAt
    };
  }

  const lookup = options.lookupImpl ?? (process.env.OTX_API_KEY
    ? (indicator: string, indicatorType: ThreatIndicatorType) => alienVaultOtxLookup(indicator, indicatorType, process.env.OTX_API_KEY!, fetch, options.timeoutMs)
    : undefined);
  if (!lookup) {
    return {
      intent: "THREAT_INTELLIGENCE",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { indicator: normalized, indicator_type: type, pulse_count: 0, pulses: [], provider: "alienvault-otx" },
      evidence: [],
      uncertainty: [{ code: "threat_feed_unconfigured", message: "AlienVault OTX is not configured. Set OTX_API_KEY before making a threat-intelligence assessment." }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const result = await lookup(normalized, type);
    if (
      !result ||
      !Number.isInteger(result.pulse_count) ||
      result.pulse_count < 0 ||
      !Array.isArray(result.pulses) ||
      !result.pulses.every((pulse) =>
        pulse !== null &&
        typeof pulse === "object" &&
        typeof pulse.name === "string" &&
        Array.isArray(pulse.tags) &&
        pulse.tags.every((tag) => typeof tag === "string") &&
        (pulse.description === undefined || typeof pulse.description === "string") &&
        (pulse.created === undefined || typeof pulse.created === "string") &&
        (pulse.modified === undefined || typeof pulse.modified === "string")
      )
    ) {
      return {
        intent: "THREAT_INTELLIGENCE",
        verdict: "insufficient_evidence",
        confidence: 0,
        answer: { indicator: normalized, indicator_type: type, pulse_count: 0, pulses: [], provider: "alienvault-otx" },
        evidence: [],
        uncertainty: [{
          code: "invalid_threat_feed_response",
          message: "The threat-intelligence source returned an invalid response."
        }],
        retrieved_at: retrievedAt
      };
    }

    return {
      intent: "THREAT_INTELLIGENCE",
      verdict: result.pulse_count > 0 ? "likely" : "not_found",
      confidence: result.pulse_count > 0 ? 0.8 : 0.65,
      answer: { indicator: normalized, indicator_type: type, ...result, provider: "alienvault-otx" },
      evidence: [normalizeEvidence({
        source_id: `alienvault-otx:${type}:${normalized}`,
        source_type: "threat-intelligence",
        title: `AlienVault OTX threat intelligence for ${normalized}`,
        url: "https://otx.alienvault.com/",
        retrieved_at: retrievedAt,
        metadata: { pulse_count: result.pulse_count, indicator_type: type }
      })],
      uncertainty: [{
        code: "single_feed_limit",
        message: "This result reflects AlienVault OTX only. Pulse counts are contextual signals, not proof of malicious activity; a missing match does not establish that an indicator is benign."
      }],
      retrieved_at: retrievedAt
    };
  } catch (error) {
    return {
      intent: "THREAT_INTELLIGENCE",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { indicator: normalized, indicator_type: type, pulse_count: 0, pulses: [], provider: "alienvault-otx" },
      evidence: [],
      uncertainty: [{ code: "threat_feed_lookup_failed", message: "The configured threat-intelligence source could not be reached or returned an invalid response." }],
      retrieved_at: retrievedAt
    };
  }
}
