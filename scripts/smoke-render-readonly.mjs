#!/usr/bin/env node

const baseUrl = process.argv[2] ?? "https://telegraph-verity-intelligence-pjum.onrender.com";
const expectedRuntimeIntents = Number(process.env.VERITY_EXPECTED_INTENT_COUNT ?? 39);

if (!Number.isSafeInteger(expectedRuntimeIntents) || expectedRuntimeIntents < 1) {
  throw new Error("VERITY_EXPECTED_INTENT_COUNT must be a positive integer.");
}

async function get(path, parseJson = true) {
  let lastError;
  for (let attempt = 1; attempt <= 10; attempt++) {
    try {
      const response = await fetch(new URL(path, baseUrl), {
        method: "GET",
        headers: { accept: parseJson ? "application/json" : "application/yaml, text/plain" },
        signal: AbortSignal.timeout(15_000)
      });
      if ([502, 503, 504].includes(response.status) && attempt < 10) {
        await response.arrayBuffer();
        await new Promise(resolve => setTimeout(resolve, Math.min(attempt * 2000, 10_000)));
        continue;
      }
      if (!response.ok) throw new Error(`GET ${path} returned HTTP ${response.status}.`);
      const text = await response.text();
      if (parseJson) {
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(`GET ${path} did not return valid JSON.`);
        }
      }
      return { text, contentType: response.headers.get("content-type") ?? "" };
    } catch (error) {
      lastError = error;
      if (attempt === 10) throw error;
      await new Promise(resolve => setTimeout(resolve, Math.min(attempt * 2000, 10_000)));
    }
  }
  throw lastError ?? new Error(`GET ${path} failed.`);
}

const health = await get("/health");
if (health.status !== "ok" || health.service !== "telegraph-verity-intelligence") {
  throw new Error("Health endpoint did not identify the expected service as healthy.");
}

const catalogue = await get("/intents");
if (!Array.isArray(catalogue.intents) || catalogue.count !== expectedRuntimeIntents ||
    catalogue.intents.length !== expectedRuntimeIntents ||
    new Set(catalogue.intents).size !== expectedRuntimeIntents ||
    catalogue.intents.some(intent => typeof intent !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(intent))) {
  throw new Error(`Runtime intent catalogue did not contain exactly ${expectedRuntimeIntents} unique intent names.`);
}

const manifest = await get("/miner.yaml", false);
if (!manifest.contentType.toLowerCase().includes("yaml")) {
  throw new Error("Public miner manifest did not use a YAML content type.");
}
if (Buffer.byteLength(manifest.text, "utf8") > 256 * 1024 ||
    !/^id:\s*["']?5530["']?\s*$/m.test(manifest.text) ||
    !/^slug:\s*["']?telegraph-verity-intelligence["']?\s*$/m.test(manifest.text) ||
    !/^\s*-\s+path:\s*\/v1\/intent\s*$/m.test(manifest.text) ||
    !/^\s+method:\s*POST\s*$/m.test(manifest.text)) {
  throw new Error("Public miner manifest did not match the expected identity and shared intent endpoint.");
}

const declaredIntentLine = manifest.text.match(/^\s+intents:\s*\[([^\]]+)\]\s*$/m)?.[1];
const declaredIntents = declaredIntentLine?.split(",").map(value => value.trim().replace(/^['"]|['"]$/g, "")) ?? [];
if (declaredIntents.length === 0 || new Set(declaredIntents).size !== declaredIntents.length ||
    declaredIntents.some(intent => !/^[A-Z][A-Z0-9_]*$/.test(intent))) {
  throw new Error("Public miner manifest did not contain a valid, unique intent declaration.");
}

console.log(JSON.stringify({
  base_url: baseUrl,
  health: health.status,
  runtime_intent_count: catalogue.intents.length,
  manifest_identity: "5530/telegraph-verity-intelligence",
  manifest_intent_count: declaredIntents.length,
  network_checks: "GET only; no inference or provider requests"
}, null, 2));
