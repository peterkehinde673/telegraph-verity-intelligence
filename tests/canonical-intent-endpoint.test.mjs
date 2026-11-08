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

test("the HTTP endpoint rejects canonical requests when evidence is unavailable", async () => {
  const port = await unusedPort();
  const child = spawn(process.execPath, ["dist/server.js"], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH ?? "", PORT: String(port), NODE_ENV: "test" },
    stdio: "ignore"
  });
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
      { intent: "VULNERABILITY_TRIAGE_GENERAL", cve_id: "bad" },
      { intent: "CVE_LOOKUP_CVSS", cve_id: "bad" },
      { intent: "SENTIMENT_ANALYSIS_GENERAL", text: "A valid test sentence." }
    ];
    const listed = await fetch(`http://127.0.0.1:${port}/intents`).then(response => response.json());
    for (const requestBody of expected) {
      const intent = requestBody.intent;
      assert.equal(listed.intents.includes(intent), true);
      const response = await fetch(`http://127.0.0.1:${port}/v1/intent`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(requestBody)
      });
      assert.equal(response.status, 422, `${intent} should reject without sufficient evidence`);
      const payload = await response.json();
      assert.equal(payload.error, "request_rejected");
      assert.equal(typeof payload.message, "string");
      assert.equal(Object.hasOwn(payload, "answer"), false);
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
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
  }
});
