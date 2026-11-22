# Miner scoring improvement batch 1

Updated 2026-11-07. This records code and public scoring evidence for the nine intents Kenny reported as low-scoring. The miner registry exposes per-intent scores in its public record; these are live registry results, distinct from the code changes below.

## Identity, active manifest, and deployment evidence

- The public registry returned miner `5530`, slug `telegraph-verity-intelligence`, name `Telegraph Verity Intelligence`, activation `active`, and 35 supported canonical intents. It does not expose registration ID in this record, but it does expose per-intent scores and ranks.
- Render service `srv-db32okrbc2fs73cduf3g` is configured for `main` with auto-deploy enabled. PR [#56](https://github.com/peterkehinde673/telegraph-verity-intelligence/pull/56) merged as `af651b7a80a95c2a33e5d27b5dc6934e362b9d78`; deployment `dep-dbnkkk0473hc739o87d0` is live on that commit. Post-deploy `/health` and `/intents` both returned HTTP 200.
- The public registry points `yaml_url` to `https://telegraph-verity-intelligence-api.onrender.com/miner.yaml`. A fresh HTTP 200 read during the `2026-11-07 04:14–04:24 UTC` investigation window returned 19,216 bytes with SHA-256 `c984de0b045fe3e4ba76b4134f13797c8eff96dd14a56f6d9368de40e36a06c2`, matching local `miner-integrate-candidate.yaml`; the exact request minute was not captured. Both describe the existing 35 canonical intents; neither contains the proposed additional 15.
- The live source now includes the optional OpenAI Moderation adapter. The user reports that an API key was added to Render; this audit did not read environment values or independently verify the key name/presence, and no production moderation request was sent. Moderation operation therefore remains unverified.

## Scoring evidence

The public miner registry record for ID `5530` was retrieved from `GET https://devnode.telegraphprotocol.com/api/miners` during the `2026-11-07 04:14–04:24 UTC` investigation window. It reports `scored: true`, last-scored epoch `2030`, and per-intent scores/ranks. These results are actual registry scoring evidence. They predate the code changes merged in PR #56, so they cannot establish any effect from this release. The authenticated dashboard was not inspected because the connected browser reported that its Chrome binary is unavailable.

### Verified registry results for the nine target intents

| Intent | Score | Rank | Epoch | Scored at (UTC) |
|---|---:|---:|---:|---|
| `URL_SCAN_VERDICT` | 0.2000 | 8 | 2030 | 2026-11-07 01:46:02.738243 |
| `NEWS_SEARCH_GENERAL` | 0.3716 | 14 | 2030 | 2026-11-07 00:08:07.514686 |
| `WEB_SEARCH_GENERAL` | 0.8920 | 14 | 2030 | 2026-11-07 01:18:50.921599 |
| `NEWS_HEADLINES_GENERAL` | 0.4458 | 15 | 2030 | 2026-11-06 23:07:32.797362 |
| `CONTENT_MODERATION_GENERAL` | 0.0000 | 16 | 2030 | 2026-11-07 00:47:15.200235 |
| `VULNERABILITY_TRIAGE_GENERAL` | 0.0000 | 16 | 2030 | 2026-11-07 00:06:54.207912 |
| `URL_SAFE_GENERAL` | 0.0000 | 17 | 2030 | 2026-11-07 01:03:53.951174 |
| `SENTIMENT_ANALYSIS_GENERAL` | 0.0000 | 19 | 2030 | 2026-11-07 00:18:02.314025 |
| `CODE_PATCH_VERIFY_GENERAL` | 0.0000 | 20 | 2030 | 2026-11-06 23:10:54.713276 |

The strongest of these nine is `WEB_SEARCH_GENERAL` (0.8920, rank 14); the weakest are the five intents at 0.0000, with `CODE_PATCH_VERIFY_GENERAL` at rank 20 the lowest-ranked. A zero score does not by itself identify whether the cause was a wrong answer, missing/ineligible evaluation, provider failure, or contract mismatch; per-case outcomes are not in this registry record.

### Live typed contracts and scorer routing

The node-generated intent details were retrieved directly from `GET /engine/v1/intents/{intent}`. These are the current consumption contracts, not inferred from the miner's manifest:

| Intent | Required input | Response fields (scored fields marked *) |
|---|---|---|
| `URL_SCAN_VERDICT` | `url: string` | `safe: bool*` |
| `NEWS_SEARCH_GENERAL` | `query: string` | `answer`, `result_count`, `sources`, `brief` |
| `WEB_SEARCH_GENERAL` | `query: string` | `answer`, `sources`, `brief` |
| `NEWS_HEADLINES_GENERAL` | `topic: string` | `topic`, `headlines`, `urls`, `window`, `top_headline` |
| `CONTENT_MODERATION_GENERAL` | `text: string` | `verdict` (`Safe`/`Flagged`), `flagged`, `categories`, `reason` |
| `VULNERABILITY_TRIAGE_GENERAL` | `cve_id: string` | `cvss_base_score: number*` (NVD primary CVSS v3.1, 0–10) |
| `URL_SAFE_GENERAL` | `url: string` | `url`, `verdict` (`Safe`/`Suspicious`/`Malicious`/`Unknown`), `detections: number*`, `summary` |
| `SENTIMENT_ANALYSIS_GENERAL` | `text: string` | `sentiment` (`Positive`/`Negative`/`Neutral`/`Mixed`), `score` (-1 to 1), `reason` |
| `CODE_PATCH_VERIFY_GENERAL` | `patch: string` | `conclusion` (including `neutral` and `skipped`), `passed: bool*`, `commit`, `pipeline` |

The node's `GET /api/wasm?resolve={intent}` resolver returned `routed: true` for all nine during this investigation. Eight resolve to an inherited generic scorer; `VULNERABILITY_TRIAGE_GENERAL` resolves through the `VULNERABILITY_TRIAGE` family. This establishes scorer routing metadata, but not why any individual answer received its score. The official [Intents and schemas documentation](https://anjoman.ai/docs/using/intents) explains that this endpoint reports the resolved family/scorer and routing state, that each canonical intent has its own ranking, and that a shaped result alone does not prove truth.

The latest public evaluation-pool read reported current epoch `2031`. That pool-read did not include epoch 2031 scores; the verified registry scores above are from epoch `2030`:

| Intent | Eligible contributors / minimum | Active snapshot rows | Epoch 2031 score/rank | Notes |
|---|---:|---:|---|---|
| `URL_SCAN_VERDICT` | 5 / 5 | 65 | Unavailable | Hybrid pool threshold met; source truth readiness not exposed. The released change now returns a scoped no-match boolean with an explicit uncertainty caveat. |
| `NEWS_SEARCH_GENERAL` | 0 / 5 | None | Unavailable | No active judgment pool; code changes alone cannot create evaluation coverage. |
| `WEB_SEARCH_GENERAL` | 1 / 5 | 190 | Unavailable | Below contributor threshold; Jina availability depends on deployment configuration. |
| `NEWS_HEADLINES_GENERAL` | 0 / 5 | None | Unavailable | No active judgment pool. |
| `CONTENT_MODERATION_GENERAL` | 1 / 5 | 5 | Unavailable | Below contributor threshold. Previously lacked a production default classifier. |
| `VULNERABILITY_TRIAGE_GENERAL` | 10 / 5 | 472 | Unavailable | Pool threshold met. Typed contract is one `cve_id` to the NVD primary CVSS v3.1 score, despite the broad catalog description describing ranking multiple findings. |
| `URL_SAFE_GENERAL` | 1 / 5 | 116 | Unavailable | Below contributor threshold; current implementation checks one reputation source and returns `Unknown` on no-match. |
| `SENTIMENT_ANALYSIS_GENERAL` | 2 / 5 | 199 | Unavailable | Below contributor threshold; model output is scoped to English sentiment and is not calibrated probability. |
| `CODE_PATCH_VERIFY_GENERAL` | 1 / 5 | 3 | Unavailable | Below contributor threshold; this checks reported GitHub CI runs, not an isolated execution of arbitrary supplied patches. |

## Local implementation changes in this batch

1. CVSS selection now chooses NVD metrics whose `type` is `Primary`; a secondary-only response no longer becomes the canonical scored value. The current typed detail for `VULNERABILITY_TRIAGE_GENERAL` is `cve_id` → `cvss_base_score`.
2. Added an optional OpenAI Moderation provider for `CONTENT_MODERATION_GENERAL`, activated only when `OPENAI_API_KEY` is configured. It validates the response, has a 10-second timeout, preserves provider category flags independently of numeric scores, and abstains on unavailable or malformed data. OpenAI receives the submitted text when this provider is enabled. The adapter is now in the live Render source; actual provider operation is unverified.
3. `CODE_PATCH_VERIFY_GENERAL` no longer treats GitHub check conclusions `neutral` or `skipped` as a successful test result. The canonical response now preserves these allowed conclusion values and returns `passed: false`, rather than rejecting a valid typed outcome. Only completed `success` checks contribute to `passed: true`.

## Contract and capability blockers

- `URL_SCAN_VERDICT` requires a scored boolean `safe`. Current behavior only emits `safe: false` for a positive Safe Browsing match and abstains on a successful no-match. Keep that conservative behavior until Telegraph confirms whether `safe: true` means “no match in the queried Safe Browsing lists at retrieval time” or claims broader safety. Ask whether a successful no-match should be a scored `true` with a scoped caveat or an abstention.
- The live detail for `VULNERABILITY_TRIAGE_GENERAL` publishes the single-CVE request/response above, while broader catalog prose mentions ranking findings. Per the official intent docs, the node-generated per-intent detail is the consumption contract; keep this handler as single-CVE CVSS lookup and do not merge it with `VULNERABILITY_TRIAGE`.
- `CODE_PATCH_VERIFY_GENERAL` accepts a patch reference string and returns a check conclusion, pass boolean, commit, and pipeline. The current implementation looks up existing GitHub CI checks for a referenced commit; it does not execute arbitrary patch text. The published contract describes a CI run/check, so isolated patch execution is not an established requirement. Keep descriptions scoped to the existing check evidence.
- Only the current public registry score snapshot was available; case-level evaluation outcomes and score history were not. Intent pools below the five-contributor threshold need independently eligible contributors; adding local code cannot supply that evidence.

## Evidence-ranked next improvements

1. **P1 — `CONTENT_MODERATION_GENERAL` and the four other zero-score intents:** obtain per-case failure reasons before tuning answers. `CONTENT_MODERATION_GENERAL` lacked a configured production classifier in the previously deployed source; this branch adds an optional OpenAI Moderation API adapter, but the current Render deployment does not contain that code. Verify the deployment has the expected key name without disclosing its value, then release through the authorized main-branch flow and inspect a later scoring epoch. Other zero-score intents should be diagnosed from cases rather than changed speculatively.
2. **P1 — `CODE_PATCH_VERIFY_GENERAL`:** epoch 2030 score 0.0000/rank 20; the local adapter now emits schema-allowed `neutral`/`skipped` outcomes with `passed: false`, instead of converting them to a failure response. This is a focused contract correction; it does not prove the supplied patch was executed or the defect was fixed.
3. **P1 — `VULNERABILITY_TRIAGE_GENERAL`:** epoch 2030 score 0.0000/rank 16; its typed contract requires NVD's primary CVSS v3.1 score. The released change now selects the `Primary` metric and abstains if absent; verify this behavior in a later epoch. Do not implement multi-finding ranking under this intent without a changed canonical contract.

`URL_SCAN_VERDICT` (0.2000/rank 8) was another high-priority issue. In a support reply received 2026-11-07 (exact time not provided), Telegraph confirmed that an empty successful Safe Browsing response means only “no matches in the queried lists at retrieval time,” not a guarantee of safety. The released adapter emits the required `safe: true` scored field for that scoped result, marks the overall assessment `uncertain`, and includes that caveat in `uncertainty` and `details`. Provider failures still abstain without a boolean. No code change can guarantee rank #1; current scoring also depends on evaluation cases, evidence, provider availability, and competing miners.

## Add-15-intents decision

No 15-intent set is safe to add to the current candidate yet. The verified active manifest already has 35 intents, and the local runtime handler catalogue has 39 legacy/canonical names; those four extra local names are not 15 additional canonical capabilities. The repository contains no authoritative 15-name request list. Selecting unrelated catalog entries to reach 50 would advertise unsupported services and create new unscored pools. First confirm a domain-appropriate set of exact canonical names, then implement and test each real capability and prepare a separate candidate without replacing the accepted 35-intent YAML.

## Support response and remaining evidence limit

Telegraph support confirmed it cannot share individual evaluation cases, expected/observed outputs, or failure reasons because these are internal to the evaluation system. No additional support question is pending; the reason for each zero score remains unavailable to this audit.

## Validation state

- `npm run build` succeeded after the URL scan support clarification.
- `npm test` passed all 387 tests after the URL scan support clarification, including canonical response-schema assertions for a successful no-match and provider-unavailable abstention.
- The local candidate YAML, Render configuration, and registration were not changed. The source release is live, but post-release intent scores are not yet available in the public registry snapshot.
