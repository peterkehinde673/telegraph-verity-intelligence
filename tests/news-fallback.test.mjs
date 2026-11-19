import test from "node:test";
import assert from "node:assert/strict";
import { googleNewsWithGdeltFallback } from "../dist/providers/public-sources.js";

test("news provider uses GDELT relevance results when Google News RSS is empty", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    const parsed = new URL(url);
    requests.push(parsed);
    if (parsed.hostname === "news.google.com") {
      return new Response("<rss><channel></channel></rss>", { status: 200 });
    }
    assert.equal(parsed.hostname, "api.gdeltproject.org");
    assert.equal(parsed.searchParams.get("mode"), "artlist");
    assert.equal(parsed.searchParams.get("sort"), "HybridRel");
    assert.equal(parsed.searchParams.get("timespan"), "7d");
    return Response.json({ articles: [{
      title: "Recent research report",
      url: "https://publisher.example/report",
      domain: "publisher.example",
      seendate: "20261119T103045Z"
    }] });
  };

  const results = await googleNewsWithGdeltFallback("recent research", fetchImpl);
  assert.equal(requests.length, 2);
  assert.deepEqual(results, [{
    title: "Recent research report",
    url: "https://publisher.example/report",
    excerpt: null,
    source_id: "gdelt:https://publisher.example/report",
    published_at: "2026-11-19T10:30:45Z",
    source_type: "gdelt-news:publisher.example"
  }]);
});

test("news provider keeps Google News results primary when available", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return new Response("<rss><channel><item><title>Google result</title><link>https://news.example/a</link><pubDate>Wed, 19 Nov 2026 10:30:45 GMT</pubDate></item></channel></rss>", { status: 200 });
  };

  const results = await googleNewsWithGdeltFallback("topic", fetchImpl);
  assert.equal(calls, 1);
  assert.equal(results[0]?.title, "Google result");
  assert.equal(results[0]?.source_type, "news-rss");
});

test("news provider falls back to GDELT when Google News RSS fails", async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (new URL(url).hostname === "news.google.com") throw new Error("rss unavailable");
    return Response.json({ articles: [{ title: "Fallback", url: "https://news.example/fallback" }] });
  };

  const results = await googleNewsWithGdeltFallback("topic", fetchImpl);
  assert.equal(calls, 2);
  assert.equal(results[0]?.title, "Fallback");
});
