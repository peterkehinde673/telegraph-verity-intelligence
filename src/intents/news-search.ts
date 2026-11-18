import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";

export interface NewsSearchResult {
  title: string;
  url: string;
  excerpt: string | null;
  source_id: string;
  published_at: string | null;
  source_type?: string;
}

export interface NewsSearchAnswer {
  query: string;
  results: NewsSearchResult[];
}

export interface NewsSearchOptions {
  searchImpl?: (query: string) => Promise<Array<{
    title: string;
    url: string;
    source_id: string;
    source_type?: string;
    excerpt?: string | null;
    published_at?: string | null;
  }>>;
  now?: () => string;
  max_results?: number;
}

function validArticleUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function normalizeArticles(raw: unknown): NewsSearchResult[] {
  if (!Array.isArray(raw)) return [];
  const seenUrls = new Set<string>();
  const normalized: NewsSearchResult[] = [];
  for (const candidate of raw) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
    const item = candidate as Record<string, unknown>;
    const title = typeof item.title === "string" ? item.title.trim() : "";
    const sourceId = typeof item.source_id === "string" ? item.source_id.trim() : "";
    const url = validArticleUrl(item.url);
    if (!title || !sourceId || !url || seenUrls.has(url)) continue;
    seenUrls.add(url);
    const publishedAt = typeof item.published_at === "string" && Number.isFinite(Date.parse(item.published_at))
      ? new Date(item.published_at).toISOString()
      : null;
    normalized.push({
      title,
      url,
      source_id: sourceId,
      ...(typeof item.source_type === "string" && item.source_type.trim() ? { source_type: item.source_type.trim() } : {}),
      excerpt: typeof item.excerpt === "string" && item.excerpt.trim() ? item.excerpt.trim() : null,
      published_at: publishedAt
    });
  }
  return normalized;
}

function resultLimit(value: number | undefined): number {
  return Number.isFinite(value) ? Math.min(50, Math.max(1, Math.floor(value!))) : 10;
}

export async function newsSearch(
  query: string,
  options: NewsSearchOptions = {}
): Promise<VerityResponse<NewsSearchAnswer>> {
  const normalized = query.trim();
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const emptyAnswer = (value: string): NewsSearchAnswer => ({ query: value, results: [] });

  if (!normalized) {
    return {
      intent: "NEWS_SEARCH",
      verdict: "rejected",
      confidence: 1,
      answer: emptyAnswer(""),
      evidence: [],
      uncertainty: [{ code: "empty_query", message: "A news search query is required." }],
      retrieved_at: retrievedAt
    };
  }

  if (!options.searchImpl) {
    return {
      intent: "NEWS_SEARCH",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: emptyAnswer(normalized),
      evidence: [],
      uncertainty: [{ code: "news_source_unconfigured", message: "No news search source is configured for this deployment." }],
      retrieved_at: retrievedAt
    };
  }

  try {
    const raw = await options.searchImpl(normalized);
    if (!Array.isArray(raw)) throw new Error("invalid_news_response");
    const limit = resultLimit(options.max_results);
    // News feeds can rank for relevance; order the returned evidence by its
    // actual publication time so the lead result is the newest dated report.
    const selected = normalizeArticles(raw).sort((left, right) => {
      if (left.published_at && right.published_at) return right.published_at.localeCompare(left.published_at) || left.url.localeCompare(right.url);
      if (left.published_at) return -1;
      if (right.published_at) return 1;
      return left.url.localeCompare(right.url);
    }).slice(0, limit);

    const evidence = selected.map((item) => normalizeEvidence({
      source_id: item.source_id,
      source_type: item.source_type ?? "news-search",
      title: item.title,
      url: item.url,
      excerpt: item.excerpt ?? null,
      published_at: item.published_at ?? null,
      retrieved_at: retrievedAt
    }));

    return {
      intent: "NEWS_SEARCH",
      verdict: selected.length > 0 ? "confirmed" : "insufficient_evidence",
      confidence: selected.length > 0 ? Math.min(1, 0.5 + selected.length * 0.05) : 0,
      answer: {
        query: normalized,
        results: selected.map((item) => ({
          title: item.title,
          url: item.url,
          excerpt: item.excerpt ?? null,
          source_id: item.source_id,
          published_at: item.published_at ?? null
        }))
      },
      evidence,
      uncertainty: selected.length > 0 ? [] : [{
        code: "no_news_results",
        message: "The configured news source returned no valid results for this query."
      }],
      retrieved_at: retrievedAt
    };
  } catch {
    return {
      intent: "NEWS_SEARCH",
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: emptyAnswer(normalized),
      evidence: [],
      uncertainty: [{
        code: "news_search_failed",
        message: "The configured news source could not be reached or returned an invalid response."
      }],
      retrieved_at: retrievedAt
    };
  }
}
