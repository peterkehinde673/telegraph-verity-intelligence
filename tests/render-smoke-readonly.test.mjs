import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = resolve(root, "scripts/smoke-render-readonly.mjs");

test("Render smoke check uses only GETs and verifies miner identity", async () => {
  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, path: request.url });
    if (request.method !== "GET") {
      response.writeHead(405).end();
      return;
    }
    if (request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ status: "ok", service: "telegraph-verity-intelligence" }));
      return;
    }
    if (request.url === "/intents") {
      const intents = Array.from({ length: 39 }, (_, index) => `INTENT_${index}`);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ count: intents.length, intents }));
      return;
    }
    if (request.url === "/miner.yaml") {
      response.writeHead(200, { "content-type": "application/yaml; charset=utf-8" });
      response.end([
        "id: 5530",
        "slug: telegraph-verity-intelligence",
        "endpoints:",
        "  - path: /v1/intent",
        "    method: POST",
        "    intents: [FACT_CHECK_GENERAL]",
        ""
      ].join("\n"));
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const child = spawn(process.execPath, [script, `http://127.0.0.1:${address.port}`], {
    env: { PATH: process.env.PATH ?? "", VERITY_EXPECTED_INTENT_COUNT: "39" },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });

  try {
    const exitCode = await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("close", resolveExit);
    });
    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /"manifest_identity": "5530\/telegraph-verity-intelligence"/);
    assert.match(stdout, /GET only; no inference or provider requests/);
    assert.deepEqual(requests.map(request => request.method), ["GET", "GET", "GET"]);
    assert.deepEqual(requests.map(request => request.path), ["/health", "/intents", "/miner.yaml"]);
  } finally {
    if (child.exitCode === null) child.kill("SIGTERM");
    await new Promise(resolveClose => server.close(resolveClose));
  }
});
