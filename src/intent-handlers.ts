import { createHash } from "node:crypto";
import type { IntentHandler } from "./api.js";
import type { VerityIntent } from "./intents/catalogue.js";
import { factCheck, type FactCheckOptions, type FactCheckVerdict } from "./intents/fact-check.js";
import { researchQuery, type ResearchQueryOptions } from "./intents/research-query.js";
import { researchSynthesis, type ResearchSynthesisOptions } from "./intents/research-synthesis.js";
import { newsHeadlines, type NewsHeadlinesOptions } from "./intents/news-headlines.js";
import { newsSearch, type NewsSearchOptions } from "./intents/news-search.js";
import { webSearch, type WebSearchOptions } from "./intents/web-search.js";
import { twitterSearch, type TwitterSearchOptions } from "./intents/twitter-search.js";
import { sentimentAnalysis, type SentimentAnalysisOptions } from "./intents/sentiment-analysis.js";
import { onchainBalanceVerify, onchainMetricVerify, type OnchainMetricVerifyOptions } from "./intents/onchain-metric-verify.js";
import { slaCompliance } from "./intents/sla-compliance.js";
import { academicSearch, type AcademicSearchOptions } from "./intents/academic-search.js";
import { contentExtraction, type ContentExtractionOptions } from "./intents/content-extraction.js";
import { contentVerification, type ContentVerificationOptions } from "./intents/content-verification.js";
import { checkTextAuthenticity, type TextAuthenticityOptions } from "./intents/text-authenticity.js";
import { detectAiText, type AiTextDetectionOptions } from "./intents/ai-text-detection.js";
import { detectDeepfake, type DeepfakeDetectionOptions } from "./intents/deepfake-detection.js";
import { checkMediaAuthenticity, type MediaAuthenticityOptions } from "./intents/media-authenticity.js";
import { verifyImage, type ImageVerificationOptions } from "./intents/image-verification.js";
import { verifyVideo, type VideoVerificationOptions } from "./intents/video-verification.js";
import { moderateContent, type ContentModerationOptions } from "./intents/content-moderation.js";
import { scanUrl, type UrlScanOptions } from "./intents/url-scan.js";
import { checkEmailSecurity, lookupEmailDnsRecord, type EmailSecurityOptions } from "./intents/email-security.js";
import { detectMalware, type MalwareDetectionOptions } from "./intents/malware-detection.js";
import { lookupCve, type CveLookupOptions } from "./intents/cve-lookup.js";
import { verifySsl, type SslVerificationOptions } from "./intents/ssl-verification.js";
import { lookupDnsRecord, type DnsLookupOptions } from "./intents/dns-record-lookup.js";
import { reviewCode, type CodeReviewOptions } from "./intents/code-review.js";
import { checkUrlSafe, type UrlSafeOptions } from "./intents/url-safe.js";
import { checkThreatIpReputation } from "./intents/threat-ip-reputation.js";
import { lookupThreatIntelligence } from "./intents/threat-intelligence.js";
import { detectPlagiarism } from "./intents/plagiarism-detection.js";
import { reviewSecurity } from "./intents/security-review.js";
import { verifyCanonicalRegression, verifyRegression, type RegressionVerifyOptions } from "./intents/regression-verify.js";
import { verifyCodePatch } from "./intents/code-patch-verify.js";
import { triageVulnerabilities } from "./intents/vulnerability-triage.js";
import { cveLookupCvss, sentimentAnalysisGeneral, threatIntelligenceIndicator, vulnerabilityTriageGeneral, type ThreatIndicatorOptions } from "./intents/canonical-compatibility.js";
import { wikipediaSearch, crossrefSearch, googleNewsWithGdeltFallback } from "./providers/public-sources.js";
import { malwareBazaarLookup } from "./providers/malware-bazaar.js";
import { googleFactCheck } from "./providers/google-fact-check.js";
import { readUrl } from "./providers/jina-reader.js";
import { jinaWebSearch } from "./providers/jina-search.js";
import type { ThreatIntelligenceOptions } from "./intents/threat-intelligence.js";
import { normalizeEvidence } from "./evidence/normalize.js";
import { classifyWithOpenAiModeration } from "./providers/openai-moderation.js";
import { pangramDetect } from "./providers/pangram.js";

export interface IntentProviderDependencies {
  FACT_CHECK?: FactCheckOptions;
  RESEARCH_QUERY?: ResearchQueryOptions;
  RESEARCH_SYNTHESIS?: ResearchSynthesisOptions;
  NEWS_HEADLINES?: NewsHeadlinesOptions;
  NEWS_SEARCH?: NewsSearchOptions;
  WEB_SEARCH?: WebSearchOptions;
  TWITTER_SEARCH?: TwitterSearchOptions;
  SENTIMENT_ANALYSIS?: SentimentAnalysisOptions;
  THREAT_INTELLIGENCE?: ThreatIntelligenceOptions;
  ONCHAIN_METRIC_VERIFY?: OnchainMetricVerifyOptions;
  ACADEMIC_SEARCH?: AcademicSearchOptions;
  CONTENT_EXTRACTION?: ContentExtractionOptions;
  CONTENT_VERIFICATION?: ContentVerificationOptions;
  TEXT_AUTHENTICITY_CHECK?: TextAuthenticityOptions;
  AI_TEXT_DETECTION?: AiTextDetectionOptions;
  DEEPFAKE_DETECTION?: DeepfakeDetectionOptions;
  MEDIA_AUTHENTICITY_CHECK?: MediaAuthenticityOptions;
  IMAGE_VERIFICATION?: ImageVerificationOptions;
  VIDEO_VERIFICATION?: VideoVerificationOptions;
  CONTENT_MODERATION?: ContentModerationOptions;
  URL_SCAN?: UrlScanOptions;
  URL_SAFE?: UrlSafeOptions;
  REGRESSION_VERIFY?: RegressionVerifyOptions;
  EMAIL_SECURITY?: EmailSecurityOptions;
  MALWARE_DETECTION?: MalwareDetectionOptions;
  CVE_LOOKUP?: CveLookupOptions;
  SSL_VERIFICATION?: SslVerificationOptions;
  DNS_RECORD_LOOKUP?: DnsLookupOptions;
  CODE_REVIEW?: CodeReviewOptions;
}

const FACT_CHECK_CLAIM_STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "do", "does", "did",
  "has", "have", "had", "of", "to", "for", "in", "on", "at", "by", "with", "from", "as", "about",
  "that", "this", "these", "those", "there", "here", "it", "they", "he", "she", "we", "you", "i",
  "and", "but", "or", "because", "which", "who", "what", "when", "where", "why", "how", "than",
  "then", "also", "after", "before", "during", "into", "onto", "over", "under", "between", "via"
]);
const FACT_CHECK_NEGATIONS = new Set(["not", "no", "never", "neither", "nor", "without", "cannot"]);

function normalizeFactCheckClaim(value: string): string {
  return value.normalize("NFKC").toLowerCase()
    .replace(/\bcan't\b/gu, "can not")
    .replace(/\bwon't\b/gu, "will not")
    .replace(/\b([\p{L}]+)n't\b/gu, "$1 not")
    .replace(/\b([\p{L}]+)'re\b/gu, "$1 are")
    .replace(/\b([\p{L}]+)'ve\b/gu, "$1 have")
    .replace(/\b([\p{L}]+)'ll\b/gu, "$1 will")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function factCheckClaimTokens(value: string): string[] {
  return normalizeFactCheckClaim(value).split(/\s+/u).filter((token) =>
    token && (!FACT_CHECK_CLAIM_STOPWORDS.has(token) || FACT_CHECK_NEGATIONS.has(token))
  );
}

function longestCommonSubsequenceLength(left: string[], right: string[]): number {
  let previous = new Array<number>(right.length + 1).fill(0);
  for (const leftToken of left) {
    const current = new Array<number>(right.length + 1).fill(0);
    for (let index = 1; index <= right.length; index += 1) {
      current[index] = leftToken === right[index - 1]
        ? (previous[index - 1] ?? 0) + 1
        : Math.max(previous[index] ?? 0, current[index - 1] ?? 0);
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

function factCheckClaimsMatch(requestClaim: string, resultClaim: string): boolean {
  const requestNormalized = normalizeFactCheckClaim(requestClaim);
  const resultNormalized = normalizeFactCheckClaim(resultClaim);
  if (!requestNormalized || !resultNormalized) return false;
  if (requestNormalized === resultNormalized) return true;

  const requestTokens = factCheckClaimTokens(requestClaim);
  const resultTokens = factCheckClaimTokens(resultClaim);
  if (requestTokens.length < 3 || resultTokens.length < 3) return false;

  const requestNegations = requestTokens.filter((token) => FACT_CHECK_NEGATIONS.has(token)).sort();
  const resultNegations = resultTokens.filter((token) => FACT_CHECK_NEGATIONS.has(token)).sort();
  if (requestNegations.join(" ") !== resultNegations.join(" ")) return false;

  const requestNumbers = requestTokens.filter((token) => /\d/u.test(token)).sort();
  const resultNumbers = resultTokens.filter((token) => /\d/u.test(token)).sort();
  if (requestNumbers.join(" ") !== resultNumbers.join(" ")) return false;

  const resultCounts = new Map<string, number>();
  for (const token of resultTokens) resultCounts.set(token, (resultCounts.get(token) ?? 0) + 1);
  let shared = 0;
  for (const token of requestTokens) {
    const count = resultCounts.get(token) ?? 0;
    if (count > 0) {
      shared += 1;
      resultCounts.set(token, count - 1);
    }
  }
  const requestCoverage = shared / requestTokens.length;
  const resultCoverage = shared / resultTokens.length;
  const orderedCoverage = longestCommonSubsequenceLength(requestTokens, resultTokens) / requestTokens.length;
  return requestCoverage >= 0.8 && resultCoverage >= 0.65 && orderedCoverage >= 0.8;
}

function classifyFactCheckRating(rating: string): FactCheckVerdict {
  const normalized = rating.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (!normalized) return "unverified";
  if (/\b(?:mixed|half true|half false|partly true|partly false|partly correct|partly accurate|partially true|partially false|partially correct|partially accurate|somewhat true|not entirely true)\b/u.test(normalized)) return "mixed";
  if (/\bmostly\s+(?:true|correct|accurate)\b/u.test(normalized)) return "mostly_true";
  if (/\bmostly\s+(?:false|incorrect|inaccurate|wrong|not true)\b/u.test(normalized)) return "mostly_false";
  if (/\b(?:misleading|out of context|missing context|needs context|lacks context)\b/u.test(normalized)) return "misleading";
  if (/\b(?:unverified|unproven|unsubstantiated|no evidence|no proof|not enough evidence|not verified|not proven|cannot be verified)\b/u.test(normalized)) return "unverified";
  if (/\b(?:not true|false|incorrect|inaccurate|wrong|fake|fabricated|debunked|pants on fire)\b/u.test(normalized)) return "false";
  if (/\b(?:true|correct|accurate)\b/u.test(normalized)) return "true";
  return "unverified";
}

function aggregateFactCheckRatings(ratings: string[]): FactCheckVerdict {
  const classified = ratings.map(classifyFactCheckRating).filter((rating) => rating !== "unverified");
  if (classified.length === 0) return "unverified";
  if (classified.includes("mixed")) return "mixed";
  const positive = classified.some((rating) => rating === "true" || rating === "mostly_true");
  const negative = classified.some((rating) => rating === "false" || rating === "mostly_false");
  const misleading = classified.includes("misleading");
  if ((positive && negative) || (misleading && classified.length > 1)) return "mixed";
  if (positive) return classified.includes("mostly_true") ? "mostly_true" : "true";
  if (negative) return classified.includes("mostly_false") ? "mostly_false" : "false";
  return "misleading";
}

async function googleFactCheckClaim(
  claim: string,
  apiKey: string
): ReturnType<NonNullable<FactCheckOptions["checkImpl"]>> {
  const results = await googleFactCheck(claim, apiKey);
  const matchingResults = results.filter((result) =>
    typeof result.text === "string" && factCheckClaimsMatch(claim, result.text)
  );
  const reviews = matchingResults.flatMap((result) => (result.claimReview ?? []).map((review) => ({ result, review })));
  const evidence: Array<{
    source_id: string;
    source_type: string;
    title: string;
    url: string;
    excerpt?: string;
    published_at?: string;
  }> = [];
  const evidenceUrls = new Set<string>();
  for (const { result, review } of reviews) {
    if (!review.url || evidenceUrls.has(review.url)) continue;
    evidenceUrls.add(review.url);
    const rating = review.textualRating?.trim();
    const publisher = review.publisher?.name?.trim();
    const excerptParts = [result.text?.trim().slice(0, 500), publisher, rating].filter((part): part is string => Boolean(part));
    evidence.push({
      source_id: `google-fact-check:${review.url}`,
      source_type: "google-fact-check",
      title: review.title ?? "Fact-check review",
      url: review.url,
      ...(excerptParts.length ? { excerpt: excerptParts.join(" — ") } : {}),
      ...(review.reviewDate ? { published_at: review.reviewDate } : {})
    });
  }
  const ratings = reviews.map(({ review }) => review.textualRating?.trim()).filter((rating): rating is string => Boolean(rating));
  const verdict = aggregateFactCheckRatings(ratings);
  const explanation = matchingResults.length === 0
    ? "No sufficiently matching claim text was returned; related search results were excluded."
    : verdict === "unverified"
      ? "A matching claim was returned, but its published rating did not establish a supported verdict."
      : `Published fact-check ratings for the matching claim: ${[...new Set(ratings)].join("; ")}.`;

  return { verdict, explanation, evidence };
}

function stringInput(input: unknown, field: string): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const value = (input as Record<string, unknown>)[field];
    if (typeof value === "string") return value;
  }
  return "";
}

function objectInput(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" ? input as Record<string, unknown> : {};
}

function handler(
  fn: (input: unknown) => ReturnType<IntentHandler>
): IntentHandler {
  return fn;
}

function defaultWebSearchOptions(): WebSearchOptions {
  const apiKey = process.env.JINA_API_KEY?.trim();
  return apiKey ? { apiKey } : {};
}

function defaultResearchQueryOptions(): ResearchQueryOptions {
  const apiKey = process.env.JINA_API_KEY?.trim();
  if (!apiKey) return { searchImpl: wikipediaSearch };
  return {
    searchImpl: async (query) => {
      try {
        const results = await jinaWebSearch(query, { apiKey });
        if (results.length > 0) return results;
      } catch {
        // Fall through to the public encyclopedia source without reporting a
        // failed search provider as successful evidence.
      }
      return wikipediaSearch(query);
    }
  };
}

type ResearchSource = {
  source_id: string;
  source_type?: string;
  title: string;
  excerpt?: string | null;
  url?: string | null;
  published_at?: string | null;
};

const RESEARCH_STOP_WORDS = new Set([
  "about", "after", "also", "and", "are", "but", "can", "did", "does", "for", "from", "has", "have", "how", "into",
  "its", "more", "most", "not", "of", "on", "that", "the", "their", "then", "there", "these", "this", "through", "to",
  "was", "were", "what", "when", "where", "which", "while", "who", "why", "with"
]);

function researchTerms(text: string): string[] {
  return [...new Set((text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter((word) => !RESEARCH_STOP_WORDS.has(word)))];
}

function sourceUrlKey(value: string): { key: string; host: string } | null {
  try {
    const url = new URL(value);
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    url.hash = "";
    url.search = "";
    return { key: `${url.origin}${url.pathname}`.replace(/\/$/, "").toLowerCase(), host: url.hostname.toLowerCase() };
  } catch {
    return null;
  }
}

function rankResearchSources(question: string, sources: ResearchSource[]): ResearchSource[] {
  const terms = researchTerms(question);
  const seenUrls = new Set<string>();
  const ranked = sources.flatMap((source, index) => {
    const title = typeof source.title === "string" ? source.title.replace(/\s+/g, " ").trim() : "";
    const excerpt = typeof source.excerpt === "string" ? source.excerpt.replace(/\s+/g, " ").trim() : "";
    const sourceId = typeof source.source_id === "string" ? source.source_id.trim() : "";
    const parsedUrl = typeof source.url === "string" ? sourceUrlKey(source.url) : null;
    if (!title || !excerpt || !sourceId || !parsedUrl || seenUrls.has(parsedUrl.key)) return [];
    seenUrls.add(parsedUrl.key);
    const titleTerms = new Set(researchTerms(title));
    const excerptTerms = new Set(researchTerms(excerpt));
    const titleMatches = terms.filter((term) => titleTerms.has(term)).length;
    const matches = terms.filter((term) => titleTerms.has(term) || excerptTerms.has(term)).length;
    const relevance = terms.length ? matches / terms.length + titleMatches / (terms.length * 2) : 0;
    return [{ source: { ...source, title, excerpt }, host: parsedUrl.host, index, relevance }];
  }).sort((a, b) => b.relevance - a.relevance || a.index - b.index);

  const selected: typeof ranked = [];
  const usedHosts = new Set<string>();
  for (const candidate of ranked) {
    if (selected.length >= 10) break;
    if (usedHosts.has(candidate.host)) continue;
    usedHosts.add(candidate.host);
    selected.push(candidate);
  }
  for (const candidate of ranked) {
    if (selected.length >= 10) break;
    if (!selected.includes(candidate)) selected.push(candidate);
  }
  return selected.map((item) => item.source);
}

async function defaultResearchSynthesisSearch(question: string): Promise<ResearchSource[]> {
  const apiKey = process.env.JINA_API_KEY?.trim();
  const [jinaResult, wikipediaResult] = await Promise.allSettled([
    apiKey ? jinaWebSearch(question, { apiKey }) : Promise.resolve([]),
    wikipediaSearch(question)
  ]);
  const sources: ResearchSource[] = [];
  let failedProviders = 0;
  if (jinaResult.status === "fulfilled") sources.push(...jinaResult.value);
  else failedProviders += 1;
  if (wikipediaResult.status === "fulfilled") sources.push(...wikipediaResult.value);
  else failedProviders += 1;

  if (rankResearchSources(question, sources).length === 0) {
    try {
      const papers = await crossrefSearch(question);
      for (const paper of papers) {
        const abstract = typeof paper.abstract === "string"
          ? paper.abstract.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
          : "";
        if (!abstract) continue;
        sources.push({
          source_id: paper.source_id,
          source_type: paper.source_type,
          title: paper.title,
          excerpt: abstract,
          url: paper.url,
          published_at: paper.published_at
        });
      }
    } catch {
      failedProviders += 1;
    }
  }

  const ranked = rankResearchSources(question, sources);
  if (ranked.length === 0 && failedProviders > 0) throw new Error("research_sources_unavailable");
  return ranked;
}

function extractiveResearchSynthesis(question: string, sources: ResearchSource[]): { synthesis: string; key_points: string[] } {
  const terms = researchTerms(question);
  const candidates = sources.flatMap((source, sourceIndex) => {
    const excerpt = typeof source.excerpt === "string" ? source.excerpt.replace(/\s+/g, " ").trim() : "";
    if (!excerpt) return [];
    const sentences = excerpt.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [excerpt];
    return sentences.map((value, sentenceIndex) => {
      const sentence = value.trim().replace(/^[-•\s]+/, "");
      if (sentence.length < 24) return null;
      const sentenceTerms = new Set(researchTerms(sentence));
      const titleTerms = new Set(researchTerms(source.title));
      const matches = terms.filter((term) => sentenceTerms.has(term)).length;
      const titleMatches = terms.filter((term) => titleTerms.has(term)).length;
      const relevance = terms.length ? matches / terms.length + titleMatches / (terms.length * 2) : 0;
      return { sentence: sentence.slice(0, 420), sourceIndex, sentenceIndex, relevance };
    }).filter((item): item is NonNullable<typeof item> => item !== null);
  }).sort((a, b) => b.relevance - a.relevance || a.sourceIndex - b.sourceIndex || a.sentenceIndex - b.sentenceIndex);

  const selected: typeof candidates = [];
  const sourceSentenceCounts = new Map<number, number>();
  const seenStatements = new Set<string>();
  for (const candidate of candidates) {
    const normalized = candidate.sentence.toLowerCase();
    if ((sourceSentenceCounts.get(candidate.sourceIndex) ?? 0) >= 2 || seenStatements.has(normalized)) continue;
    sourceSentenceCounts.set(candidate.sourceIndex, (sourceSentenceCounts.get(candidate.sourceIndex) ?? 0) + 1);
    seenStatements.add(normalized);
    selected.push(candidate);
    if (selected.length === 4) break;
  }
  const keyPoints = selected.map((item) => item.sentence);
  return { synthesis: keyPoints.join(" ").slice(0, 1200), key_points: keyPoints };
}

function defaultContentModerationOptions(): ContentModerationOptions {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  return apiKey ? { classifyImpl: (text) => classifyWithOpenAiModeration(text, { apiKey }) } : {};
}

function defaultTwitterSearchOptions(): TwitterSearchOptions {
  const bearerToken = process.env.X_API_BEARER_TOKEN?.trim();
  return bearerToken ? { bearerToken } : {};
}

function defaultSentimentAnalysisOptions(): SentimentAnalysisOptions {
  const token = process.env.HF_TOKEN?.trim();
  return token ? { token } : {};
}

function defaultAiTextDetectionOptions(): AiTextDetectionOptions {
  const apiKey = process.env.PANGRAM_API_KEY?.trim();
  return apiKey ? { detectImpl: (text) => pangramDetect(text, { apiKey }) } : {};
}

function defaultContentVerificationOptions(): ContentVerificationOptions {
  const apiKey = process.env.GOOGLE_FACT_CHECK_API_KEY?.trim();
  const jinaApiKey = process.env.JINA_API_KEY?.trim();
  if (!apiKey && !jinaApiKey) return {};
  return {
    verifyImpl: async (content) => {
      let claimText = content.trim();
      let fetchedPage = false;
      try {
        const url = new URL(claimText);
        if (url.protocol === "http:" || url.protocol === "https:") {
          if (url.username || url.password) {
            return { signal: "indeterminate", explanation: "The supplied URL contains credentials and was not fetched.", evidence: [] };
          }
          const page = await readUrl(url.toString(), process.env.JINA_API_KEY);
          const firstSentence = page.content.replace(/\s+/g, " ").trim().match(/[^.!?]+(?:[.!?]+|$)/)?.[0]?.trim() ?? "";
          if (firstSentence.length < 20 || firstSentence.length > 500) {
            return { signal: "indeterminate", explanation: "The page was retrieved, but no concise factual statement could be isolated for a fact-check lookup.", evidence: [] };
          }
          claimText = firstSentence;
          fetchedPage = true;
        }
      } catch {
        // Non-URL text is checked directly. A syntactically valid URL that
        // fails retrieval is not silently reinterpreted as a factual claim.
        if (/^https?:\/\//i.test(claimText)) throw new Error("content_url_retrieval_failed");
      }

      let result: Awaited<ReturnType<typeof googleFactCheckClaim>> | undefined;
      if (apiKey) {
        try { result = await googleFactCheckClaim(claimText, apiKey); } catch {
          // Use web search only to collect leads. It cannot establish a truth verdict.
        }
      }
      const signal = result?.verdict === "true" || result?.verdict === "mostly_true"
        ? "verified"
        : result?.verdict === "false" || result?.verdict === "mostly_false"
          ? "false"
          : result?.verdict === "mixed" || result?.verdict === "misleading"
            ? "misleading"
            : "indeterminate";
      const scope = fetchedPage ? " The assessment covers only the first extracted statement from the supplied page." : "";
      if (signal !== "indeterminate") {
        return { signal, explanation: `${result?.explanation ?? ""}${scope}`, evidence: result?.evidence ?? [] };
      }

      let leads: Awaited<ReturnType<typeof jinaWebSearch>> = [];
      if (jinaApiKey) {
        try { leads = await jinaWebSearch(claimText, { apiKey: jinaApiKey }); } catch {
          leads = [];
        }
      }
      const evidence = leads.slice(0, 5).map(item => ({
        source_id: item.source_id,
        source_type: item.source_type,
        title: item.title,
        url: item.url,
        excerpt: item.excerpt,
        published_at: item.published_at
      }));
      const explanation = result
        ? `${result.explanation} General search results are included as leads only; they do not establish whether the claim is true or false.${scope}`
        : `No published fact-check rating could be retrieved. General search results are included as leads only; they do not establish whether the claim is true or false.${scope}`;
      return { signal: "indeterminate", explanation, evidence };
    }
  };
}

function defaultEthereumRpcOptions(): OnchainMetricVerifyOptions {
  const rpcUrl = process.env.ETHEREUM_RPC_URL?.trim();
  return rpcUrl ? { rpcUrl } : {};
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function extractRequestedContent(input: unknown, options: ContentExtractionOptions): Promise<Awaited<ReturnType<typeof contentExtraction>>> {
  const source = stringInput(input, "content") || stringInput(input, "source");
  const requested = stringInput(input, "fields").split(/[,;\n]/).map(item => item.trim()).filter(Boolean).slice(0, 20);
  let base: Awaited<ReturnType<typeof contentExtraction>>;
  let url = "";
  try {
    const parsed = new URL(source);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("unsupported protocol");
    url = parsed.toString();
    base = await contentExtraction(source, options);
  } catch {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
      return contentExtraction("", options);
    }
    const text = source.trim();
    const retrievedAt = new Date().toISOString();
    if (!text) return contentExtraction("", options);
    const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? null;
    const evidence = [normalizeEvidence({
      source_id: `user-content:${createHash("sha256").update(text).digest("hex").slice(0, 32)}`,
      source_type: "user-provided-content",
      title: title ?? "User-provided content",
      excerpt: text.slice(0, 1000),
      retrieved_at: retrievedAt
    })];
    base = {
      intent: "CONTENT_EXTRACTION", verdict: "confirmed", confidence: 0.6,
      answer: { source: "user-provided-content", content: text, content_type: "text/plain", title }, evidence,
      uncertainty: [{ code: "user_provided_source", message: "Extraction is limited to the supplied text; no external source or document was independently retrieved." }], retrieved_at: retrievedAt
    };
  }
  const answer = objectInput(base.answer);
  const content = typeof answer.content === "string" ? answer.content : "";
  const extracted = requested.flatMap(name => {
    const match = content.match(new RegExp(`(?:^|\\n)\\s*${escapeRegex(name)}\\s*[:=—-]\\s*([^\\n]+)`, "i"));
    return match?.[1] ? [{ name, value: match[1].trim() }] : [];
  });
  const summary = extracted.length
    ? extracted.map(item => `${item.name}: ${item.value}`).join("; ")
    : "No requested fields were found in the available text.";
  return {
    ...base,
    answer: { ...answer, url: url || (typeof answer.url === "string" ? answer.url : ""), entities: extracted, brief: summary.slice(0, 80) } as unknown as typeof base.answer
  };
}

export function createIntentHandlers(
  providers: IntentProviderDependencies = {}
): Partial<Record<VerityIntent, IntentHandler>> {
  return {
    FACT_CHECK: handler((input) => factCheck(stringInput(input, "claim"), providers.FACT_CHECK ?? (process.env.GOOGLE_FACT_CHECK_API_KEY ? { checkImpl: (claim) => googleFactCheckClaim(claim, process.env.GOOGLE_FACT_CHECK_API_KEY!) } : undefined))),
    RESEARCH_QUERY: handler((input) => researchQuery(stringInput(input, "query"), providers.RESEARCH_QUERY ?? defaultResearchQueryOptions())),
    RESEARCH_SYNTHESIS: handler(async (input) => {
      const value = objectInput(input);
      const question = stringInput(input, "question");
      const suppliedEvidence = Array.isArray(value.evidence) ? value.evidence as never[] : [];
      const options = providers.RESEARCH_SYNTHESIS ?? {};
      let evidence = suppliedEvidence;

      if (evidence.length === 0) {
        try {
          const search = options.searchImpl ?? defaultResearchSynthesisSearch;
          evidence = await search(question) as never[];
        } catch {
          const unavailable = await researchSynthesis(question, { ...options, evidence: [] });
          return {
            ...unavailable,
            uncertainty: [{
              code: "research_source_unavailable",
              message: "The configured research source could not be reached, so no evidence was available for synthesis."
            }]
          };
        }
      }

      const synthesis = options.synthesizeImpl ?? (async (query, sources) =>
        extractiveResearchSynthesis(query, sources as ResearchSource[]));
      const result = await researchSynthesis(question, {
        ...options,
        evidence: evidence as never,
        synthesizeImpl: synthesis
      });
      if (!options.synthesizeImpl && result.verdict === "confirmed") {
        return {
          ...result,
          verdict: "likely",
          confidence: Math.min(result.confidence, 0.7),
          uncertainty: [{
            code: "extractive_synthesis_only",
            message: "This is a deterministic collation of retrieved source excerpts, not a model-generated synthesis or independent verification."
          }]
        };
      }
      return result;
    }),
    NEWS_HEADLINES: handler((input) => newsHeadlines(stringInput(input, "topic"), providers.NEWS_HEADLINES ?? { fetchImpl: googleNewsWithGdeltFallback })),
    NEWS_SEARCH: handler((input) => newsSearch(stringInput(input, "query"), providers.NEWS_SEARCH ?? { searchImpl: googleNewsWithGdeltFallback })),
    WEB_SEARCH: handler((input) => webSearch(
      stringInput(input, "query"),
      providers.WEB_SEARCH ?? defaultWebSearchOptions()
    )),
    TWITTER_SEARCH: handler((input) => twitterSearch(
      stringInput(input, "query"),
      providers.TWITTER_SEARCH ?? defaultTwitterSearchOptions()
    )),
    SENTIMENT_ANALYSIS: handler((input) => sentimentAnalysis(
      stringInput(input, "text"),
      providers.SENTIMENT_ANALYSIS ?? defaultSentimentAnalysisOptions()
    )),
    SENTIMENT_ANALYSIS_GENERAL: handler((input) => sentimentAnalysisGeneral(
      input,
      providers.SENTIMENT_ANALYSIS ?? defaultSentimentAnalysisOptions()
    )),
    ONCHAIN_METRIC_VERIFY: handler((input) => {
      const value = objectInput(input);
      const options = providers.ONCHAIN_METRIC_VERIFY ?? defaultEthereumRpcOptions();
      return Object.hasOwn(value, "address") && Object.hasOwn(value, "block")
        ? onchainBalanceVerify(input, options)
        : onchainMetricVerify(input, options);
    }),
    SLA_COMPLIANCE: handler(async (input) => slaCompliance(input)),
    ACADEMIC_SEARCH: handler((input) => academicSearch(stringInput(input, "query"), providers.ACADEMIC_SEARCH ?? { searchImpl: crossrefSearch })),
    CONTENT_EXTRACTION: handler((input) => {
      const options = providers.CONTENT_EXTRACTION ?? { extractImpl: (source: string) => readUrl(source, process.env.JINA_API_KEY) };
      return Object.hasOwn(objectInput(input), "fields")
        ? extractRequestedContent(input, options)
        : contentExtraction(stringInput(input, "source"), options);
    }),
    CONTENT_VERIFICATION: handler((input) => contentVerification(
      stringInput(input, "content"),
      providers.CONTENT_VERIFICATION ?? defaultContentVerificationOptions()
    )),
    TEXT_AUTHENTICITY_CHECK: handler((input) => checkTextAuthenticity(stringInput(input, "text"), providers.TEXT_AUTHENTICITY_CHECK)),
    AI_TEXT_DETECTION: handler((input) => detectAiText(stringInput(input, "text"), providers.AI_TEXT_DETECTION ?? defaultAiTextDetectionOptions())),
    DEEPFAKE_DETECTION: handler((input) => detectDeepfake(stringInput(input, "input"), providers.DEEPFAKE_DETECTION)),
    MEDIA_AUTHENTICITY_CHECK: handler((input) => checkMediaAuthenticity(stringInput(input, "input"), providers.MEDIA_AUTHENTICITY_CHECK)),
    IMAGE_VERIFICATION: handler((input) => verifyImage(stringInput(input, "input"), providers.IMAGE_VERIFICATION)),
    VIDEO_VERIFICATION: handler((input) => verifyVideo(stringInput(input, "input"), providers.VIDEO_VERIFICATION)),
    CONTENT_MODERATION: handler((input) => moderateContent(stringInput(input, "text"), providers.CONTENT_MODERATION ?? defaultContentModerationOptions())),
    URL_SCAN: handler((input) => objectInput(input).__canonical_url_verdict === true
      ? checkUrlSafe(stringInput(input, "url"), providers.URL_SAFE)
      : scanUrl(stringInput(input, "url"), providers.URL_SCAN)),
    EMAIL_SECURITY: handler((input) => Object.hasOwn(objectInput(input), "record_type")
      ? lookupEmailDnsRecord(input, providers.EMAIL_SECURITY)
      : checkEmailSecurity(stringInput(input, "domain"), providers.EMAIL_SECURITY)),
    MALWARE_DETECTION: handler((input) => detectMalware(stringInput(input, "indicator"), providers.MALWARE_DETECTION ?? (process.env.MALWAREBAZAAR_AUTH_KEY ? { lookupImpl: (indicator, type) => malwareBazaarLookup(indicator, process.env.MALWAREBAZAAR_AUTH_KEY!) } : undefined))),
    CVE_LOOKUP: handler((input) => lookupCve(stringInput(input, "cve_id"), providers.CVE_LOOKUP)),
    CVE_LOOKUP_CVSS: handler((input) => cveLookupCvss(input, providers.CVE_LOOKUP)),
    SSL_VERIFICATION: handler((input) => {
      const value = objectInput(input);
      const port = typeof value.port === "number" ? value.port : 443;
      return verifySsl(stringInput(input, "hostname"), port, providers.SSL_VERIFICATION);
    }),
    URL_SAFE: handler((input) => checkUrlSafe(stringInput(input, "url"), providers.URL_SAFE)),
    THREAT_IP_REPUTATION: handler((input) => checkThreatIpReputation(stringInput(input, "ip_address") || stringInput(input, "ip"))),
    THREAT_INTELLIGENCE: handler((input) => lookupThreatIntelligence(input, providers.THREAT_INTELLIGENCE)),
    THREAT_INTELLIGENCE_INDICATOR: handler((input) => {
      const malware = providers.MALWARE_DETECTION ?? (process.env.MALWAREBAZAAR_AUTH_KEY
        ? { lookupImpl: (indicator: string) => malwareBazaarLookup(indicator, process.env.MALWAREBAZAAR_AUTH_KEY!) }
        : undefined);
      return threatIntelligenceIndicator(input, {
        otx: providers.THREAT_INTELLIGENCE ?? { timeoutMs: 4_000 },
        ...(malware ? { malware } : {}),
        ...(providers.URL_SAFE ? { url: providers.URL_SAFE } : {})
      } satisfies ThreatIndicatorOptions);
    }),
    PLAGIARISM_DETECTION: handler((input) => detectPlagiarism(input)),
    SECURITY_REVIEW: handler((input) => reviewSecurity(input)),
    REGRESSION_VERIFY: handler((input) => Object.hasOwn(objectInput(input), "change")
      ? verifyCanonicalRegression(input, providers.REGRESSION_VERIFY)
      : verifyRegression(input)),
    CODE_PATCH_VERIFY: handler((input) => verifyCodePatch(input)),
    VULNERABILITY_TRIAGE: handler(async (input) => triageVulnerabilities(input)),
    VULNERABILITY_TRIAGE_GENERAL: handler((input) => vulnerabilityTriageGeneral(input, providers.CVE_LOOKUP)),
    CODE_REVIEW: handler((input) => reviewCode(
      stringInput(input, "code") || stringInput(input, "source_code") || stringInput(input, "diff"),
      providers.CODE_REVIEW
    )),
    DNS_RECORD_LOOKUP: handler((input) => {
      const value = objectInput(input);
      const recordType = typeof value.record_type === "string"
        ? value.record_type.toUpperCase()
        : "A";
      return lookupDnsRecord(stringInput(input, "hostname"), recordType as never, providers.DNS_RECORD_LOOKUP);
    })
  };
}

export const INTENT_HANDLERS = createIntentHandlers();
