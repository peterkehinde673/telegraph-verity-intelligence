# Provisional schemas for intents without published typed fields

Prepared: 2026-11-04 UTC. These remain **local proposals inferred from current handler behavior**, not Telegraph-published contracts. The user reports Telegraph support said these contracts are handled internally and need not block implementation. This permits us to proceed with the local behavior described below, but does not turn these inferred fields into official schemas or prove scoring compatibility. Never describe supplied-corpus plagiarism as web-wide search or GitHub CI status as semantic patch correctness.

## THREAT_IP_REPUTATION_GENERAL — proposal only

### Request

```json
{
  "ip_address": "203.0.113.10"
}
```

`ip_address` is a required IPv4 or IPv6 string. This is based on `src/intents/threat-ip-reputation.ts`, which validates with Node's `isIP` and queries AbuseIPDB with a 90-day max age.

### Proposed response fields

| Field | Type | Required | Meaning |
|---|---|---:|---|
| `ip_address` | string | yes | Address checked |
| `abuse_confidence_score` | number, 0–100 | yes | AbuseIPDB confidence score; deterministic scored value candidate |
| `total_reports` | integer, ≥0 | yes | Provider report count |
| `country_code` | string | no | Provider country code |
| `isp` | string | no | Provider ISP |
| `domain` | string | no | Provider-associated domain |
| `is_tor` | boolean | no | Provider Tor indicator |
| `last_reported_at` | date-time string | no | Latest provider report time |

Provider identity and evidence URL should accompany off-chain provenance if Telegraph supports them. The local handler calls the value a reputation signal, not proof that an IP is malicious or benign. Missing provider config/error currently yields an `insufficient_evidence` envelope; confirm how that maps to the canonical response contract.

## PLAGIARISM_DETECTION_GENERAL — proposal only

### Request

```json
{
  "text": "At least 40 characters of submitted text...",
  "comparison_documents": [
    { "text": "Reference text...", "title": "Reference", "url": "https://example.org/source" }
  ]
}
```

`text` is required and at least 40 characters. `comparison_documents` is required for a meaningful comparison and is a non-empty array; each item requires `text`, and may include `title`, HTTP(S) `url`, and `source_id`. These fields mirror `src/intents/plagiarism-detection.ts`.

### Proposed response fields

| Field | Type | Required | Meaning |
|---|---|---:|---|
| `comparison_scope` | enum, currently `supplied_corpus` | yes | Makes the limited comparison scope explicit |
| `documents_checked` | integer, ≥0 | yes | Number of usable supplied documents |
| `highest_similarity` | number, 0–1 | yes | Highest submitted-text shingle coverage score |
| `matches` | array | yes | Up to 10 matches, ordered by similarity |
| `matches[].title` | string | yes | Match title or generated label |
| `matches[].url` | URI | no | Source URL when supplied and valid |
| `matches[].similarity` | number, 0–1 | yes | Five-word-shingle overlap ratio |
| `matches[].matched_shingles` | integer, ≥1 | yes | Count of shared shingles |
| `note` | string | yes | Method and scope limitation |

The local implementation does **not** search the web or an external corpus. Confirm that supplied-corpus overlap is eligible for this canonical intent and that these fields/labels match the evaluator. If Telegraph expects internet-wide discovery or a binary plagiarism result, the existing handler is not sufficient.

## CODE_PATCH_VERIFY_GENERAL — proposal only

### Request

Two possible shapes are plausible; the first is directly supported by current local code. Do not choose between these without support confirmation.

```json
{
  "repository": "owner/repository",
  "commit_sha": "0123456789abcdef0123456789abcdef01234567"
}
```

Local validation accepts `repository` in `owner/repo` form and a 7–64 character hexadecimal `commit_sha`. It queries GitHub Check Runs API.

### Proposed response fields

| Field | Type | Required | Meaning |
|---|---|---:|---|
| `repository` | string | yes | Repository checked |
| `commit_sha` | string | yes | Commit checked |
| `total_checks` | integer, ≥0 | yes | Returned GitHub check-run count |
| `successful` | integer, ≥0 | yes | Successful/neutral/skipped checks |
| `failed` | integer, ≥0 | yes | Completed failed checks |
| `pending` | integer, ≥0 | yes | Incomplete checks |
| `conclusion` | enum: `success`, `failure`, `pending`, `no_checks` | yes | Aggregate result |
| `checks` | array | yes | Individual check name, app, status, conclusion, optional URL |

This only reports GitHub Check Runs; it does not apply a patch, execute tests, or establish semantic correctness. The live intent may instead expect a `change` string (the registry detail returned no fields). Confirm exact input/output and whether this narrow evidence is acceptable.

## Questions to send Telegraph support

Please confirm the current typed contracts and scoring semantics for these exact canonical intents:

1. `THREAT_IP_REPUTATION_GENERAL`: Is the request one `ip_address` string? Which response field is scored, and what range/scale is required? Is an AbuseIPDB reputation score an accepted answer, and what is the required no-data/abstention representation?
2. `PLAGIARISM_DETECTION_GENERAL`: Is the request submitted `text` plus caller-provided `comparison_documents`, or is external corpus search expected? What response fields, verdict enum, score range, and evidence requirements are authoritative?
3. `CODE_PATCH_VERIFY_GENERAL`: Is the request a repository plus commit SHA, a patch/change string, or another shape? Is GitHub Check Runs status sufficient, or must the miner inspect a diff and report patch findings? What exact response fields and conclusion enum are scored?

For all three, please provide `request.params`, `response.fields`, family/class, scored-field metadata, accepted uncertainty/error behavior, and whether the contract is currently enabled for miner 5530. No rows or contents from private Anjoman evaluation files are included here.
