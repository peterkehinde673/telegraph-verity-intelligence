# Runtime configuration

Verity keeps deployment configuration separate from Intent logic.

| Variable | Default | Purpose |
|---|---:|---|
| `PORT` | `3000` | HTTP listener port |
| `VERITY_MAX_BODY_BYTES` | `1048576` | Maximum JSON request body size |
| `NODE_ENV` | `development` | Runtime environment |
| `OPENAI_API_KEY` | unset | Optional OpenAI Moderation provider for `CONTENT_MODERATION_GENERAL`; request text is sent to OpenAI when enabled |

Other provider credentials remain separate from core runtime configuration. External providers are added only when their Intent has a defined source, normalization rule, timeout policy, and test strategy.

Secrets must be supplied through the deployment environment, never committed to Git.
