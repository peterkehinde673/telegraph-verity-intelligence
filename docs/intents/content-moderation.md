# CONTENT_MODERATION

CONTENT_MODERATION is a moderation-oriented Hybrid Intent in the Telegraph catalogue.

## Scope

Verity delegates classification to a configured moderation provider and normalizes the result into explicit policy categories, scores, rationales, and evidence.

The initial contract supports:

- hate;
- harassment;
- violence;
- sexual;
- self-harm;
- illegal activity;
- spam;
- benign.

A provider can support additional internal labels later, but the normalized Verity response should remain stable.

## Result states

- A provider-flagged finding -> `confirmed`; custom classifiers without an explicit flag use the 0.5 threshold
- No flagged category -> `not_found`
- Empty content -> `rejected`
- Missing or failed classifier -> `insufficient_evidence`

A moderation result is a classification signal, not a claim about a person's intent or character.

## Provider boundary

The classifier can be injected through `classifyImpl`. The default runtime adapter uses OpenAI Moderation with `omni-moderation-latest` when `OPENAI_API_KEY` is configured. It maps OpenAI's hate, harassment, violence, sexual, self-harm, and illicit categories. Spam is not returned by this provider. A provider flag is kept separate from the provider's numeric category score; the score is not reinterpreted as a probability threshold.

When the OpenAI adapter is configured, request text is sent to OpenAI's Moderation API. Without a configured key, or when the provider fails or returns an invalid response, the handler abstains with `insufficient_evidence`.
