import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export interface NewsHeadline {
  title: string;
  url: string;
  source_id: string;
  published_at: string | null;
}

export interface NewsHeadlinesAnswer {
  topic: string;
  headlines: NewsHeadline[];
}

type NormalizedHeadline = NewsHeadline & { source_type?: string; excerpt?: string | null };

export interface NewsHeadlinesOptions {
  fetchImpl?: (topic: string) => Promise<Array<{
    title: string;
    url: string;
    source_id: string;
    source_type?: string;
    published_at?: string | null;
    excerpt?: string | null;
  }>>;
  now?: () => string;
  max_results?: number;
}

function normalizeHeadlines(raw: unknown): NormalizedHeadline[] {
  if (!Array.isArray(raw)) return [];
  const seenUrls = new Set<string>();
  const normalized: NormalizedHeadline[] = [];
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const sourceId = typeof item.source_id === "string" ? item.source_id.trim() : "";
    if (typeof item.url !== "string") continue;
    let url: URL;
    try {
      url = new URL(item.url);
    } catch {
      continue;
    }
    if (!title || !sourceId || (url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) continue;
    url.hash = "";
    const normalizedUrl = url.toString();
    if (seenUrls.has(normalizedUrl)) continue;
    seenUrls.add(normalizedUrl);
    const publishedAt = typeof item.published_at === "string" && Number.isFinite(Date.parse(item.published_at))
      ? new Date(item.published_at).toISOString()
      : null;
    normalized.push({
      title,
      url: normalizedUrl,
      source_id: sourceId,
      published_at: publishedAt,
      ...(typeof item.source_type === "string" && item.source_type.trim() ? { source_type: item.source_type.trim() } : {}),
      excerpt: typeof item.excerpt === "string" && item.excerpt.trim() ? item.excerpt.trim() : null
    });
  }
  return normalized;
}

function resultLimit(value: number | undefined): number {
  return Number.isFinite(value) ? Math.min(50, Math.max(1, Math.floor(value!))) : 10;
}

export async function newsHeadlines(
  topic: string,
  options: NewsHeadlinesOptions = {}
): Promise<VerityResponse<NewsHeadlinesAnswer>> {
  const normalized = topic.trim();
  const retrievedAt = options.now?.() ?? new Date().toISOString();

  if (!normalized) {
    return {
      intent: "NEWS_HEADLINES",
      verdict: "rejected",
      confidence: 1,
      answer: { topic: "", headlines: [] },
      evidence: [],
      uncertainty: [{ code: "empty_topic", message: "A news topic is required." }],
      retrieved_at: retrievedAt
    };
  }

  if (!options.fetchImpl) {
    return {
      intent: "NEWS_HEADLINES",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { topic: normalized, headlines: [] },
      evidence: [],
      uncertainty: [{
        code: "news_source_unconfigured",
        message: "No news source is configured for this deployment."
      }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const raw = await options.fetchImpl(normalized);
    if (!Array.isArray(raw)) throw new Error("invalid_headlines_response");
    const selected = normalizeHeadlines(raw).slice(0, resultLimit(options.max_results));

    const evidence = selected.map((item) => normalizeEvidence({
      source_id: item.source_id,
      source_type: item.source_type ?? "news",
      title: item.title,
      url: item.url,
      excerpt: item.excerpt ?? null,
      published_at: item.published_at ?? null,
      retrieved_at: retrievedAt
    }));

    return {
      intent: "NEWS_HEADLINES",
      verdict: selected.length > 0 ? "confirmed" : "insufficient_evidence",
      confidence: selected.length > 0 ? Math.min(1, 0.5 + selected.length * 0.05) : 0,
      answer: {
        topic: normalized,
        headlines: selected.map((item) => ({
          title: item.title,
          url: item.url,
          source_id: item.source_id,
          published_at: item.published_at ?? null
        }))
      },
      evidence,
      uncertainty: selected.length > 0 ? [] : [{
        code: "no_headlines",
        message: "The configured news source returned no headlines for this topic."
      }],
      retrieved_at: retrievedAt
    };
  } catch (error) {
    return {
      intent: "NEWS_HEADLINES",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: { topic: normalized, headlines: [] },
      evidence: [],
      uncertainty: [{
        code: "news_fetch_failed",
        message: "The configured news source could not be reached or returned an invalid response."
      }],
      retrieved_at: retrievedAt
    };
  }
}
