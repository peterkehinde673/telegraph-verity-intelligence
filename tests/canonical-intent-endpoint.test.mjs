import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createTcpServer } from "node:net";

async function unusedPort() {
  const server = createTcpServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

test("the HTTP endpoint returns a valid abstention when evidence is unavailable and still rejects malformed CVE input", async () => {
  const port = await unusedPort();
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "", PORT: String(port), NODE_ENV: "test" },
    stdio: ["ignore", "pipe", "ignore"]
  });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => { stdout += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      if (child.exitCode !== null) break;
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(250) });
        if (response.ok) { ready = true; break; }
      } catch {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
    assert.equal(ready, true);
    const expected = [
      { request: { intent: "VULNERABILITY_TRIAGE_GENERAL", cve_id: "bad" }, status: 422, error: "request_rejected" },
      { request: { intent: "CVE_LOOKUP_CVSS", cve_id: "bad" }, status: 422, error: "request_rejected" },
      { request: { intent: "SENTIMENT_ANALYSIS_GENERAL", text: "A valid test sentence." }, status: 200, verdict: "insufficient_evidence" }
    ];
    const listed = await fetch(`http://127.0.0.1:${port}/intents`).then(response => response.json());
    for (const scenario of expected) {
      const requestBody = scenario.request;
      const intent = requestBody.intent;
      assert.equal(listed.intents.includes(intent), true);
      const response = await fetch(`http://127.0.0.1:${port}/v1/intent`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody)
      });
      assert.equal(response.status, scenario.status, `${intent} should return its expected availability state`);
      const payload = await response.json();
      if (scenario.status === 200) {
        assert.equal(payload.verdict, scenario.verdict);
        assert.equal(typeof payload.answer.reason, "string");
      } else {
        assert.equal(payload.error, scenario.error);
        assert.equal(typeof payload.message, "string");
        assert.equal(Object.hasOwn(payload, "answer"), false);
      }
    }
    const threatResponse = await fetch(`http://127.0.0.1:${port}/v1/intent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intent: "THREAT_INTELLIGENCE_INDICATOR", indicator: "example.com" })
    });
    assert.equal(threatResponse.status, 503);
    const threatPayload = await threatResponse.json();
    assert.equal(threatPayload.error, "provider_unavailable");
    assert.match(threatPayload.message, /No threat-intelligence provider is configured/i);
    assert.equal(Object.hasOwn(threatPayload, "answer"), false);

    const unknownActorResponse = await fetch(`http://127.0.0.1:${port}/v1/intent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intent: "THREAT_INTELLIGENCE_INDICATOR", indicator: "UNLISTED-CYBER-OPERATOR-2042" })
    });
    assert.equal(unknownActorResponse.status, 503);
    const unknownActorPayload = await unknownActorResponse.json();
    assert.equal(unknownActorPayload.error, "provider_unavailable");
    assert.match(unknownActorPayload.message, /unknown or unverified/i);
    assert.match(unknownActorPayload.message, /no benign classification/i);
    assert.equal(Object.hasOwn(unknownActorPayload, "malicious"), false);

    let events = [];
    for (let attempt = 0; attempt < 50; attempt += 1) {
      events = stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
      if (events.length === 5) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(events.length, 5);
    assert.deepEqual(events.map(({ intent, status_code }) => [intent, status_code]), [
      ["VULNERABILITY_TRIAGE_GENERAL", 422],
      ["CVE_LOOKUP_CVSS", 422],
      ["SENTIMENT_ANALYSIS_GENERAL", 200],
      ["THREAT_INTELLIGENCE_INDICATOR", 503],
      ["THREAT_INTELLIGENCE_INDICATOR", 503]
    ]);
    assert.ok(events.every(event => event.event === "intent_request_completed" && Number.isInteger(event.duration_ms)));
    assert.doesNotMatch(stdout, /A valid test sentence|example\.com/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
  }
});
