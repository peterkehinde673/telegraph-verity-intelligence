# Intent scoring readiness snapshot — 2026-11-04 UTC

Read-only snapshot gathered after the user asked how to improve the existing scoring miner. Miner ID 5530 was retrieved from the public registry as active, with slug `telegraph-verity-intelligence` and 35 canonical supported intents. Pool current epoch returned as 2010 during retrieval. This document reports public pool and contract setup, **not this miner's individual score or rank**.

## Interpretation

- Judgment intents need at least 5 eligible contributors before their evaluation questions are used for ranking (per official evaluation-pool documentation). The pool endpoint's `eligible_submitters` and `active_snapshot` are the relevant readiness indicators.
- Deterministic intents need usable truth sources in the ranking half; the public status response does not expose a dedicated truth-source count. An eligible-row count alone does not prove truth sources are active.
- Hybrid intents need both their checkable truth-source path and judgment component where applicable.
- Every intent detail returned `scoring_module: null` in the field we queried. Pool readiness is distinct from a configured scoring module, actual scoring, and miner rank.
- The registry response does not expose 5530's per-intent scores or last-scored rows. No quality ranking is available from this data.

## Pool snapshot

| Canonical intent | Class | Eligible rows | Eligible contributors | Minimum | Active snapshot | Readiness from public pool data |
|---|---:|---:|---:|---:|---|---|
| FACT_CHECK_GENERAL | judgment | 94 | 1 | 5 | epoch 1981, 94 rows | Below contributor threshold |
| RESEARCH_QUERY_GENERAL | judgment | 150 | 1 | 5 | epoch 1982, 150 rows | Below threshold |
| RESEARCH_SYNTHESIS_GENERAL | judgment | 199 | 1 | 5 | epoch 1981, 199 rows | Below threshold; 247 rate-limited quarantine, 4 near-duplicate rejects also reported |
| NEWS_HEADLINES_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| NEWS_SEARCH_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| WEB_SEARCH_GENERAL | judgment | 190 | 1 | 5 | epoch 1982, 190 rows | Below threshold |
| TWITTER_SEARCH_GENERAL | judgment | 50 | 1 | 5 | epoch 1982, 50 rows | Below threshold |
| SENTIMENT_ANALYSIS_GENERAL | judgment | 199 | 2 | 5 | epoch 1978, 199 rows | Below threshold |
| ONCHAIN_METRIC_VERIFY_GENERAL | deterministic | 474 | 3 | 5 | epoch 2005, 474 rows | Active snapshot exists; truth-source sufficiency not exposed |
| SLA_COMPLIANCE_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| ACADEMIC_SEARCH_GENERAL | judgment | 150 | 1 | 5 | epoch 1982, 150 rows | Below threshold |
| CONTENT_EXTRACTION_GENERAL | judgment | 199 | 1 | 5 | epoch 1982, 199 rows | Below threshold; 155 rate-limited quarantine, 91 duplicate superseded |
| CONTENT_VERIFICATION_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| TEXT_AUTHENTICITY_CHECK_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| AI_TEXT_DETECTION_GENERAL | judgment | 199 | 1 | 5 | epoch 1980, 199 rows | Below threshold |
| DEEPFAKE_DETECTION_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| MEDIA_AUTHENTICITY_CHECK_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| IMAGE_VERIFICATION_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| VIDEO_VERIFICATION_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| CONTENT_MODERATION_GENERAL | judgment | 5 | 1 | 5 | epoch 2006, 5 rows | Below threshold |
| URL_SCAN_VERDICT | hybrid | 65 | 5 | 5 | epoch 1029, 65 rows | Judgment contributor threshold met; truth-source readiness unknown |
| EMAIL_SECURITY_GENERAL | judgment | 306 | 7 | 5 | epoch 1961, 306 rows | Contributor threshold met |
| MALWARE_DETECTION_HASH | hybrid | 17 | 1 | 5 | epoch 1961, 17 rows | Below judgment threshold; truth-source readiness unknown |
| CVE_LOOKUP_CVSS | deterministic | 17 | 5 | 5 | epoch 2007, 17 rows | Active snapshot exists; truth-source sufficiency not exposed |
| SSL_VERIFICATION_CERT | deterministic | 1 | 1 | 5 | epoch 1951, 1 row | Active snapshot exists; truth-source sufficiency unknown |
| DNS_RECORD_LOOKUP_GENERAL | deterministic | 162 | 2 | 5 | epoch 2005, 162 rows | Active snapshot exists; truth-source sufficiency unknown |
| CODE_REVIEW_GENERAL | judgment | 70 | 10 | 5 | epoch 935, 70 rows | Contributor threshold met |
| URL_SAFE_GENERAL | judgment | 116 | 1 | 5 | epoch 1958, 116 rows | Below threshold |
| THREAT_IP_REPUTATION_GENERAL | judgment | 10 | 1 | 5 | epoch 1961, 10 rows | Below threshold; no typed contract fields published |
| THREAT_INTELLIGENCE_INDICATOR | hybrid | 141 | 6 | 5 | epoch 1707, 141 rows | Judgment contributor threshold met; truth-source readiness unknown |
| PLAGIARISM_DETECTION_GENERAL | judgment | 0 | 0 | 5 | none | No active pool; no typed contract fields published |
| SECURITY_REVIEW_GENERAL | judgment | 55 | 6 | 5 | epoch 1990, 55 rows | Contributor threshold met |
| REGRESSION_VERIFY_GENERAL | judgment | 0 | 0 | 5 | none | No active pool |
| CODE_PATCH_VERIFY_GENERAL | deterministic | 0 | 0 | 5 | none | No active pool; no typed contract fields published |
| VULNERABILITY_TRIAGE_GENERAL | judgment | 316 | 7 | 5 | epoch 1978, 316 rows | Contributor threshold met |

The status output's contributor counts do not identify contributors as this miner. The rows above therefore cannot establish miner 5530's evaluation history.

## Code/test blocker found in clean checkout

The current clean checkout is at `90c9724` and has no worktree changes after the user's prior stash request. Running `npm test` produced 352 total tests, 350 passed and 2 failed:

1. `tests/canonical-intent-compatibility.test.mjs`: canonical dispatch test expected `VULNERABILITY_TRIAGE_GENERAL` to route but got no route.
2. `tests/canonical-intent-endpoint.test.mjs`: expected 422 for unavailable evidence but endpoint returned 404.

The handler is present; `src/api.ts` in this clean HEAD dispatches only exact catalogue names and does not map canonical `VULNERABILITY_TRIAGE_GENERAL` to the handler. The canonical type test expectation reflects intended behavior that this HEAD does not satisfy. This should be fixed and verified in an isolated development branch before any registration update.

## Practical priorities

1. Fix and pass the two failing canonical vulnerability route tests, then confirm runtime behavior against the typed `cve_id` → `cvss_base_score` contract. Do not merge this meaning with legacy multi-finding `VULNERABILITY_TRIAGE`.
2. Preserve the registered 35 canonical intents and build explicit request/response adapters. Do not swap to local names only or to the two-intent Integrate draft.
3. For judgment intents with eligible contributors but fewer than five eligible submitters, coordinate independently sourced, diverse evaluation-material contributions with other contributors; one address cannot satisfy a five-contributor minimum alone.
4. For no-snapshot judgment pools, ask whether the intent is active/eligible for evaluation, then add valid, non-duplicate material from independent contributors.
5. For deterministic/hybrid pools, ask Telegraph for per-intent truth-source counts/use records and ensure truth sources match the canonical params and scored response field.
6. Measure actual per-intent miner results after each epoch; do not infer quality/rank from pool row counts or health checks.

Source endpoints used: registry `/api/miners`, canonical details `/engine/v1/intents/{intent}`, pool `/api/evalpool/status?intent_id={intent}`. Current detail and pool retrieval timestamps are 2026-11-04 UTC; pool reported epoch 2010. No authenticated dashboard score endpoint was used or available.

## Submission and Render follow-up — after PR #52 merge

The isolated Render smoke-count fix was merged to `main` as `2a144278b69ae52e57efdccf6b4ba5ab6861c07a`. GitHub reports the PR's typecheck/build/test check successful. The Render API service (`srv-db32okrbc2fs73cduf3g`) is configured with branch `main` and auto-deploy enabled. An owner-authorized manual deploy of that exact latest main commit was triggered at 2026-11-04 12:31 UTC. Render reports deploy `dep-dblibfuc6qcc73bgpah0` on commit `2a144278b69ae52e57efdccf6b4ba5ab6861c07a`, status `live`, finished 12:32 UTC. Post-deploy read-only requests returned `/health` HTTP 200 and `/intents` HTTP 200 with 39 names. Deployment SHA and application reachability are therefore verified.

## 35-intent submission readiness decision

The 35 registered intents are **not all verified compatible and submission-ready as a new canonical/V2 YAML**. The live catalog confirms canonical names and publishes request/response details for 32; three intents have no typed schema. The current API's canonical aliases are not a complete 35-intent adapter layer: most handlers consume legacy local names/fields, while canonical request names and fields differ substantially (examples include `RESEARCH_QUERY_GENERAL.question` vs local `RESEARCH_QUERY.query`, `CONTENT_EXTRACTION_GENERAL.content/fields` vs local source URL input, `REGRESSION_VERIFY_GENERAL.change` vs local `base_url/checks`, and `ONCHAIN_METRIC_VERIFY_GENERAL.address/block` vs local metric request contract). The existing public registry-referenced YAML uses the legacy unified `{intent,input}` shape and remains the active reference; its compatibility does not prove a fresh canonical-schema rewrite will route correctly.

The documented Integrate validator returned 404 HTML, so no submission validation passed. No replacement YAML should be submitted until canonical adapters and response shaping exist for the full retained 35-intent set, the three missing schemas are confirmed, and the complete candidate passes the dashboard/working official validator. Local inferred schema proposals and support questions are in `docs/provisional-untyped-intent-contracts.md`. Preserve the currently registered 35 intents during that migration; do not add all 39 runtime-only names.

The smoke-script-only commit has now been deployed as requested. For future runtime adapter changes, use Render's existing `main` auto-deploy only after CI and review succeed.
