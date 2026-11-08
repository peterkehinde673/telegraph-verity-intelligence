# Target Intent Scoring and Availability Audit

**Miner:** Telegraph Verity Intelligence, ID `5530`, slug `telegraph-verity-intelligence`

**Registry last-scored epoch observed:** `2042`

**Evaluation-pool current epoch observed:** `2043`
**Scope:** the 12 intents requested for scoring and request-availability improvements.

## Evidence and limits

- Read-only `GET https://devnode.telegraphprotocol.com/api/miners` returned miner 5530 as active, `scored: true`, last-scored epoch 2042 at `2026-11-08T14:00:10Z`, and `total_requests_served: 250`. The request count is global; the response has no per-intent request counts.
- Read-only `GET /api/evalpool/status?intent_id={intent}` and `GET /api/wasm?resolve={intent}` were queried for each target intent during this investigation on 2026-11-08 UTC. The exact request minute was not captured. Pool contributor counts and resolver metadata are recorded below.
- Render deployment `dep-dboa8qoae00c739fu81g` is live on commit `ba3a47549102ae4961223b2d4e2e0ae033f9f1e8`. `/health`, `/intents`, and `/miner.yaml` returned HTTP 200. Health and routing show service availability, not answer quality or an Anjoman-served request per intent.
- Epoch 2042 score entries are registry evidence. Pool snapshots and resolver metadata are different evidence. Missing score entries do not establish that an intent was never scored, and pool thresholds alone do not prove why an entry is missing.
- Telegraph support does not disclose individual evaluation cases or reasons. Code changes below address confirmed contract and response-quality defects; they cannot be attributed a score improvement without later scoring evidence.

## Per-intent registry and pool snapshot

| Intent | Epoch 2042 registry score / rank | Epoch 2043 eligible contributors / minimum | Active snapshot | Resolver result |
|---|---:|---:|---|---|
| `THREAT_INTELLIGENCE_INDICATOR` | Unavailable | 6 / 5 | 141 rows; published 2026-10-30; activation epoch 1707 | Hybrid scorer, inherited from `THREAT_INTELLIGENCE`; routed |
| `CVE_LOOKUP_CVSS` | 0.5525 / 13 | 6 / 5 | 18 rows; published 2026-11-07; activation epoch 2036 | Deterministic comparator; routed; `served_by` null |
| `NEWS_SEARCH_GENERAL` | 0.1842 / 15 | 1 / 5 | 25 rows; published 2026-11-08; activation epoch 2041 | Generic judgment fallback; routed |
| `NEWS_HEADLINES_GENERAL` | 0.4235 / 16 | 1 / 5 | 25 rows; published 2026-11-08; activation epoch 2040 | Generic judgment fallback; routed |
| `ONCHAIN_METRIC_VERIFY_GENERAL` | 0 / 39 | 4 / 5 | 476 rows; published 2026-11-06; activation epoch 2027 | Declared deterministic but routed to generic judgment fallback |
| `VULNERABILITY_TRIAGE_GENERAL` | Unavailable | 10 / 5 | 472 rows; published 2026-11-05; activation epoch 2018 | Judgment scorer inherited from `VULNERABILITY_TRIAGE`; routed |
| `URL_SAFE_GENERAL` | 0 / 17 | 1 / 5 | 116 rows; published 2026-11-01; activation epoch 1958 | Generic judgment fallback; routed |
| `SENTIMENT_ANALYSIS_GENERAL` | 0 / 20 | 3 / 5 | 224 rows; published 2026-11-08; activation epoch 2040 | Generic judgment fallback; routed |
| `CODE_PATCH_VERIFY_GENERAL` | 0 / 20 | 1 / 5 | 3 rows; published 2026-11-04; activation epoch 2014 | Generic judgment fallback; routed |
| `AI_TEXT_DETECTION_GENERAL` | 0 / 18 | 2 / 5 | 224 rows; published 2026-11-08; activation epoch 2040 | Generic judgment fallback; routed |
| `EMAIL_SECURITY_GENERAL` | 0 / 18 | 9 / 5 | 646 rows; published 2026-11-04; activation epoch 2015 | Judgment scorer inherited from `EMAIL_SECURITY`; routed |
| `SECURITY_REVIEW_GENERAL` | 0 / 25 | 7 / 5 | 80 rows; published 2026-11-08; activation epoch 2041 | Judgment scorer inherited from `SECURITY_REVIEW`; routed |

Seven pools are below the five-contributor minimum in the current status response: News Search, News Headlines, Onchain Metric Verify, URL Safe, Sentiment Analysis, Code Patch Verify, and AI Text Detection. More eligible, non-duplicate evaluation material from distinct genuine contributors may allow newer snapshots for those pools. This does not guarantee a request, a score in every epoch, or a higher rank.

The `ONCHAIN_METRIC_VERIFY_GENERAL` class/scorer mismatch is node resolver metadata, not a local handler issue. The deterministic `CVE_LOOKUP_CVSS` resolver reports `routed: true` but no `served_by` value. Both need Telegraph clarification; miner code cannot configure Anjoman's evaluator.

## Code changes

### Deployed: `THREAT_INTELLIGENCE_INDICATOR`

PR [#57](https://github.com/peterkehinde673/telegraph-verity-intelligence/pull/57) merged as `ba3a475` and is live on Render. It combines configured threat feeds, includes the required `malicious` boolean on successful results, marks no-match as not proof of benign status, reports feed disagreement, and returns provider failure as HTTP 503. No miner YAML or registration change was needed.

### Local and validated, not yet pushed: News Search and News Headlines

The handlers now reject malformed provider envelopes, filter malformed rows and credential-bearing/non-HTTP URLs, deduplicate canonical article links, normalize valid publication times, represent invalid/missing times as unavailable, and apply a finite capped result limit. Google News RSS parsing now preserves an article with an invalid date instead of failing the entire feed, and decodes numeric XML entities. These are data-integrity improvements; no post-change Anjoman score is available.

### Local and validated, not yet pushed: `AI_TEXT_DETECTION_GENERAL`

Detector probabilities outside `[0,1]` are rejected as unavailable instead of clamped into fabricated evidence. Provider signals and indicators are validated and bounded. Response confidence now reflects the predicted class (`1 - ai_probability` for human-likely results). **A production detector is still not wired by default.** The handler depends on an injected provider; these checks alone do not fix the observed zero score or make a detector available.

### Local and validated, not yet pushed: `EMAIL_SECURITY_GENERAL`

Following Telegraph support's clarification, authoritative NXDOMAIN and NOERROR/NODATA produce `lookup_ok: true`; the response still distinguishes NXDOMAIN through `verdict: not_found` and DNS evidence. Resolver failures preserve `lookup_ok: false` in a schema-valid `insufficient_evidence` response instead of converting the failure to a rejected request.

### Local and validated, not yet pushed: `CODE_PATCH_VERIFY_GENERAL`

When GitHub returns no check runs or otherwise cannot establish an outcome, the adapter now returns a schema-valid `inconclusive`, `passed: false` response with the requested commit and pipeline reference. It does not label missing checks as a test failure or success.

### Reviewed, no safe scoring adjustment established

- `CVE_LOOKUP_CVSS` and `VULNERABILITY_TRIAGE_GENERAL` use the canonical single-CVE request and NVD primary CVSS v3.1 field. The broad local legacy triage handler is not substituted for the canonical single-CVE contract.
- `ONCHAIN_METRIC_VERIFY_GENERAL` returns an Ethereum-mainnet balance pinned to the requested block from one configured RPC node and discloses the single-node limitation. There is no second trusted RPC source configured to support a safe cross-check.
- `URL_SAFE_GENERAL` reports `Unknown` when Safe Browsing returns no match; it does not assert that the URL is harmless. Whether the canonical evaluator expects this or `Safe` with a scoped feed caveat remains unconfirmed.
- `SENTIMENT_ANALYSIS_GENERAL` reports English polarity from the configured classifier and labels its scores uncalibrated. The registry score alone does not identify a justified alternative model or class mapping.
- `SECURITY_REVIEW_GENERAL` is a bounded static heuristic scan, reports potential findings, and explicitly says a clean scan is not proof of security. Expanding rules without case-level outcomes risks false positives and misleading coverage claims.

## Remaining actions and precise limits

1. Select and configure an AI-text detection provider/model. The old OpenAI RoBERTa detector listed by Hugging Face was trained to detect GPT-2 output specifically, so it is not a sound general-purpose choice without explicit acceptance of that limitation. No provider was selected or added.
2. Ask Telegraph whether `URL_SAFE_GENERAL` should return `Unknown` or `Safe` after a successful Safe Browsing no-match, with a caveat that no match is not a guarantee of safety.
3. Ask Telegraph to explain the current Onchain class/scorer mismatch and whether `CVE_LOOKUP_CVSS` being routed with no `served_by` is expected.
4. Request authenticated per-intent Anjoman request counts and explain why TII and Vulnerability Triage General have no epoch 2042 score entry despite their active pools. No per-intent request logs or evaluation reasons were exposed by the public registry.
5. Do not manufacture Anjoman traffic to force request counts. The public miner record's 250 requests are aggregate only. `routed: true` means the node resolver marks an intent routable; it does not prove a request was sent to this miner.

## Validation state

- The deployed TII commit passed CI and is live on Render.
- The local unpushed change set passed typecheck, build, and `npm test` (395 tests) after the Email Security semantics update.
- No YAML, registration, Render configuration, wallet, or private evaluation files were changed in the local unpushed work.
- The unpushed changes should be reviewed and released only as a scoped feature branch/PR. No post-release quality scores are yet available.
