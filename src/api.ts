import type { IncomingMessage, ServerResponse } from "node:http";
import type { VerityIntent } from "./intents/catalogue.js";
import type { VerityResponse } from "./contracts/verity-response.js";
import { canonicalInputToLocal, resolveTelegraphIntent, validateCanonicalInput } from "./intents/canonical-routing.js";

export interface IntentRequest {
  intent: string;
  input: unknown;
}

export class IntentRequestRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntentRequestRejectedError";
  }
}

export class IntentProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IntentProviderUnavailableError";
  }
}

export type IntentHandler = (
  input: unknown
) => Promise<VerityResponse>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => asRecord(item) !== null) : [];
}

function safeBrief(items: Array<{ title: string; excerpt: string }>): string {
  return items.slice(0, 3).map((item, index) => `${index + 1}. ${item.title}: ${item.excerpt}`)
    .join(" ").slice(0, 1200);
}

function canonicalBrief(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (normalized.length <= 80) return normalized;
  return `${normalized.slice(0, 77).trimEnd()}...`;
}

function evidenceBrief(response: VerityResponse): string {
  return safeBrief(response.evidence.map((item) => ({
    title: item.title ?? item.source_id,
    excerpt: item.excerpt ?? "No excerpt was provided by the source."
  })));
}

function sourceFields(response: VerityResponse): { source_count: number; sources: string[] } {
  const sources = [...new Set(response.evidence.map((item) => item.url ?? item.title ?? item.source_id))];
  return { source_count: sources.length, sources };
}

function adaptCanonicalResponse(
  intent: string,
  response: VerityResponse,
  canonicalInput?: unknown
): VerityResponse {
  const answer = asRecord(response.answer);
  if (!answer) return response;

  if (intent === "FACT_CHECK_GENERAL") {
    const sources = [...new Set(response.evidence.map((item) => item.url ?? item.title ?? item.source_id))];
    const claim = typeof answer.claim === "string" ? answer.claim : "";
    const localVerdict = typeof answer.verdict === "string" ? answer.verdict.toLowerCase() : "unverified";
    const claimVerdict = ({
      true: "True",
      mostly_true: "Mostly True",
      misleading: "Misleading",
      mostly_false: "Mostly False",
      false: "False",
      mixed: "Mixed",
      unverified: "Unverified"
    } as Record<string, string>)[localVerdict] ?? "Unverified";
    const reasoning = typeof answer.explanation === "string" ? answer.explanation : "";
    return {
      ...response,
      answer: { claim, verdict: claimVerdict, reasoning, sources },
      details: answer,
      claim,
      reasoning,
      sources
    };
  }

  if (intent === "CODE_REVIEW_GENERAL") {
    if (response.verdict === "rejected") {
      throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "Provide code or a diff to review.");
    }
    const findings = rows(answer.findings);
    const decision = findings.some((finding) => finding.severity === "high" || finding.severity === "medium")
      ? "Request changes"
      : "Comment";
    const reviewStatus = answer.review_status === "unavailable";
    const summary = reviewStatus
      ? "The supplied source could not be retrieved or reviewed. No findings were produced; this is not an approval."
      : findings.length === 0
        ? "No configured static heuristic matched the reviewed source. This is not an approval or proof that the code is safe."
      : `Static heuristic review found ${findings.length} potential issue(s). Review each finding in context; this is not a full semantic or security audit.`;
    return {
      ...response,
      answer: { verdict: decision, findings, summary },
      details: answer,
      canonical_verdict: decision,
      findings,
      summary
    };
  }

  if (intent === "SECURITY_REVIEW_GENERAL") {
    if (response.verdict === "rejected") {
      throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "Provide source code or configuration text to review.");
    }
    const issues = rows(answer.findings);
    const packageLookup = asRecord(answer.package_lookup);
    const siteLookup = asRecord(answer.site_lookup);
    const packageInfo = asRecord(packageLookup?.package);
    const advisoryIds = Array.isArray(packageLookup?.advisory_ids)
      ? packageLookup.advisory_ids.filter((item): item is string => typeof item === "string")
      : [];
    const issueCategories = [...new Set([
      ...issues.flatMap((finding) => typeof finding.rule_id === "string" ? [finding.rule_id] : []),
      ...advisoryIds
    ])];
    const severityRank = (finding: Record<string, unknown>) => ({ critical: 4, high: 3, medium: 2, low: 1 }[String(finding.severity).toLowerCase()] ?? 0);
    const strongest = issues.reduce((max, item) => Math.max(max, severityRank(item)), 0);
    const packageStatus = packageLookup?.status;
    const advisoryCount = typeof packageLookup?.advisory_count === "number" && Number.isFinite(packageLookup.advisory_count)
      ? Math.max(0, Math.trunc(packageLookup.advisory_count))
      : advisoryIds.length;
    const packageName = typeof packageInfo?.name === "string" ? packageInfo.name : "package";
    const packageVersion = typeof packageInfo?.version === "string" ? packageInfo.version : "unknown version";
    const packageEcosystem = typeof packageInfo?.ecosystem === "string" ? packageInfo.ecosystem : "unknown ecosystem";
    const packageTarget = `${packageEcosystem} ${packageName}@${packageVersion}`;
    const packageSeverity = String(packageLookup?.highest_severity ?? "unknown").toLowerCase();
    const packageHigh = packageSeverity === "critical" || packageSeverity === "high";
    const totalIssues = issues.length + advisoryCount;
    const siteStatus = siteLookup?.status;
    const siteIsHttp = issues.some(finding => finding.rule_id === "site-cleartext-http");
    const verdict = siteStatus
      ? siteStatus === "observed"
        ? siteIsHttp
          ? "Insecure"
          : issues.length === 0
            ? "Secure"
            : "Needs changes"
        : "Needs changes"
      : packageStatus === "unavailable"
        ? "Needs changes"
        : strongest >= 3 || packageHigh
          ? "Insecure"
          : packageStatus === "no_matches" && issues.length === 0
            ? "Secure"
            : "Needs changes";
    let summary: string;
    if (packageStatus === "matched") {
      const displayedIds = advisoryIds.slice(0, 12);
      const ids = displayedIds.join(", ");
      const additionalListedIds = Math.max(0, advisoryIds.length - displayedIds.length);
      const omittedRecords = Math.max(0, advisoryCount - advisoryIds.length);
      const overflow = additionalListedIds || omittedRecords
        ? `; ${additionalListedIds} more identifier(s) are in issues${omittedRecords ? ` and ${omittedRecords} record(s) were omitted from the response limit` : ""}`
        : "";
      summary = `OSV returned ${advisoryCount} known advisory record(s) for ${packageTarget}${ids ? `: ${ids}${overflow}` : ""}. This is a package-version lookup only; it does not assess application code or runtime configuration.`;
    } else if (packageStatus === "no_matches") {
      summary = `OSV returned no known advisory records for ${packageTarget} at ${String(packageLookup?.retrieved_at ?? "the lookup time")}. This is limited to OSV data and does not prove the package or application is secure.`;
    } else if (packageStatus === "unavailable") {
      summary = `The OSV lookup for ${packageTarget} could not be completed. No clean result was inferred and the vulnerability count is not a confirmed zero.`;
    } else if (siteStatus === "observed") {
      const checkedUrl = typeof siteLookup?.url === "string" ? siteLookup.url : "the requested site";
      const checkedAt = typeof siteLookup?.retrieved_at === "string" ? siteLookup.retrieved_at : "the observation time";
      const redirect = typeof siteLookup?.http_status === "number" && siteLookup.http_status >= 300 && siteLookup.http_status < 400
        ? " The response redirected; the destination was not followed."
        : "";
      summary = `A bounded HTTP/TLS and selected security-header snapshot of ${checkedUrl} at ${checkedAt} found ${issues.length} potential configuration weakness(es). This did not inspect source code, dependencies, authenticated pages, or application behavior.${redirect}`;
    } else if (siteStatus === "unavailable") {
      const checkedUrl = typeof siteLookup?.url === "string" ? siteLookup.url : "the requested site";
      summary = `A bounded HTTP/TLS observation of ${checkedUrl} could not be completed. No vulnerability count could be confirmed; the numeric zero is not a clean security result.`;
    } else {
      summary = issues.length === 0
        ? "No configured static security heuristic matched. This limited source-text scan cannot certify the target as secure; use a complete code, dependency, and runtime review."
        : `The static heuristic scan found ${issues.length} potential issue(s). Findings need manual validation; no dependency or remote-target scan was performed.`;
    }
    if (packageStatus && issues.length > 0) {
      summary += ` Static source heuristics also flagged ${issues.length} potential issue(s).`;
    }
    return {
      ...response,
      answer: {
        verdict,
        vulnerability_count: totalIssues,
        issues: issueCategories,
        summary
      },
      details: answer,
      canonical_verdict: verdict,
      vulnerability_count: totalIssues,
      issues: issueCategories,
      summary
    };
  }

  if (["RESEARCH_QUERY_GENERAL", "RESEARCH_SYNTHESIS_GENERAL"].includes(intent)) {
    const canonicalAnswer = intent === "RESEARCH_SYNTHESIS_GENERAL"
      ? (typeof answer.synthesis === "string" ? answer.synthesis.trim() : "")
      : evidenceBrief(response);
    const answerText = canonicalAnswer || evidenceBrief(response);
    return {
      ...response,
      answer: answerText,
      details: answer,
      ...sourceFields(response),
      brief: canonicalBrief(
        intent === "RESEARCH_SYNTHESIS_GENERAL" && Array.isArray(answer.key_points) && typeof answer.key_points[0] === "string"
          ? answer.key_points[0]
          : answerText
      ),
      ...(typeof answer.query === "string" ? { query: answer.query } : {}),
      ...(typeof answer.question === "string" ? { query: answer.question } : {})
    };
  }

  if (intent === "NEWS_SEARCH_GENERAL") {
    const results = rows(answer.results);
    const lead = results[0];
    const leadTitle = typeof lead?.title === "string" ? lead.title.trim() : "";
    const leadExcerpt = typeof lead?.excerpt === "string" ? lead.excerpt.trim() : "";
    const text = leadExcerpt || leadTitle || "No current news results were returned for this query.";
    const sources = [...new Set(response.evidence.map((item) => item.url ?? item.title ?? item.source_id))];
    const firstSentence = text.match(/^(.+?[.!?])(?:\s|$)/)?.[1] ?? text;
    const brief = canonicalBrief(firstSentence);
    return {
      ...response,
      answer: text,
      details: answer,
      result_count: sources.length,
      sources,
      brief
    };
  }

  if (intent === "WEB_SEARCH_GENERAL") {
    const text = evidenceBrief(response);
    const sources = [...new Set(response.evidence.map((item) => item.url ?? item.title ?? item.source_id))];
    return {
      ...response,
      answer: text,
      details: answer,
      sources,
      brief: canonicalBrief(text)
    };
  }

  if (intent === "NEWS_HEADLINES_GENERAL") {
    const headlineRows = rows(answer.headlines);
    const headlines = headlineRows.map((headline) => typeof headline.title === "string" ? headline.title : "");
    const urls = headlineRows.map((headline) => typeof headline.url === "string" ? headline.url : "");
    const validDates = headlineRows.flatMap((headline) => {
      const date = headline.published_at;
      return typeof date === "string" && Number.isFinite(Date.parse(date)) ? [new Date(date).toISOString()] : [];
    }).sort();
    const window = validDates.length > 0
      ? `Returned headline publication dates: ${validDates[0]} through ${validDates[validDates.length - 1]}.`
      : "Latest available feed items; publisher time bounds were unavailable.";
    const topHeadline = headlines[0] ?? "";
    const brief = safeBrief(headlineRows.map((headline) => ({
      title: typeof headline.title === "string" ? headline.title : "Untitled headline",
      excerpt: typeof headline.published_at === "string" ? headline.published_at : "Publisher timestamp unavailable."
    })));
    return {
      ...response,
      answer: brief,
      details: answer,
      topic: typeof answer.topic === "string" ? answer.topic : "",
      headlines,
      urls,
      window,
      top_headline: topHeadline,
      brief: canonicalBrief(brief)
    };
  }

  if (intent === "TWITTER_SEARCH_GENERAL") {
    const posts = rows(answer.results);
    const postTexts = posts.map((post) => typeof post.text === "string" ? post.text : "");
    const authors = posts.map((post) => typeof post.author_username === "string" ? post.author_username : "");
    const urls = posts.map((post) => typeof post.url === "string" ? post.url : "");
    const brief = safeBrief(posts.map((post) => ({
      title: typeof post.author_username === "string" ? `@${post.author_username}` : "Public X post",
      excerpt: typeof post.text === "string" ? post.text : "Post text unavailable."
    })));
    return {
      ...response,
      answer: brief,
      details: answer,
      posts: postTexts,
      authors,
      urls,
      brief: canonicalBrief(brief)
    };
  }

  if (intent === "ACADEMIC_SEARCH_GENERAL") {
    const papers = rows(answer.results);
    const dois = [...new Set(papers.flatMap((paper) => {
      const sourceId = typeof paper.source_id === "string" ? paper.source_id : "";
      const fromId = sourceId.match(/^doi:(10\.\d{4,9}\/\S+)$/i)?.[1];
      if (fromId) return [fromId];
      if (typeof paper.url === "string") {
        try {
          const parsed = new URL(paper.url);
          if (parsed.hostname.toLowerCase() === "doi.org") {
            const doi = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
            if (/^10\.\d{4,9}\/\S+$/i.test(doi)) return [doi];
          }
        } catch {
          // A malformed link is not represented as a DOI.
        }
      }
      return [];
    }))];
    const text = safeBrief(papers.map((paper) => ({
      title: typeof paper.title === "string" ? paper.title : "Untitled scholarly work",
      excerpt: typeof paper.abstract === "string" && paper.abstract.trim()
        ? paper.abstract.trim()
        : "No abstract was provided by the source."
    })));
    return {
      ...response,
      answer: text,
      details: answer,
      query: typeof answer.query === "string" ? answer.query : "",
      paper_titles: papers.flatMap((paper) => typeof paper.title === "string" ? [paper.title] : []),
      dois,
      total_matches: typeof answer.total_matches === "number" ? answer.total_matches : papers.length,
      brief: canonicalBrief(text)
    };
  }

  if (intent === "CVE_LOOKUP_CVSS") {
    const details = asRecord(response.details) ?? {};
    const cvss = asRecord(details.cvss) ?? {};
    const score = cvss.base_score;
    const severity = typeof cvss.severity === "string" ? cvss.severity.toUpperCase() : "";
    const requestedId = asRecord(canonicalInput)?.cve_id;
    const cveId = typeof details.cve_id === "string" ? details.cve_id : typeof requestedId === "string" ? requestedId : "";
    const description = typeof details.description === "string" ? details.description : "";
    const publishedAt = typeof details.published_at === "string" ? details.published_at : "";
    const references = rows(details.references).flatMap((item) => typeof item.url === "string" ? [item.url] : []);
    if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 10 || !cveId) {
      throw new IntentProviderUnavailableError("NVD did not provide the CVE identifier and numeric CVSS v3 base score required by this Intent.");
    }
    const published = Number.isFinite(Date.parse(publishedAt))
      ? new Date(publishedAt).toISOString().slice(0, 10)
      : undefined;
    const severityValue = (["NONE", "LOW", "MEDIUM", "HIGH", "CRITICAL"] as const)
      .find(value => value === severity) ?? (score === 0 ? "NONE"
        : score < 4 ? "LOW"
          : score < 7 ? "MEDIUM"
            : score < 9 ? "HIGH" : "CRITICAL");
    const answer = {
      cve_id: cveId,
      cvss_score: score,
      score_version: typeof cvss.version === "string" ? cvss.version : "3.1",
      source: "NVD",
      retrieved_at: response.retrieved_at,
      severity: severityValue,
      ...(description ? { description: description.slice(0, 1000) } : {}),
      ...(published ? { published } : {}),
      references
    };
    return { ...response, answer, ...answer };
  }

  if (intent === "ONCHAIN_METRIC_VERIFY_GENERAL" && response.verdict !== "confirmed") {
    if (response.verdict !== "insufficient_evidence") {
      throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "The requested block-pinned Ethereum balance is unavailable.");
    }
    const input = asRecord(canonicalInput) ?? {};
    const chain = typeof input.chain === "string" ? input.chain : "ethereum";
    const metric = typeof input.metric === "string" ? input.metric : "balance";
    return {
      ...response,
      answer: {
        address: typeof input.address === "string" ? input.address : "",
        block: typeof input.block === "number" ? String(input.block) : typeof input.block === "string" ? input.block : "",
        chain,
        metric,
        balance_gwei: null
      },
      details: answer
    };
  }

  if (intent === "CONTENT_EXTRACTION_GENERAL") {
    const content = typeof answer.content === "string" ? answer.content : "";
    const title = typeof answer.title === "string" ? answer.title : "";
    const url = typeof answer.url === "string" ? answer.url : typeof answer.source === "string" ? answer.source : "";
    const entities = rows(answer.entities);
    const brief = canonicalBrief(typeof answer.brief === "string" ? answer.brief : content);
    return {
      ...response,
      answer: { title, content, url, entities, brief },
      details: answer,
      title,
      content,
      url,
      entities,
      brief
    };
  }

  if (intent === "CONTENT_VERIFICATION_GENERAL") {
    const signal = answer.signal;
    const verdict = signal === "verified" ? "Verified"
      : signal === "false" ? "False"
        : signal === "misleading" ? "Misleading"
          : signal === "mismatch" ? "Unverified" : "Inconclusive";
    const explanation = typeof answer.explanation === "string" ? answer.explanation : "The available evidence did not establish a conclusion.";
    const evidence = [...new Set(response.evidence.map((item) => item.url ?? item.title ?? item.source_id))];
    return {
      ...response,
      answer: { verdict, confidence: response.confidence, answer: explanation, evidence },
      details: answer,
      canonical_verdict: verdict,
      confidence: signal === "indeterminate" ? 0 : response.confidence,
      sources: evidence
    };
  }

  if (intent === "TEXT_AUTHENTICITY_CHECK_GENERAL") {
    const signal = answer.signal;
    const verdict = signal === "consistent" ? "Likely authentic" : signal === "inconsistent" ? "Likely fabricated" : "Unverifiable";
    const reasons = Array.isArray(answer.indicators) ? answer.indicators.filter((item): item is string => typeof item === "string") : [];
    return { ...response, answer: { verdict, reasons, confidence: response.confidence }, details: answer, canonical_verdict: verdict, reasons };
  }

  if (intent === "AI_TEXT_DETECTION_GENERAL") {
    const signal = answer.signal;
    const probability = typeof answer.ai_probability === "number" ? answer.ai_probability : null;
    if (signal === "indeterminate" || probability === null) {
      const failure = response.uncertainty[0];
      if (failure?.code?.startsWith("pangram_")) {
        throw new IntentProviderUnavailableError(failure.message);
      }
      throw new IntentRequestRejectedError(failure?.message ?? "The configured detector did not provide a usable classification and probability.");
    }
    const verdict = signal === "mixed" ? "Mixed" : signal === "ai_likely" ? "Likely AI-generated" : "Likely human";
    const cues = Array.isArray(answer.indicators) ? answer.indicators.filter((item): item is string => typeof item === "string") : [];
    return { ...response, answer: { verdict, ai_likelihood: probability, cues }, details: answer, canonical_verdict: verdict, ai_likelihood: probability, cues };
  }

  if (["DEEPFAKE_DETECTION_GENERAL", "MEDIA_AUTHENTICITY_CHECK_GENERAL", "IMAGE_VERIFICATION_GENERAL", "VIDEO_VERIFICATION_GENERAL"].includes(intent)) {
    const signal = answer.signal;
    const manipulated = signal === "manipulated_likely" || signal === "provenance_inconsistent" || signal === "mismatch";
    const authentic = signal === "authentic_likely" || signal === "provenance_consistent" || signal === "verified";
    const verdict = manipulated ? "Likely manipulated" : authentic ? "Likely authentic" : "Inconclusive";
    const indicators = Array.isArray(answer.indicators) ? answer.indicators.filter((item): item is string => typeof item === "string") : [];
    const evidence = [...new Set([...response.evidence.map((item) => item.url ?? item.title ?? item.source_id), ...indicators])];
    const summary = response.uncertainty[0]?.message ?? (indicators.join(" ") || "The configured verifier returned no explanation.");
    return { ...response, answer: { verdict, confidence: authentic || manipulated ? response.confidence : 0, evidence, summary }, details: answer, canonical_verdict: verdict };
  }

  if (intent === "CONTENT_MODERATION_GENERAL") {
    if (response.verdict === "insufficient_evidence" || response.verdict === "rejected") {
      throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "A configured moderation classifier is required.");
    }
    const findings = rows(answer.findings);
    const categories = [...new Set(findings.filter((finding) => finding.category !== "benign" &&
      (finding.flagged === true || (finding.flagged !== false && typeof finding.score === "number" && finding.score >= 0.5)))
      .map((finding) => String(finding.category)))];
    const flagged = answer.flagged === true;
    const verdict = flagged ? "Flagged" : "Safe";
    const reason = categories.length ? `Flagged categories: ${categories.join(", ")}.` : "The configured classifier found no policy category above its threshold.";
    return { ...response, answer: { verdict, flagged, categories, reason }, details: answer, canonical_verdict: verdict, flagged, categories, reason };
  }

  if (intent === "SSL_VERIFICATION_CERT") {
    const certificateRejected = response.uncertainty.some(item => item.code === "certificate_not_authorized");
    const certificateValid = response.verdict === "confirmed"
      ? true
      : certificateRejected
        ? false
        : undefined;
    if (certificateValid === undefined) {
      if (response.verdict === "uncertain" || response.verdict === "insufficient_evidence") {
        return {
          ...response,
          verdict: "insufficient_evidence",
          confidence: 0,
          answer: {
            host: typeof answer.hostname === "string" ? answer.hostname : "",
            assessment: "unavailable",
            summary: "The TLS connection did not provide enough evidence to determine certificate validity."
          },
          details: answer
        };
      }
      throw new IntentRequestRejectedError(
        response.uncertainty[0]?.message ?? "The certificate could not be verified."
      );
    }
    return {
      ...response,
      answer: {
        ...answer,
        host: answer.hostname,
        certificate_valid: certificateValid
      },
      certificate_valid: certificateValid
    };
  }

  if (intent === "DNS_RECORD_LOOKUP_GENERAL") {
    const records = Array.isArray(answer.records) ? answer.records : null;
    let hasRecord: boolean;
    if (response.verdict === "confirmed" && records) {
      hasRecord = records.length > 0;
    } else if (response.verdict === "not_found") {
      hasRecord = false;
    } else {
      throw new IntentRequestRejectedError(
        response.uncertainty[0]?.message ?? "The DNS record could not be verified."
      );
    }
    return {
      ...response,
      answer: {
        ...answer,
        name: answer.hostname,
        has_record: hasRecord
      },
      has_record: hasRecord
    };
  }

  if (intent === "URL_SAFE_GENERAL") {
    if (response.verdict === "rejected") throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "Provide a valid HTTP(S) URL.");
    const matches = rows(answer.matches);
    const unavailable = response.verdict === "insufficient_evidence";
    const verdict = unavailable ? "Unknown" : matches.length > 0 ? "Malicious" : "Unknown";
    const detections = new Set(matches.flatMap(match => typeof match.source === "string" ? [match.source] : [])).size;
    const provider = typeof answer.provider === "string" ? answer.provider : "checked reputation feeds";
    const url = typeof answer.normalized_url === "string" ? answer.normalized_url : typeof answer.input_url === "string" ? answer.input_url : "";
    const summary = unavailable
      ? "The reputation provider did not return a usable result."
      : matches.length > 0
        ? `${provider} returned threat-match evidence; this is a source report, not independent proof of harmful activity.`
        : `No match was found in the checked feed(s) (${provider}). This does not establish that the URL is safe.`;
    return { ...response, answer: { url, verdict, detections, summary }, details: answer, url, canonical_verdict: verdict, detections, summary };
  }

  if (intent === "MALWARE_DETECTION_HASH") {
    if (response.verdict === "rejected") {
      throw new IntentRequestRejectedError(response.uncertainty[0]?.message ?? "A usable hash reputation result is unavailable.");
    }
    const matches = rows(answer.matches);
    const indicator = typeof answer.indicator === "string" ? answer.indicator : "";
    if (response.verdict === "insufficient_evidence" || answer.known_malicious !== true || matches.length === 0) {
      const unavailable = response.verdict === "insufficient_evidence";
      return {
        ...response,
        verdict: "insufficient_evidence",
        confidence: 0,
        answer: {
          indicator,
          assessment: unavailable ? "unavailable" : "inconclusive",
          detections: 0,
          summary: unavailable
            ? "The configured hash reputation provider did not return a usable result."
            : "No match was returned by the queried hash feed. This does not establish that the file is benign."
        },
        details: answer,
        uncertainty: response.uncertainty.length
          ? response.uncertainty
          : [{ code: "hash_feed_no_match", message: "No match was returned by the queried feed; this does not establish that the file is benign." }]
      };
    }
    return { ...response, answer: { malicious: true }, details: answer, malicious: true };
  }

  if (intent === "CODE_PATCH_VERIFY_GENERAL") {
    const localConclusion = answer.conclusion;
    const checks = rows(answer.checks);
    const hasPending = localConclusion === "pending";
    const failedCheck = checks.find((check) => check.status === "completed" && !["success", "neutral", "skipped"].includes(String(check.conclusion)));
    const successChecks = checks.filter((check) => check.status === "completed" && check.conclusion === "success");
    const inconclusiveCheck = checks.find((check) => check.status === "completed" && ["neutral", "skipped"].includes(String(check.conclusion)));
    const conclusion = hasPending
      ? "pending"
      : failedCheck
        ? (["cancelled", "timed_out", "failure"].includes(String(failedCheck.conclusion)) ? String(failedCheck.conclusion) : "failure")
        : inconclusiveCheck
          ? String(inconclusiveCheck.conclusion)
          : successChecks.length
            ? "success"
            : "inconclusive";
    const commit = typeof answer.commit_sha === "string" ? answer.commit_sha : "";
    const repository = typeof answer.repository === "string" ? answer.repository : "";
    const pipeline = response.evidence.find((item) => item.url)?.url ?? (repository ? `https://github.com/${repository}/actions` : "");
    const evidenceUnavailable = localConclusion === "no_checks" || !checks.length ||
      ((localConclusion === "inconclusive" && !inconclusiveCheck) || conclusion === "inconclusive");
    if (evidenceUnavailable) {
      // The live canonical schema has no "inconclusive" enum value. Use its
      // neutral outcome for unavailable evidence and preserve the reason in
      // the response uncertainty/details fields.
      const canonicalAnswer = { conclusion: "neutral", passed: false, commit, pipeline };
      return { ...response, answer: canonicalAnswer, details: answer, ...canonicalAnswer };
    }
    const passed = conclusion === "success";
    const canonicalAnswer = { conclusion, passed, commit, pipeline };
    return { ...response, answer: canonicalAnswer, details: answer, ...canonicalAnswer };
  }

  if (intent === "URL_SCAN_VERDICT") {
    const matches = rows(answer.matches);
    const requestedUrl = asRecord(canonicalInput)?.url;
    const url = typeof answer.normalized_url === "string"
      ? answer.normalized_url
      : typeof requestedUrl === "string" ? requestedUrl : "";
    const provider = typeof answer.provider === "string" ? answer.provider : "checked reputation feeds";
    if (response.verdict === "rejected") {
      const message = response.uncertainty[0]?.message ?? "The requested URL could not be checked by the configured reputation feeds.";
      return {
        ...response,
        verdict: "insufficient_evidence",
        confidence: 0,
        answer: {
          safe: false,
          assessment: "invalid_or_unsupported",
          checked_url: url,
          provider,
          matches,
          detections: 0,
          checked_at: response.retrieved_at,
          summary: "No URL reputation determination was completed. The URL is not verified safe."
        },
        details: { provider, checked_url: url, matches, assessment: "invalid_or_unsupported" },
        uncertainty: [{ code: "url_reputation_input_invalid", message }],
        safe: false
      };
    }
    if (response.verdict === "not_found" && matches.length === 0) {
      const partialFailure = response.uncertainty.some(item => item.code === "partial_feed_unavailable");
      const safe = !partialFailure;
      const message = partialFailure
        ? `At least one configured reputation feed was unavailable. No match in the remaining queried list(s) (${provider}) does not establish that the URL is safe.`
        : `No match in the queried lists at retrieval time (${provider}). This is not proof that the URL is safe or harmless.`;
      return {
        ...response,
        verdict: partialFailure ? "insufficient_evidence" : "uncertain",
        confidence: 0,
        answer: {
          safe,
          assessment: partialFailure ? "unavailable" : "no_match",
          checked_url: url,
          provider,
          matches,
          detections: 0,
          checked_at: response.retrieved_at,
          summary: partialFailure
            ? `At least one URL reputation feed was unavailable. No match in the remaining checked feeds (${provider}) does not establish that the URL is safe.`
            : `No match was found in the checked URL reputation feeds (${provider}) at retrieval time. This is a no-match result, not a guarantee that the URL is safe.`
        },
        details: {
          provider,
          checked_url: url,
          matches,
          assessment: partialFailure ? "partial_lookup_unavailable" : "no_match_on_checked_lists",
          scope: partialFailure
            ? `At least one configured feed was unavailable; no match in the remaining feed(s) (${provider}) is inconclusive.`
            : `No match in the checked feeds (${provider}) at retrieval time; no safety guarantee is made.`
        },
        uncertainty: [
          { code: partialFailure ? "partial_feed_no_match" : "feed_non_match_not_a_guarantee", message },
          ...response.uncertainty.filter(item => item.code !== "feed_non_match_is_not_a_guarantee")
        ],
        safe
      };
    }
    if (response.verdict === "insufficient_evidence" || matches.length === 0) {
      const unavailable = response.verdict === "insufficient_evidence";
      return {
        ...response,
        verdict: "insufficient_evidence",
        confidence: 0,
        answer: {
          safe: false,
          checked_url: url,
          provider,
          matches,
          assessment: unavailable ? "unavailable" : "inconclusive",
          detections: matches.length,
          checked_at: response.retrieved_at,
          summary: unavailable
            ? "The configured URL reputation feeds did not return a usable result."
            : `No match was found in the checked feeds (${provider}). The URL is not verified safe.`
        },
        details: { provider, checked_url: url, matches, assessment: unavailable ? "unavailable" : "inconclusive", scope: "A no-match is not a guarantee of harmlessness." },
        uncertainty: response.uncertainty.length
          ? response.uncertainty
          : [{ code: "feed_non_match_inconclusive", message: "No match was returned by the queried feed; this does not establish that the URL is safe." }],
        safe: false
      };
    }
    return {
      ...response,
      answer: {
        safe: false,
        assessment: "flagged",
        checked_url: url,
        provider,
        matches,
        detections: matches.length,
        checked_at: response.retrieved_at,
        summary: `A threat match was returned by the checked URL reputation feeds (${provider}).`
      },
      details: { provider, checked_url: url, matches, scope: "A positive feed match is evidence of a threat; a no-match is inconclusive." },
      safe: false
    };
  }

  if (intent === "SLA_COMPLIANCE_GENERAL") {
    const input = asRecord(canonicalInput) ?? {};
    const service = typeof input.service === "string" ? input.service : "";
    const period = typeof input.period === "string" ? input.period : "";
    return {
      ...response,
      verdict: "insufficient_evidence",
      confidence: 0,
      answer: {
        service,
        period,
        assessment: "unavailable",
        summary: "No historical monitoring source or authoritative SLA target is configured, so uptime and compliance cannot be verified."
      },
      details: answer,
      uncertainty: [{
        code: "sla_history_unavailable",
        message: "No historical monitoring source or authoritative service target is configured. No uptime percentage or compliance result was inferred."
      }]
    };
  }

  if (intent === "REGRESSION_VERIFY_GENERAL") {
    const regressionFound = answer.regression_found === true;
    const verdict = answer.verdict === "pass" || answer.verdict === "fail" || answer.verdict === "inconclusive"
      ? answer.verdict
      : "inconclusive";
    const failingTests = Array.isArray(answer.failing_tests)
      ? answer.failing_tests.filter((item): item is string => typeof item === "string")
      : [];
    const summary = typeof answer.summary === "string" ? answer.summary : "The available CI evidence was insufficient to assess this change.";
    return {
      ...response,
      answer: { regression_found: regressionFound, verdict, failing_tests: failingTests, summary },
      regression_found: regressionFound,
      failing_tests: failingTests,
      summary,
      canonical_verdict: verdict,
      details: answer
    };
  }

  if (intent === "EMAIL_SECURITY_GENERAL") {
    const rejected = response.verdict === "rejected";
    const hasLookupResult = typeof answer.lookup_ok === "boolean";
    const lookupOk = !rejected && answer.lookup_ok === true;
    const canonicalAnswer = hasLookupResult
      ? { ...answer, lookup_ok: lookupOk }
      : answer;
    return {
      ...response,
      ...(rejected ? { verdict: "insufficient_evidence" as const, confidence: 0 } : {}),
      answer: canonicalAnswer,
      details: answer,
      ...(hasLookupResult ? { lookup_ok: lookupOk } : {})
    };
  }

  return response;
}

export interface VerityRouter {
  dispatch(request: IntentRequest): Promise<VerityResponse | null>;
}

export function createIntentRouter(
  handlers: Partial<Record<VerityIntent, IntentHandler>>
): VerityRouter {
  return {
    async dispatch(request) {
      const resolved = resolveTelegraphIntent(request.intent);
      if (!resolved) return null;

      const handler = handlers[resolved.localIntent];
      if (!handler) return null;

      const canonicalInputError = resolved.canonicalIntent
        ? validateCanonicalInput(resolved.canonicalIntent, request.input)
        : null;
      if (canonicalInputError && !["EMAIL_SECURITY_GENERAL", "CODE_PATCH_VERIFY_GENERAL"].includes(resolved.canonicalIntent ?? "")) {
        throw new IntentRequestRejectedError(canonicalInputError);
      }

      let result: VerityResponse;
      if (canonicalInputError && resolved.canonicalIntent === "EMAIL_SECURITY_GENERAL") {
        // The canonical output is a single lookup_ok boolean. A missing or
        // malformed request cannot establish a successful DNS lookup, so
        // return a schema-valid false result instead of an HTTP 422.
        result = {
          intent: resolved.canonicalIntent,
          verdict: "insufficient_evidence",
          confidence: 0,
          answer: { lookup_ok: false },
          evidence: [],
          uncertainty: [{ code: "invalid_dns_request", message: canonicalInputError }],
          retrieved_at: new Date().toISOString()
        };
      } else if (canonicalInputError && resolved.canonicalIntent === "CODE_PATCH_VERIFY_GENERAL") {
        // A missing or malformed patch reference cannot establish a CI result.
        // The canonical contract supports neutral, so return that explicit
        // abstention instead of dropping the request with HTTP 422.
        result = {
          intent: resolved.canonicalIntent,
          verdict: "insufficient_evidence",
          confidence: 0,
          answer: {
            repository: "",
            commit_sha: "",
            total_checks: 0,
            successful: 0,
            failed: 0,
            pending: 0,
            conclusion: "no_checks",
            checks: []
          },
          evidence: [],
          uncertainty: [{ code: "invalid_patch_request", message: canonicalInputError }],
          retrieved_at: new Date().toISOString()
        };
      } else {
        const input = resolved.canonicalIntent
          ? canonicalInputToLocal(resolved.canonicalIntent, request.input)
          : request.input;
        result = await handler(input);
      }
      if (resolved.canonicalIntent) {
        const canonicalResult = adaptCanonicalResponse(resolved.canonicalIntent, result, request.input);
        canonicalResult.intent = resolved.canonicalIntent;
        // Telegraph's intent reader consumes named answer fields. Keep the
        // normalized envelope and mirror answer fields for canonical parsing.
        if (canonicalResult.answer !== null && typeof canonicalResult.answer === "object" && !Array.isArray(canonicalResult.answer)) {
          for (const [name, value] of Object.entries(canonicalResult.answer)) {
            if (!Object.hasOwn(canonicalResult, name)) {
              (canonicalResult as unknown as Record<string, unknown>)[name] = value;
            }
          }
        }
        return canonicalResult;
      }
      return result;
    }
  };
}

export async function readJsonBody(
  request: IncomingMessage,
  maxBytes = 1_048_576
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;

    if (size > maxBytes) {
      throw new Error("request_body_too_large");
    }

    chunks.push(buffer);
  }

  if (size === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

export function requestToIntentRequest(
  body: unknown
): IntentRequest | null {
  if (!body || typeof body !== "object") return null;

  const candidate = body as Record<string, unknown>;
  if (typeof candidate.intent !== "string") return null;

  const namedParameters = Object.fromEntries(
    Object.entries(candidate).filter(([key]) => !["intent", "input", "params"].includes(key))
  );

  // Some shared-endpoint callers include their typed fields at the body root
  // while also sending an empty or legacy `input` object. Preserve both forms
  // so an empty wrapper cannot erase the selected intent's actual parameters.
  const inputRecord = asRecord(candidate.input);
  const paramsRecord = asRecord(candidate.params);
  if (inputRecord || paramsRecord || Object.keys(namedParameters).length > 0) {
    return {
      intent: candidate.intent,
      input: { ...namedParameters, ...(inputRecord ?? {}), ...(paramsRecord ?? {}) }
    };
  }

  // Preserve non-object nested payloads when no named fields accompany them.
  if (Object.hasOwn(candidate, "params")) {
    return { intent: candidate.intent, input: candidate.params };
  }
  if (Object.hasOwn(candidate, "input")) {
    return { intent: candidate.intent, input: candidate.input };
  }

  if (Object.keys(namedParameters).length > 0) {
    return { intent: candidate.intent, input: namedParameters };
  }

  return {
    intent: candidate.intent,
    input: candidate.input
  };
}
