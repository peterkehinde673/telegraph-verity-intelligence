# Canonical Intent capability declarations

## Temporary TII exclusion — 2026-11-02

The local Miner 5530 manifests no longer advertise `THREAT_INTELLIGENCE_INDICATOR` or the legacy alias `THREAT_INTELLIGENCE`. The alias maps to the same canonical TII name in `src/intents/canonical-name.ts`; retaining it in the registration declarations would continue to advertise TII.

The TII handler and its conservative HTTP 422 behavior remain in the runtime catalogue and tests. OTX pulse matches are contextual reports, and an absent match is not evidence of benignness, so the handler cannot currently supply the canonical required `malicious: boolean` successfully. The generic `indicator` input remains declared for `MALWARE_DETECTION`; the local TII response field remains documented for future reactivation. Neither field declaration advertises TII by itself.

This is a local configuration change only. The live Devnode catalogue last reported Miner 5530 as active with TII and a YAML URL pointing to `miner-integrate-candidate.yaml` on `verity/score-improvements-batch-1`. The registry will continue to show the old capability until the owner hosts the updated YAML and submits an authorized `updateMiner` operation. No registration update or deployment is performed by this change.

## Remaining contributed canonical Intents

The manifests continue to advertise these three canonical capabilities:

- `CVE_LOOKUP_CVSS` — the handler queries the NVD CVE API and returns a CVSS v3.1 base score only when the matching CVE record contains a finite score in the canonical range. Provider/network failures and missing v3.1 metrics reject rather than inventing a score. The public NVD endpoint is used without a configured API key by default; the code accepts an optional key, but production reachability and any environment configuration are not verified here.
- `VULNERABILITY_TRIAGE_GENERAL` — follows the live typed request for one `cve_id` and returns its NVD CVSS v3.1 base score. It does not claim to perform broader asset-specific triage.
- `SENTIMENT_ANALYSIS_GENERAL` — requires `HF_TOKEN` for the Hugging Face Inference Provider path. It maps the classifier result to the canonical enum, bounded signed score, and reason. `Mixed` is a project-defined heuristic derived when both positive and negative class scores exceed neutral; the underlying Cardiff NLP model has only Positive, Neutral, and Negative classes and is English/social-media focused. Token presence and provider availability are not verified by local tests.

Manifest validity and unit-test success do not establish that production providers are configured, reachable, or scoring is active. Check the current node schemas, miner listing, scorer resolution, and pool status independently before treating a route as operational or scored.
