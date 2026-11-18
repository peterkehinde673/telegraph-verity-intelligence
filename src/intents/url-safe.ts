import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";
import { parseHttpUrl } from "./http-url.js";

export interface UrlSafeMatch {
  threat_type: string;
  platform_type?: string;
  threat_entry?: string;
  source?: "google-safe-browsing" | "cert-polska";
}

export interface UrlSafeAnswer {
  input_url: string;
  normalized_url: string;
  safe_on_checked_feeds: boolean;
  matches: UrlSafeMatch[];
  provider: "google-safe-browsing" | "cert-polska" | "google-safe-browsing+cert-polska";
}

export interface UrlSafeOptions {
  lookupImpl?: (url: string) => Promise<UrlSafeMatch[]>;
  certLookupImpl?: (hostname: string) => Promise<boolean>;
  timeoutMs?: number;
  now?: () => string;
}

const CERT_POLSKA_LIST_URL = "https://hole.cert.pl/domains/v2/domains.txt";
const CERT_POLSKA_TTL_MS = 5 * 60_000;
const CERT_POLSKA_MAX_BYTES = 16 * 1024 * 1024;
let certDomainCache: { loadedAt: number; domains: Set<string> } | undefined;
let certDomainLoad: Promise<Set<string>> | undefined;

async function fetchCertPolskaDomains(): Promise<Set<string>> {
  if (certDomainCache && Date.now() - certDomainCache.loadedAt < CERT_POLSKA_TTL_MS) return certDomainCache.domains;
  if (certDomainLoad) return certDomainLoad;
  certDomainLoad = (async () => {
    const response = await fetch(CERT_POLSKA_LIST_URL, {
      headers: { accept: "text/plain", "user-agent": "Telegraph-Verity-Intelligence/0.1" },
      signal: AbortSignal.timeout(4_000)
    });
    if (!response.ok || !response.body) throw new Error(`CERT Polska Warning List returned HTTP ${response.status}.`);

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > CERT_POLSKA_MAX_BYTES) {
          await reader.cancel();
          throw new Error("CERT Polska Warning List exceeded the configured size limit.");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const text = Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString("utf8");
    const domains = new Set(text.split(/\r?\n/).map(value => value.trim().toLowerCase().replace(/\.$/, ""))
      .filter(value => value && !value.startsWith("#") && value.includes(".")));
    if (!domains.size) throw new Error("CERT Polska Warning List returned no valid domains.");
    certDomainCache = { loadedAt: Date.now(), domains };
    return domains;
  })();
  try {
    return await certDomainLoad;
  } finally {
    certDomainLoad = undefined;
  }
}

async function certPolskaLookup(hostname: string): Promise<boolean> {
  const domains = await fetchCertPolskaDomains();
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (domains.has(host)) return true;
  let suffix = host;
  while (suffix.includes(".")) {
    suffix = suffix.slice(suffix.indexOf(".") + 1);
    if (domains.has(suffix)) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function googleSafeBrowsingLookup(
  url: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 10_000
): Promise<UrlSafeMatch[]> {
  const endpoint = new URL("https://safebrowsing.googleapis.com/v4/threatMatches:find");
  endpoint.searchParams.set("key", apiKey);
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client: { clientId: "telegraph-verity-intelligence", clientVersion: "0.1.0" },
      threatInfo: {
        threatTypes: ["MALWARE", "SOCIAL_ENGINEERING", "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
        platformTypes: ["ANY_PLATFORM"],
        threatEntryTypes: ["URL"],
        threatEntries: [{ url }]
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    const errorBody = await response.json().catch(() => null) as {
      error?: {
        status?: string;
        message?: string;
        errors?: Array<{ reason?: string }>;
      };
    } | null;
    const apiStatus = errorBody?.error?.status;
    const reasons = (errorBody?.error?.errors ?? [])
      .map((item) => item.reason)
      .filter((reason): reason is string => typeof reason === "string" && /^[A-Z0-9_]+$/.test(reason));
    const safeStatus = typeof apiStatus === "string" && /^[A-Z0-9_]+$/.test(apiStatus)
      ? apiStatus
      : undefined;
    const details = [safeStatus, ...reasons].filter(Boolean).join(", ");
    const safeMessage = typeof errorBody?.error?.message === "string"
      ? errorBody.error.message.replaceAll(apiKey, "[redacted]").replace(/[\\r\\n\\t]+/g, " ").slice(0, 240)
      : undefined;
    throw new Error(
      `Google Safe Browsing returned HTTP ${response.status}${details ? ` (${details})` : ""}${safeMessage ? `: ${safeMessage}` : ""}.`
    );
  }
  const data: unknown = await response.json();
  if (!isRecord(data) || (data.matches !== undefined && !Array.isArray(data.matches))) {
    throw new Error("Google Safe Browsing returned an invalid response.");
  }

  return (data.matches ?? []).flatMap((match): UrlSafeMatch[] => {
    if (!isRecord(match) || typeof match.threatType !== "string" || !match.threatType.trim()) return [];

    const threat = isRecord(match.threat) && typeof match.threat.url === "string"
      ? match.threat.url
      : undefined;
    return [{
      threat_type: match.threatType,
      ...(typeof match.platformType === "string" && match.platformType ? { platform_type: match.platformType } : {}),
      ...(threat ? { threat_entry: threat } : {})
    }];
  });
}

export async function checkUrlSafe(
  input: string,
  options: UrlSafeOptions = {}
): Promise<VerityResponse<UrlSafeAnswer>> {
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const raw = input.trim();
  const parsed = parseHttpUrl(raw);
  if (!parsed) {
    return {
      intent: "URL_SAFE",
      verdict: "rejected",
      confidence: 1,
      answer: { input_url: raw, normalized_url: "", safe_on_checked_feeds: false, matches: [], provider: "google-safe-browsing" },
      evidence: [],
      uncertainty: [{ code: "invalid_url", message: "Provide a complete HTTP or HTTPS URL." }],
      retrieved_at: retrievedAt
    };
  }

  const normalizedUrl = parsed.toString();
  const googleLookup = options.lookupImpl ?? (process.env.GOOGLE_SAFE_BROWSING_API_KEY
    ? (url: string) => googleSafeBrowsingLookup(url, process.env.GOOGLE_SAFE_BROWSING_API_KEY!, fetch, options.timeoutMs)
    : undefined);
  // Use the public CERT Polska Warning List when no injected lookup is being
  // used. It is a phishing-domain list, not a general malware verdict source.
  const certLookup = options.certLookupImpl ?? (options.lookupImpl ? undefined : certPolskaLookup);
  if (!googleLookup && !certLookup) {
    return {
      intent: "URL_SAFE",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { input_url: raw, normalized_url: normalizedUrl, safe_on_checked_feeds: false, matches: [], provider: "google-safe-browsing" },
      evidence: [],
      uncertainty: [{ code: "reputation_source_unconfigured", message: "Google Safe Browsing is not configured. No safety conclusion can be made until GOOGLE_SAFE_BROWSING_API_KEY is set." }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const lookups = await Promise.allSettled([
      ...(googleLookup ? [googleLookup(normalizedUrl).then(matches => ({ provider: "google-safe-browsing" as const, matches }))] : []),
      ...(certLookup ? [certLookup(parsed.hostname).then(flagged => ({
        provider: "cert-polska" as const,
        matches: flagged ? [{ threat_type: "PHISHING", platform_type: "ANY_PLATFORM", threat_entry: parsed.hostname, source: "cert-polska" as const }] : []
      }))] : [])
    ]);
    const successful = lookups.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const failedCount = lookups.length - successful.length;
    if (!successful.length) throw new Error("No configured URL reputation source returned a usable result.");
    const matches = successful.flatMap(result => result.matches.map(match => ({ ...match, source: result.provider })));
    const flagged = matches.length > 0;
    const provider = successful.some(result => result.provider === "cert-polska") && successful.some(result => result.provider === "google-safe-browsing")
      ? "google-safe-browsing+cert-polska"
      : successful[0]?.provider ?? "google-safe-browsing";
    const evidence = successful.map(result => normalizeEvidence({
      source_id: `${result.provider}:${parsed.hostname}`,
      source_type: "url-reputation",
      title: flagged
        ? `${result.provider === "cert-polska" ? "CERT Polska Warning List" : "Google Safe Browsing"} lookup for ${parsed.hostname}`
        : `No match in ${result.provider === "cert-polska" ? "CERT Polska Warning List" : "Google Safe Browsing"} for ${parsed.hostname}`,
      url: result.provider === "cert-polska" ? CERT_POLSKA_LIST_URL : "https://safebrowsing.google.com/",
      retrieved_at: retrievedAt,
      metadata: { provider: result.provider, match_count: result.matches.length }
    }));
    return {
      intent: "URL_SAFE",
      verdict: flagged ? "confirmed" : "not_found",
      confidence: flagged ? 0.99 : 0.6,
      answer: {
        input_url: raw,
        normalized_url: normalizedUrl,
        // False here means “not established safe”; a feed no-match is unknown.
        safe_on_checked_feeds: false,
        matches,
        provider
      },
      evidence,
      uncertainty: [
        ...(flagged ? [] : [{ code: "feed_non_match_is_not_a_guarantee", message: "No match was returned by the checked feeds. This does not guarantee the URL is harmless or absent from other threat feeds." }]),
        ...(failedCount ? [{ code: "partial_feed_unavailable", message: `${failedCount} configured URL reputation feed(s) could not be checked.` }] : []),
        ...(successful.some(result => result.provider === "cert-polska") ? [{ code: "cert_polska_feed_scope", message: "CERT Polska's Warning List covers phishing domains targeting Polish internet users; it is not a general malware feed." }] : [])
      ],
      retrieved_at: retrievedAt
    };
  } catch (error) {
    return {
      intent: "URL_SAFE",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { input_url: raw, normalized_url: normalizedUrl, safe_on_checked_feeds: false, matches: [], provider: "google-safe-browsing" },
      evidence: [],
      uncertainty: [{ code: "reputation_lookup_failed", message: "The configured URL reputation source failed or returned an invalid response." }],
      retrieved_at: retrievedAt
    };
  }
}
