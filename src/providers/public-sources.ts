const WIKIMEDIA_SEARCH = "https://en.wikipedia.org/w/rest.php/v1/search/page";
const CROSSREF_WORKS = "https://api.crossref.org/v1/works";
const GOOGLE_NEWS_RSS = "https://news.google.com/rss/search";

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized || null;
}

async function fetchJson(url: URL): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "Telegraph-Verity-Intelligence/0.1"
    },
    signal: AbortSignal.timeout(10_000)
  });

  if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}.`);
  return response.json();
}

export async function wikipediaSearch(query: string) {
  const url = new URL(WIKIMEDIA_SEARCH);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "10");

  const data = await fetchJson(url) as {
    pages?: Array<{ id?: number; key?: string; title?: string; description?: string; excerpt?: string }>;
  };

  return (data.pages ?? []).map((page) => {
    const key = page.key ?? page.title ?? "";
    return {
      title: clean(page.title) ?? key,
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(key.replace(/ /g, "_"))}`,
      excerpt: clean(page.description ?? page.excerpt),
      source_id: `wikipedia:${page.id ?? key}`,
      source_type: "wikipedia"
    };
  });
}

export async function crossrefSearch(query: string) {
  const url = new URL(CROSSREF_WORKS);
  url.searchParams.set("query.bibliographic", query);
  url.searchParams.set("rows", "10");

  const data = await fetchJson(url) as {
    message?: { items?: Array<{
      DOI?: string;
      title?: string[];
      URL?: string;
      abstract?: string;
      author?: Array<{ given?: string; family?: string }>;
      published?: { "date-parts"?: number[][] };
    }> };
  };

  const results = (data.message?.items ?? []).map((item) => {
    const date = item.published?.["date-parts"]?.[0];
    const year = date?.[0];
    const month = date?.[1] ?? 1;
    const day = date?.[2] ?? 1;
    return {
      title: clean(item.title?.[0]) ?? "Untitled work",
      url: item.URL ?? (item.DOI ? `https://doi.org/${item.DOI}` : ""),
      source_id: item.DOI ? `doi:${item.DOI}` : `crossref:${item.URL ?? "unknown"}`,
      authors: (item.author ?? []).map((author) => [author.given, author.family].filter(Boolean).join(" ")),
      published_at: typeof year === "number" && Number.isInteger(year) && year >= 1000 && year <= 9999
        ? new Date(Date.UTC(year, month - 1, day)).toISOString()
        : null,
      abstract: clean(item.abstract),
      source_type: "crossref"
    };
  }).filter((item) => item.url);
  const total = (data.message as { "total-results"?: unknown } | undefined)?.["total-results"];
  Object.defineProperty(results, "total_matches", {
    value: typeof total === "number" && Number.isSafeInteger(total) && total >= 0 ? total : results.length,
    enumerable: false
  });
  return results;
}

function xmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#(x[\da-f]+|\d+);/gi, (entity, encoded: string) => {
      const codePoint = encoded[0]?.toLowerCase() === "x"
        ? Number.parseInt(encoded.slice(1), 16)
        : Number.parseInt(encoded, 10);
      if (!Number.isInteger(codePoint) || codePoint < 1 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
      return String.fromCodePoint(codePoint);
    });
}

function rssDate(value: string | null): string | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null;
}

function rssText(value: string | undefined): string | null {
  if (!value) return null;
  const withoutMarkup = value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ");
  const textOnly = xmlEntities(withoutMarkup).replace(/<[^>]*>/g, " ");
  return clean(xmlEntities(textOnly))?.slice(0, 2000) ?? null;
}

export async function googleNewsRss(topic: string, fetchImpl: typeof fetch = fetch) {
  const url = new URL(GOOGLE_NEWS_RSS);
  url.searchParams.set("q", topic);

  const response = await fetchImpl(url, {
    headers: { accept: "application/rss+xml, application/xml", "user-agent": "Telegraph-Verity-Intelligence/0.1" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`News provider returned HTTP ${response.status}.`);

  const xml = await response.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 10);

  return items.map((match) => {
    const item = match[1] ?? "";
    const title = clean(item.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = clean(item.match(/<link>([\s\S]*?)<\/link>/)?.[1]);
    const description = rssText(item.match(/<description>([\s\S]*?)<\/description>/)?.[1]);
    const pubDate = clean(item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]);
    return {
      title: title ? xmlEntities(title) : "Untitled headline",
      url: link ? xmlEntities(link) : "",
      excerpt: description,
      source_id: `google-news:${link ?? title ?? "unknown"}`,
      published_at: rssDate(pubDate),
      source_type: "news-rss"
    };
  }).filter((item) => item.url);
}

/** Fallback news search when Google News RSS is empty or unavailable. */
export async function gdeltNewsSearch(topic: string, fetchImpl: typeof fetch = fetch) {
  const url = new URL("https://api.gdeltproject.org/api/v2/doc/doc");
  url.searchParams.set("query", topic);
  url.searchParams.set("mode", "artlist");
  url.searchParams.set("format", "json");
  url.searchParams.set("maxrecords", "10");
  url.searchParams.set("sort", "HybridRel");
  url.searchParams.set("timespan", "7d");

  const response = await fetchImpl(url, {
    headers: { accept: "application/json", "user-agent": "Telegraph-Verity-Intelligence/0.1" },
    signal: AbortSignal.timeout(4_500)
  });
  if (!response.ok) throw new Error(`GDELT news provider returned HTTP ${response.status}.`);
  const payload: unknown = await response.json();
  const articles = payload && typeof payload === "object" && !Array.isArray(payload) && Array.isArray((payload as Record<string, unknown>).articles)
    ? (payload as { articles: unknown[] }).articles
    : [];

  return articles.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
    const item = candidate as Record<string, unknown>;
    const title = clean(item.title);
    const articleUrl = typeof item.url === "string" ? item.url.trim() : "";
    let parsedUrl: URL;
    try { parsedUrl = new URL(articleUrl); } catch { return []; }
    if (!title || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") || parsedUrl.username || parsedUrl.password) return [];
    const rawDate = typeof item.seendate === "string" ? item.seendate : "";
    const normalizedDate = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(rawDate);
    const publishedAt = normalizedDate
      ? `${normalizedDate[1]}-${normalizedDate[2]}-${normalizedDate[3]}T${normalizedDate[4]}:${normalizedDate[5]}:${normalizedDate[6]}Z`
      : rssDate(rawDate);
    const domain = typeof item.domain === "string" && item.domain.trim() ? item.domain.trim() : parsedUrl.hostname;
    return [{
      title,
      url: parsedUrl.toString(),
      excerpt: null,
      source_id: `gdelt:${parsedUrl.toString()}`,
      published_at: publishedAt,
      source_type: `gdelt-news:${domain}`
    }];
  }).slice(0, 10);
}

export async function googleNewsWithGdeltFallback(topic: string, fetchImpl: typeof fetch = fetch) {
  let googleError: unknown;
  try {
    const results = await googleNewsRss(topic, fetchImpl);
    if (results.length > 0) return results;
  } catch (error) {
    googleError = error;
  }

  const fallback = await gdeltNewsSearch(topic, fetchImpl);
  if (fallback.length > 0) return fallback;
  if (googleError) throw googleError;
  return [];
}
