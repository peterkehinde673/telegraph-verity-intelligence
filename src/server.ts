import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createIntentRouter, IntentProviderUnavailableError, IntentRequestRejectedError, readJsonBody, requestToIntentRequest, sendJson } from "./api.js";
import { loadConfig } from "./config.js";
import { VERITY_INTENTS } from "./intents/catalogue.js";
import { INTENT_HANDLERS } from "./intent-handlers.js";
import { validateVerityResponse } from "./contracts/verity-response.js";
import { isTelegraphIntent } from "./intents/canonical-routing.js";

const config = loadConfig();

const router = createIntentRouter(INTENT_HANDLERS);

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  const isIntentRequest = request.method === "POST" && url.pathname === "/v1/intent";
  const intentRequestStartedAt = Date.now();
  let loggedIntent: string | null = null;
  let loggedVerdict: string | null = null;
  let loggedEvidenceCount: number | null = null;
  let loggedUncertaintyCodes: string[] = [];
  let loggedErrorCode: string | null = null;
  let loggedResponseSchemaValid: boolean | null = null;
  if (isIntentRequest) {
    response.once("finish", () => {
      process.stdout.write(`${JSON.stringify({
        event: "intent_request_completed",
        intent: loggedIntent,
        status_code: response.statusCode,
        duration_ms: Date.now() - intentRequestStartedAt,
        ...(loggedVerdict ? { verdict: loggedVerdict } : {}),
        ...(loggedEvidenceCount !== null ? { evidence_count: loggedEvidenceCount } : {}),
        ...(loggedUncertaintyCodes.length ? { uncertainty_codes: loggedUncertaintyCodes } : {}),
        ...(loggedErrorCode ? { error_code: loggedErrorCode } : {}),
        ...(loggedResponseSchemaValid !== null ? { response_schema_valid: loggedResponseSchemaValid } : {})
      })}\n`);
    });
  }

  if (request.method === "GET" && url.pathname === "/health") {
    sendJson(response, 200, {
      status: "ok",
      service: "telegraph-verity-intelligence"
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/intents") {
    sendJson(response, 200, {
      count: VERITY_INTENTS.length,
      intents: VERITY_INTENTS
    });
    return;
  }

  if (request.method === "GET" && url.pathname === "/miner.yaml") {
    try {
      const yaml = await readFile(new URL("../miner-integrate-candidate.yaml", import.meta.url));
      response.writeHead(200, {
        "content-type": "application/yaml; charset=utf-8",
        "cache-control": "no-store",
        "content-length": yaml.length
      });
      response.end(yaml);
    } catch {
      sendJson(response, 500, {
        error: "yaml_unavailable",
        message: "The public miner YAML could not be read."
      });
    }
    return;
  }

  if (request.method === "POST" && url.pathname === "/v1/intent") {
    try {
      const body = await readJsonBody(request, config.maxBodyBytes);
      const intentRequest = requestToIntentRequest(body);
      loggedIntent = intentRequest?.intent ?? null;

      if (!intentRequest) {
        loggedErrorCode = "invalid_request";
        sendJson(response, 400, {
          error: "invalid_request",
          message: "Request must include the selected intent and its input. For example: {\"intent\":\"SSL_VERIFICATION_CERT\",\"params\":{\"host\":\"github.com\"}}."
        });
        return;
      }

      if (!isTelegraphIntent(intentRequest.intent)) {
        loggedErrorCode = "unsupported_intent";
        sendJson(response, 404, {
          error: "unsupported_intent",
          message: "The requested Intent is not supported by Verity."
        });
        return;
      }

      const result = await router.dispatch(intentRequest);

      if (!result) {
        loggedErrorCode = "intent_not_implemented";
        sendJson(response, 501, {
          error: "intent_not_implemented",
          intent: intentRequest.intent,
          message: "The Intent is in the Verity scope but has no production handler yet."
        });
        return;
      }

      const responseErrors = validateVerityResponse(result, intentRequest.intent);
      if (responseErrors.length > 0) {
        loggedErrorCode = "invalid_intent_response";
        loggedResponseSchemaValid = false;
        sendJson(response, 502, {
          error: "invalid_intent_response",
          intent: intentRequest.intent,
          message: "The Intent handler returned a response that violates the Verity response contract.",
          details: responseErrors
        });
        return;
      }

      loggedVerdict = result.verdict;
      loggedEvidenceCount = result.evidence.length;
      loggedUncertaintyCodes = [...new Set(result.uncertainty
        .map(item => item.code)
        .filter((code): code is string => typeof code === "string" && /^[a-z0-9_:-]{1,80}$/i.test(code)))].slice(0, 8);
      loggedResponseSchemaValid = true;
      sendJson(response, 200, result);
    } catch (error) {
      if (error instanceof IntentProviderUnavailableError) {
        loggedErrorCode = "provider_unavailable";
        sendJson(response, 503, { error: "provider_unavailable", message: error.message });
        return;
      }
      if (error instanceof IntentRequestRejectedError) {
        loggedErrorCode = "request_rejected";
        sendJson(response, 422, { error: "request_rejected", message: error.message });
        return;
      }
      if (error instanceof SyntaxError) {
        loggedErrorCode = "invalid_json";
        sendJson(response, 400, {
          error: "invalid_json",
          message: "Request body must contain valid JSON."
        });
        return;
      }

      if (error instanceof Error && error.message === "request_body_too_large") {
        loggedErrorCode = "request_body_too_large";
        sendJson(response, 413, {
          error: "request_body_too_large",
          message: "Request body exceeds the configured limit."
        });
        return;
      }

      loggedErrorCode = "internal_error";
      sendJson(response, 500, {
        error: "internal_error",
        message: "The request could not be processed."
      });
    }
    return;
  }

  sendJson(response, 404, { error: "not_found" });
});

server.listen(config.port, "0.0.0.0", () => {
  console.log(`Verity listening on port ${config.port}`);
});
