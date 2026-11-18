import test from "node:test";
import assert from "node:assert/strict";
import { newsHeadlines } from "../dist/intents/news-headlines.js";

test("news headlines returns timestamped source-backed headlines", async () => {
  const result = await newsHeadlines("technology", {
    fetchImpl: async () => [{
      title: "Example technology story",
      url: "https://example.com/news",
      source_id: "news:1",
      source_type: "news",
      published_at: "2026-10-05T20:00:00.000Z",
      excerpt: "A source-backed headline."
    }],
    now: () => "2026-10-05T23:00:00.000Z"
  });

  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.headlines[0]?.source_id, "news:1");
  assert.equal(result.answer.headlines[0]?.published_at, "2026-10-05T20:00:00.000Z");
  assert.equal(result.evidence[0]?.source_id, "news:1");
});

test("news headlines applies the configured result limit", async () => {
  const result = await newsHeadlines("technology", {
    max_results: 1,
    fetchImpl: async () => [
      { title: "One", url: "https://example.com/1", source_id: "1" },
      { title: "Two", url: "https://example.com/2", source_id: "2" }
    ]
  });

  assert.equal(result.answer.headlines.length, 1);
});

test("news headlines orders the freshest dated story first and keeps undated items last", async () => {
  const result = await newsHeadlines("technology", {
    fetchImpl: async () => [
      { title: "Older story", url: "https://news.example/older", source_id: "older", published_at: "2026-10-01T12:00:00Z" },
      { title: "Undated story", url: "https://news.example/undated", source_id: "undated" },
      { title: "Newest story", url: "https://news.example/newest", source_id: "newest", published_at: "2026-10-03T12:00:00Z" }
    ]
  });

  assert.deepEqual(result.answer.headlines.map(item => item.title), ["Newest story", "Older story", "Undated story"]);
});

test("news headlines deduplicates tracking URL variants", async () => {
  const result = await newsHeadlines("technology", {
    fetchImpl: async () => [
      { title: "Story", url: "https://news.example/story?utm_source=feed", source_id: "story:1" },
      { title: "Story duplicate", url: "https://news.example/story?utm_source=other", source_id: "story:2" }
    ]
  });

  assert.equal(result.answer.headlines.length, 1);
  assert.equal(result.answer.headlines[0]?.url, "https://news.example/story");
});

test("news headlines enforces the canonical 256 UTF-8 byte topic limit before source access", async () => {
  let called = false;
  const result = await newsHeadlines("é".repeat(129), {
    fetchImpl: async () => {
      called = true;
      return [];
    }
  });

  assert.equal(result.verdict, "rejected");
  assert.equal(result.uncertainty[0]?.code, "topic_too_long");
  assert.equal(called, false);
});

test("news headlines drops malformed and duplicate records and normalizes publication dates", async () => {
  const result = await newsHeadlines("technology", {
    fetchImpl: async () => [
      { title: " Valid headline ", url: "https://news.example/story#top", source_id: " story:1 ", published_at: "2026-10-05T20:00:00Z" },
      { title: "Duplicate", url: "https://news.example/story#comments", source_id: "story:1-duplicate" },
      { title: "Unsafe URL", url: "javascript:alert(1)", source_id: "story:2" },
      { title: "Credential URL", url: "https://user:pass@news.example/story", source_id: "story:3" },
      { title: "Missing provenance", url: "https://news.example/story-2", source_id: " " }
    ]
  });

  assert.equal(result.verdict, "confirmed");
  assert.deepEqual(result.answer.headlines, [{
    title: "Valid headline",
    url: "https://news.example/story",
    source_id: "story:1",
    published_at: "2026-10-05T20:00:00.000Z"
  }]);
  assert.equal(result.evidence.length, 1);
});

test("news headlines uses a safe default when result limit is not finite", async () => {
  const result = await newsHeadlines("technology", {
    max_results: Number.NaN,
    fetchImpl: async () => Array.from({ length: 12 }, (_, index) => ({
      title: `Headline ${index}`,
      url: `https://news.example/${index}`,
      source_id: `story:${index}`
    }))
  });

  assert.equal(result.answer.headlines.length, 10);
});

test("news headlines abstains when no headlines are returned", async () => {
  const result = await newsHeadlines("unknown", {
    fetchImpl: async () => []
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
});

test("news headlines rejects an empty topic before source access", async () => {
  let called = false;
  const result = await newsHeadlines(" ", {
    fetchImpl: async () => {
      called = true;
      return [];
    }
  });

  assert.equal(result.verdict, "rejected");
  assert.equal(called, false);
});

test("news headlines abstains without a configured source", async () => {
  const result = await newsHeadlines("technology");
  assert.equal(result.verdict, "insufficient_evidence");
});


test("news headlines does not expose raw provider errors", async () => {
  const result = await newsHeadlines("technology", {
    fetchImpl: async () => { throw new Error("secret token abc123 upstream stack trace"); },
    now: () => "2026-10-17T00:00:00.000Z"
  });

  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.confidence, 0);
  assert.equal(result.uncertainty[0]?.code, "news_fetch_failed");
  assert.equal(
    result.uncertainty[0]?.message,
    "The configured news source could not be reached or returned an invalid response."
  );
  assert.equal(result.uncertainty[0]?.message.includes("abc123"), false);
  assert.deepEqual(result.evidence, []);
});
