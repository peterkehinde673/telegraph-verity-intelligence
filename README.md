# Telegraph Verity Intelligence

Telegraph Verity Intelligence is a machine-callable intelligence provider designed for evidence, content authenticity, media verification, and digital-infrastructure security.

## Registered Intent Scope

The live registry for Miner ID `5530` currently reports 35 supported canonical Telegraph Intents. The deployed YAML is served from `GET /miner.yaml`, which reads `miner-integrate-candidate.yaml`; the root `miner.yaml` is a separate file and is not the source of that public endpoint.

### Research and information

- `FACT_CHECK_GENERAL`
- `RESEARCH_QUERY_GENERAL`
- `RESEARCH_SYNTHESIS_GENERAL`
- `NEWS_HEADLINES_GENERAL`
- `NEWS_SEARCH_GENERAL`
- `WEB_SEARCH_GENERAL`
- `TWITTER_SEARCH_GENERAL`
- `ACADEMIC_SEARCH_GENERAL`

### Content and media

- `CONTENT_EXTRACTION_GENERAL`
- `CONTENT_VERIFICATION_GENERAL`
- `TEXT_AUTHENTICITY_CHECK_GENERAL`
- `AI_TEXT_DETECTION_GENERAL`
- `DEEPFAKE_DETECTION_GENERAL`
- `MEDIA_AUTHENTICITY_CHECK_GENERAL`
- `IMAGE_VERIFICATION_GENERAL`
- `VIDEO_VERIFICATION_GENERAL`
- `CONTENT_MODERATION_GENERAL`
- `PLAGIARISM_DETECTION_GENERAL`

### Security and vulnerability intelligence

- `URL_SCAN_VERDICT`
- `URL_SAFE_GENERAL`
- `EMAIL_SECURITY_GENERAL`
- `MALWARE_DETECTION_HASH`
- `CVE_LOOKUP_CVSS`
- `SSL_VERIFICATION_CERT`
- `THREAT_IP_REPUTATION_GENERAL`
- `THREAT_INTELLIGENCE_INDICATOR`
- `SECURITY_REVIEW_GENERAL`
- `VULNERABILITY_TRIAGE_GENERAL`

### Code and operations

- `CODE_REVIEW_GENERAL`
- `CODE_PATCH_VERIFY_GENERAL`
- `REGRESSION_VERIFY_GENERAL`
- `DNS_RECORD_LOOKUP_GENERAL`
- `ONCHAIN_METRIC_VERIFY_GENERAL`
- `SLA_COMPLIANCE_GENERAL`

## Design Principles

- Use only canonical Telegraph Intent names verified against the current Intent catalogue.
- Do not invent Telegraph protocol fields, IDs, or registration requirements.
- Do not reuse the Sentinel miner ID.
- Do not guess a Miner ID; verify registration state before registration.
- Keep evidence reproducible and provenance explicit.
- Prefer abstention over unsupported conclusions.
- Keep deterministic outputs normalized and evaluator-friendly.
- Separate the Miner service from any Evaluator/WASM implementation.
- Build and verify one logical change at a time.
- Use GitHub Actions for continuous verification.
- Target Render for production deployment.

## Runtime and request contract

- **Miner identity:** Name `Telegraph Verity Intelligence`, slug `telegraph-verity-intelligence`, Miner ID `5530`.
- **Production API:** <https://telegraph-verity-intelligence-api.onrender.com>
- **Status and capability endpoints:** `GET /health`, `GET /intents`, and `GET /miner.yaml`.
- **Intent request:** `POST /v1/intent` accepts `{"intent":"CANONICAL_INTENT","input":{...}}` or Telegraph typed parameters as `{"intent":"CANONICAL_INTENT","params":{...}}`. The selected intent is required; the server returns HTTP 400 if it is missing and does not infer an intent from a generic `query` field.
- **Direct request mappings:** The served YAML defines `intent_mapping` for `FACT_CHECK_GENERAL` and `SSL_VERIFICATION_CERT`. The mappings add the selected intent to the shared endpoint request and map their typed output fields. Telegraph documents that nodes with `INTENT_MAPPING_ENABLED` off ignore these mappings, so confirm the behavior with a new signal after updating the registration.
- **Provider limits:** Results depend on the configured provider credentials and upstream availability. No match from a reputation feed is not proof that an indicator or URL is benign. Unknown threat-actor names return an unverified result without a benign classification. SLA compliance remains unavailable without historical uptime evidence and an authoritative target.
- **Scoring:** A declared intent, a reachable handler, and a passing local test do not establish per-intent traffic, evaluator use, or a score. Scoring resolution and leaderboard results must be checked from the live Telegraph endpoints/dashboard.
- **Current deployment (2026-11-17):** The Render service is configured for `main` and deployed commit `d908876`. Its health endpoint returned HTTP 200; its YAML endpoint returned the 35-intent config.
- **Registration update pending:** The live registry currently shows registration `5092` active with the prior YAML hash. Registration `5067` is deregistered. The owner must validate and submit the updated YAML against active registration `5092`; `updateMiner` creates a new registration ID while preserving the miner identity.

### Current submission YAML

- URL: <https://telegraph-verity-intelligence-api.onrender.com/miner.yaml>

The URL is public. Re-fetch the YAML and compute its SHA-256 immediately before submitting an update. Anjoman's [miner registration guide](https://anjoman.ai/docs/miners/miner-registration) specifies SHA-256, not keccak256.

## Source of Intent Selection

Use the live registry and the Render-served YAML to verify registration scope. `/intents` reports the local runtime catalogue and is not, by itself, evidence that an intent is registered or scored.

## Season II evaluation material

The first Anjoman preference-pair pilot for `THREAT_INTELLIGENCE_INDICATOR` was stored (18/18) and marked eligible (18/18) on October 30, 2026. The next milestone is verifying the next epoch rollover and any actual evaluator use. See [the Anjoman preparation guide](docs/evaluation/anjoman-threat-intelligence-indicator.md). Private evaluation pairs and evidence labels remain local under ignored `private-evaluation/` and must not be committed.

## Next Steps

1. Validate the deployed YAML through the Anjoman dashboard, then have the owner update the active registration with the Render URL and its freshly computed SHA-256.
2. After Anjoman accepts the update, verify the new registration ID, active status, YAML hash, and one correctly formed signal per mapped intent.
3. Use actual request logs, signal hashes, and per-intent score records to guide further improvements; do not infer individual intent performance from global rank.
4. Keep evaluation pairs and evidence labels in the ignored `private-evaluation/` directory. Do not commit or publish them.
