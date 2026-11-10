# Target Intent Availability and Response Improvements

**Scope:** the 20 requested intents for miner 5530. This records local code and test evidence; it does not claim improved Anjoman scores or per-intent request counts.

## Changes in this batch

- `RESEARCH_QUERY_GENERAL` now uses the configured Jina web search provider when `JINA_API_KEY` is present, then falls back to Wikipedia if Jina fails or returns no results. With no Jina key it keeps the Wikipedia path.
- `URL_SAFE_GENERAL` now honors the injected Safe Browsing provider. Production environment-key behavior is unchanged; provider injection makes the canonical path testable and consistent with the URL scanning integration.
- `CVE_LOOKUP_CVSS` and `VULNERABILITY_TRIAGE_GENERAL` now return `insufficient_evidence` when NVD has no usable primary CVSS v3.1 score or no record, instead of constructing a `not_found` result that fails the typed score response check. Malformed CVE identifiers remain rejected.
- `SENTIMENT_ANALYSIS_GENERAL` now returns a schema-valid `insufficient_evidence` envelope when the classifier is unconfigured or unusable. Invalid input remains rejected.
- `ONCHAIN_METRIC_VERIFY_GENERAL` now preserves an RPC-unavailable result as a canonical abstention instead of converting it to a request rejection. It does not invent a balance.
- `SSL_VERIFICATION_CERT` now preserves connection failures/timeouts as an `insufficient_evidence` response without a `certificate_valid` claim. A completed valid or invalid certificate check continues to return its boolean result.
- `/v1/intent` now writes a structured completion log with only the intent name, HTTP status, and duration. It never logs request bodies, indicators, text, or credentials.

These changes are isolated to the selected canonical intent paths. No endpoint, request field, supported-intent list, manifest, Render setting, or registration was changed.

## Intent coverage and constraints

| Intent | Current implementation evidence | Remaining constraint |
|---|---|---|
| `MALWARE_DETECTION_HASH` | MalwareBazaar hash lookup; no-match/unavailable paths abstain rather than assert benign status. | Requires a working MalwareBazaar credential/provider for results. |
| `RESEARCH_QUERY_GENERAL` | Jina broad search when configured; Wikipedia fallback; source-backed response. | Search freshness and coverage depend on upstream availability. |
| `CONTENT_EXTRACTION_GENERAL` | Jina URL extraction and bounded extraction from caller-supplied text; requested fields are extracted only when explicitly labeled. | Arbitrary entity inference is not claimed. URL extraction depends on Jina availability. |
| `DEEPFAKE_DETECTION_GENERAL` | Canonical response mapping produces an inconclusive answer when no verifier is configured. | No production deepfake verifier is wired by default. |
| `MEDIA_AUTHENTICITY_CHECK_GENERAL` | Canonical response mapping preserves verifier evidence or an inconclusive result. | No production media authenticity verifier is wired by default. |
| `CODE_REVIEW_GENERAL` | Deterministic static rules return findings and do not claim approval from a clean heuristic scan. | This is not semantic review or a complete security audit. |
| `CONTENT_VERIFICATION_GENERAL` | Canonical mapping returns verified/unverified/inconclusive from an injected verifier. | No general-purpose verification provider is wired by default. |
| `IMAGE_VERIFICATION_GENERAL` | Canonical response mapping preserves verifier evidence or an inconclusive result. | No production image verifier is wired by default. |
| `VIDEO_VERIFICATION_GENERAL` | Canonical response mapping preserves verifier evidence or an inconclusive result. | No production video verifier is wired by default. |
| `THREAT_INTELLIGENCE_INDICATOR` | Hash and URL/domain lookups use attributable feeds where configured; OTX is contextual. No-match is accompanied by an explicit caveat. | Provider credentials and feed coverage determine which indicator types can be assessed. |
| `TWITTER_SEARCH_GENERAL` | X recent-search results are validated, bounded, linked, and timestamped. | Requires an active X API bearer token; absence returns an abstention. |
| `CVE_LOOKUP_CVSS` | NVD primary CVSS v3.1 score and source severity are used; no v3.1 score now yields a valid abstention. | NVD availability and record contents remain external dependencies. |
| `NEWS_SEARCH_GENERAL` | RSS results are normalized, filtered, deduplicated, and bounded. | News coverage depends on the upstream feed. |
| `NEWS_HEADLINES_GENERAL` | RSS headlines are normalized, filtered, deduplicated, and bounded. | Publisher timestamps can be missing or invalid; the response labels that limitation. |
| `URL_SAFE_GENERAL` | Google Safe Browsing matches map to `Malicious`; no-match maps to `Unknown` with the no-guarantee caveat. | Requires a working Safe Browsing key/provider. |
| `SENTIMENT_ANALYSIS_GENERAL` | English sentiment model output maps to the canonical polarity and signed score; unavailable output now abstains cleanly. | Requires a configured Hugging Face provider; its scores are not calibrated probabilities. |
| `VULNERABILITY_TRIAGE_GENERAL` | Canonical path is a single-CVE NVD v3.1 score lookup, distinct from the legacy multi-finding triage handler. No usable score now abstains cleanly. | It cannot provide a score when NVD lacks primary v3.1 data. |
| `SSL_VERIFICATION_CERT` | TLS handshake verifies certificate authorization; transport failures now return an explicit abstention. | Live network/TLS endpoint state affects each result. |
| `SECURITY_REVIEW_GENERAL` | Bounded static rules inspect caller-supplied source/config text and report potential findings. | No clean result proves the target secure; dependencies/runtime behavior are not scanned. |
| `ONCHAIN_METRIC_VERIFY_GENERAL` | Ethereum mainnet balance is pinned to the requested block and source limitations are disclosed; RPC failure now abstains cleanly. | Uses a single configured RPC source and requires its availability. |

## Request-serving and scoring evidence

- Local canonical routing and response-schema tests pass for the changed cases. The full suite passed **408 tests** on this checkout.
- This does not show that Anjoman sent or completed a request for each intent. The public miner request count is aggregate; `routed: true`, a local handler, and a passing fixture test do not prove per-intent traffic or evaluation.
- Actual Anjoman per-intent served counts, signal hashes, evaluation outcomes, and scoring are not available in these local tests. After this branch is deployed, Render logs can show direct requests by intent and status, but cannot prove that a request came from Anjoman without a matching Anjoman signal record. The owner must provide that evidence or Telegraph must expose it. We did not generate production or evaluator traffic.
- Several listed intents intentionally return an inconclusive/unavailable response when no specialized provider is configured. That is truthful behavior, but it is not equivalent to a successful quality evaluation. Do not replace these responses with guessed findings.

## YAML and release status

- No YAML or manifest file changed. This batch keeps the registered intent names, endpoint, and request parameters unchanged, so it does not require a YAML registration update based on the code diff.
- The active Render service deploys from `main`. This batch is on the current feature branch and has not been merged to `main` or deployed. Pushing the feature branch will not update Render or Anjoman's active registration.
- A pushed code update cannot guarantee rank improvement or prevent score changes to other intents. Only target-specific paths changed here, but overall outcomes still depend on shared runtime availability and Telegraph's evaluator.
