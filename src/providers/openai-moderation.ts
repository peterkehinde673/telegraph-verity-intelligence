import type { ModerationCategory, ModerationFinding } from "../intents/content-moderation.js";

const ENDPOINT = "https://api.openai.com/v1/moderations";
const MODEL = "omni-moderation-latest";

type OpenAiCategory = "hate" | "harassment" | "violence" | "sexual" | "self_harm" | "illegal_activity";

const CATEGORY_GROUPS: ReadonlyArray<{ category: OpenAiCategory; keys: readonly string[] }> = [
  { category: "hate", keys: ["hate", "hate/threatening"] },
  { category: "harassment", keys: ["harassment", "harassment/threatening"] },
  { category: "violence", keys: ["violence", "violence/graphic"] },
  { category: "sexual", keys: ["sexual", "sexual/minors"] },
  { category: "self_harm", keys: ["self-harm", "self-harm/intent", "self-harm/instructions"] },
  { category: "illegal_activity", keys: ["illicit", "illicit/violent"] }
];

export interface OpenAiModerationOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rationale(category: ModerationCategory, score: number): string {
  return `OpenAI Moderation marked ${category} as flagged; the model category score was ${score.toFixed(4)}.`;
}

export async function classifyWithOpenAiModeration(
  text: string,
  options: OpenAiModerationOptions
): Promise<ModerationFinding[]> {
  const apiKey = options.apiKey.trim();
  const timeoutMs = options.timeoutMs ?? 10_000;
  if (!apiKey) throw new Error("Moderation provider is not configured.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error("Moderation provider timeout is invalid.");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await (options.fetchImpl ?? fetch)(ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, input: text }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error(`Moderation provider returned HTTP ${response.status}.`);

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error("Moderation provider returned invalid JSON.");
    }
    if (!isRecord(payload) || !Array.isArray(payload.results) || payload.results.length !== 1 || !isRecord(payload.results[0])) {
      throw new Error("Moderation provider returned an invalid result envelope.");
    }
    const result = payload.results[0];
    if (typeof result.flagged !== "boolean" || !isRecord(result.categories) || !isRecord(result.category_scores)) {
      throw new Error("Moderation provider returned an invalid classification.");
    }

    const findings: ModerationFinding[] = [];
    let anyFlagged = false;
    for (const group of CATEGORY_GROUPS) {
      let score = 0;
      let flagged = false;
      for (const key of group.keys) {
        const categoryFlag = result.categories[key];
        const categoryScore = result.category_scores[key];
        if (typeof categoryFlag !== "boolean" || typeof categoryScore !== "number" ||
            !Number.isFinite(categoryScore) || categoryScore < 0 || categoryScore > 1) {
          throw new Error("Moderation provider returned incomplete category data.");
        }
        flagged ||= categoryFlag;
        score = Math.max(score, categoryScore);
      }
      anyFlagged ||= flagged;
      if (flagged) findings.push({ category: group.category, score, flagged: true, rationale: rationale(group.category, score) });
    }

    if (result.flagged !== anyFlagged) throw new Error("Moderation provider returned conflicting flag data.");
    if (findings.length === 0) {
      return [{ category: "benign", score: 0, flagged: false, rationale: "OpenAI Moderation did not flag a supported policy category." }];
    }
    return findings;
  } finally {
    clearTimeout(timer);
  }
}
