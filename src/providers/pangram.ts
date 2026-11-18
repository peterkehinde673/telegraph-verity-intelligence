import { createHash } from "node:crypto";

export interface PangramResult {
  signal: "ai_likely" | "human_likely" | "mixed" | "indeterminate";
  ai_probability: number | null;
  ai_assisted_fraction: number | null;
  indicators: string[];
  source_id: string;
  providerVersion: string;
}

interface PangramOptions {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

const MODEL_CACHE_MS = 5 * 60_000;
const modelCache = new Map<string, { model: string; expiresAt: number }>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function fraction(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function parseResult(payload: unknown): Omit<PangramResult, "source_id"> {
  if (!isRecord(payload) || payload.stage !== "STAGE_SUCCESS" || typeof payload.version !== "string" || !payload.version.trim() ||
      typeof payload.prediction_short !== "string" ||
      !fraction(payload.fraction_ai) || !fraction(payload.fraction_ai_assisted) || !fraction(payload.fraction_human) ||
      !Array.isArray(payload.windows) || payload.windows.some(window => !isRecord(window) || typeof window.label !== "string" || typeof window.confidence !== "string")) throw new Error("pangram_invalid_response");

  const total = payload.fraction_ai + payload.fraction_ai_assisted + payload.fraction_human;
  if (Math.abs(total - 1) > 0.03) throw new Error("pangram_invalid_fractions");

  const short = typeof payload.prediction_short === "string" ? payload.prediction_short.trim().toLowerCase() : "";
  const assisted = payload.fraction_ai_assisted;
  const signal = short === "mixed" || short.includes("assist")
    ? "mixed"
    : ["ai", "ai generated", "ai-generated", "ai detected"].includes(short)
      ? "ai_likely"
      : ["human", "likely human", "human written", "human-written", "fully human written"].includes(short)
        ? "human_likely"
        : "indeterminate";
  const windows = payload.windows.filter(isRecord).slice(0, 20).map((window) => {
    const label = typeof window.label === "string" ? window.label : "unlabeled";
    const confidence = typeof window.confidence === "string" ? window.confidence : "unspecified confidence";
    return `Pangram section: ${label} (${confidence}).`;
  });
  const headline = typeof payload.headline === "string" && payload.headline.trim() ? payload.headline.trim() : "Pangram classification returned.";
  return {
    signal,
    ai_probability: payload.fraction_ai + payload.fraction_ai_assisted,
    ai_assisted_fraction: assisted,
    providerVersion: payload.version.trim(),
    indicators: [`Pangram model ${payload.version.trim()}: ${headline}.`,
      `Text fractions: ${payload.fraction_ai} AI-generated, ${assisted} AI-assisted, ${payload.fraction_human} human-written.`, ...windows]
  };
}

export async function pangramDetect(text: string, options: PangramOptions = {}): Promise<PangramResult> {
  const apiKey = (options.apiKey ?? process.env.PANGRAM_API_KEY ?? "").trim();
  if (!apiKey) throw new Error("pangram_not_configured");
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (new TextEncoder().encode(text).byteLength > 256) throw new Error("pangram_input_too_large");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("pangram_invalid_timeout");
  const fetcher = options.fetchImpl ?? fetch;
  const deadline = (options.now ?? Date.now)() + timeoutMs;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headers = { "content-type": "application/json", "x-api-key": apiKey };
    const keyFingerprint = createHash("sha256").update(apiKey).digest("hex");
    const now = options.now ?? Date.now;
    let model = modelCache.get(keyFingerprint);
    if (!model || model.expiresAt <= now()) {
      const available = await fetcher("https://text.external-api.pangram.com/models", {
        method: "GET", headers: { "x-api-key": apiKey, accept: "application/json" }, signal: controller.signal
      });
      if (!available.ok) throw new Error(`pangram_models_http_${available.status}`);
      const modelResponse = await readBoundedJson(available, 16_384) as unknown;
      const selectors = isRecord(modelResponse) && Array.isArray(modelResponse.models)
        ? modelResponse.models.filter((item): item is string => typeof item === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item))
        : [];
      if (selectors.length === 0) throw new Error("pangram_models_invalid_response");
      const selected = selectors.includes("pangram-4") ? "pangram-4" : selectors.includes("default") ? "default" : selectors[0]!;
      model = { model: selected, expiresAt: now() + MODEL_CACHE_MS };
      modelCache.set(keyFingerprint, model);
      if (modelCache.size > 16) {
        const oldest = modelCache.keys().next().value;
        if (oldest) modelCache.delete(oldest);
      }
    }
    const submitted = await fetcher("https://text.external-api.pangram.com/task", {
      method: "POST", headers, body: JSON.stringify({ text, model: model.model, public_dashboard_link: false }), signal: controller.signal
    });
    if (!submitted.ok) throw new Error(`pangram_http_${submitted.status}`);
    const task = await readBoundedJson(submitted, 16_384) as unknown;
    if (!isRecord(task) || typeof task.task_id !== "string" || !/^[a-f0-9-]{20,}$/i.test(task.task_id)) throw new Error("pangram_invalid_task");

    let delay = 250;
    while (now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, Math.min(delay, Math.max(1, deadline - now()))));
      const result = await fetcher(`https://text.external-api.pangram.com/task/${encodeURIComponent(task.task_id)}`, {
        method: "GET", headers: { "x-api-key": apiKey }, signal: controller.signal
      });
      if (!result.ok) throw new Error(`pangram_http_${result.status}`);
      const payload = await readBoundedJson(result, 1_000_000) as unknown;
      if (isRecord(payload) && payload.stage === "STAGE_SUCCESS") {
        return { ...parseResult(payload), source_id: `pangram:${task.task_id}`, providerVersion: (payload as Record<string, unknown>).version as string };
      }
      if (isRecord(payload) && payload.stage === "STAGE_FAILED") throw new Error("pangram_task_failed");
      delay = Math.min(1000, delay * 2);
    }
    throw new Error("pangram_timeout");
  } finally {
    clearTimeout(timeout);
  }
}

async function readBoundedJson(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("pangram_empty_response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) { await reader.cancel(); throw new Error("pangram_response_too_large"); }
    chunks.push(value);
  }
  return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
}
