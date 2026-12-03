import test from "node:test";
import assert from "node:assert/strict";
import { onchainBalanceVerify, onchainMetricVerify } from "../dist/intents/onchain-metric-verify.js";
import { ethereumAccountMetricsAtBlock, ethereumBalanceAtBlock, ethereumTransactionCountAtBlock, ethereumTransactionGasUsed, parseBlockNumber } from "../dist/providers/ethereum-rpc.js";

const hash = `0x${"a".repeat(64)}`;
const blockHash = `0x${"b".repeat(64)}`;
const request = { metric: "transaction_gas_used", transaction_hash: hash, block_number: "21000000" };
const receipt = {
  transactionHash: hash,
  blockHash,
  blockNumber: "0x1406f40",
  gasUsed: "0x5208"
};

function jsonResponse(result, id = 1) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    headers: { "content-type": "application/json" }
  });
}

test("block number parser accepts bounded canonical decimal integers", () => {
  assert.equal(parseBlockNumber("0"), 0n);
  assert.equal(parseBlockNumber("21000000"), 21000000n);
  for (const input of ["", "01", "-1", "latest", "1e3", "18446744073709551616"]) {
    assert.equal(parseBlockNumber(input), null, input);
  }
});

test("provider checks mainnet then retrieves and validates the receipt", async () => {
  const calls = [];
  const result = await ethereumTransactionGasUsed(hash, 21000000n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url: String(url), method: body.method, params: body.params, redirect: options.redirect });
      return body.method === "eth_chainId" ? jsonResponse("0x1", body.id) : jsonResponse(receipt, body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getTransactionReceipt"]);
  assert.deepEqual(calls[1].params, [hash]);
  assert.ok(calls.every(call => call.redirect === "error"));
  assert.equal(result.gas_used, "21000");
  assert.equal(result.block_number, "21000000");
  assert.equal(result.rpc_host, "rpc.example.test");
});

test("balance provider checks Ethereum mainnet and pins eth_getBalance to the requested block", async () => {
  const address = `0x${"a".repeat(40)}`;
  const calls = [];
  const result = await ethereumBalanceAtBlock(address, 123n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url: String(url), method: body.method, params: body.params, redirect: options.redirect });
      return body.method === "eth_chainId" ? jsonResponse("0x1", body.id) : jsonResponse("0x499602d2", body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getBalance"]);
  assert.deepEqual(calls[1].params, [address, "0x7b"]);
  assert.ok(calls.every(call => call.redirect === "error"));
  assert.equal(result.balance_wei, "1234567890");
  assert.equal(result.block_number, "123");
});

test("provider rejects wrong chain, RPC errors, and malformed receipts", async () => {
  const replies = [
    ["0x5", 1],
    ["0x1", 1, { jsonrpc: "2.0", id: 2, error: { code: -1, message: "private detail" } }],
    ["0x1", 1, { jsonrpc: "2.0", id: 2, result: { ...receipt, gasUsed: "0x01" } }]
  ];
  for (const [chainId, , badReceipt] of replies) {
    let calls = 0;
    await assert.rejects(ethereumTransactionGasUsed(hash, 21000000n, {
      rpcUrl: "https://rpc.example.test",
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        calls += 1;
        if (body.method === "eth_chainId") return jsonResponse(chainId, body.id);
        return badReceipt ? new Response(JSON.stringify(badReceipt)) : jsonResponse(receipt, body.id);
      }
    }));
    if (chainId !== "0x1") assert.equal(calls, 1, "wrong chain must stop before receipt lookup");
  }
  await assert.rejects(ethereumTransactionGasUsed(hash, 1n, { rpcUrl: "http://127.0.0.1:8545" }));
  await assert.rejects(ethereumTransactionGasUsed(hash, 1n, {
    rpcUrl: "https://user:password@rpc.example.test/secret?key=private"
  }));
  await assert.rejects(ethereumTransactionGasUsed(hash, 1n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async () => new Response("not-json")
  }));
});

test("provider treats missing or differently anchored receipts as unavailable", async () => {
  const noReceipt = await ethereumTransactionGasUsed(hash, 21000000n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      return jsonResponse(body.method === "eth_chainId" ? "0x1" : null, body.id);
    }
  });
  assert.equal(noReceipt, null);

  const otherBlock = await ethereumTransactionGasUsed(hash, 21000000n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      return jsonResponse(body.method === "eth_chainId" ? "0x1" : { ...receipt, blockNumber: "0x1" }, body.id);
    }
  });
  assert.equal(otherBlock, null);
});

test("provider bounds response bodies and gives each RPC call a timeout", async () => {
  let receivedSignal;
  await assert.rejects(ethereumTransactionGasUsed(hash, 21000000n, {
    rpcUrl: "https://rpc.example.test",
    fetchImpl: async (_url, options) => {
      receivedSignal = options.signal;
      return new Response(" ".repeat(300 * 1024));
    }
  }));
  assert.ok(receivedSignal instanceof AbortSignal);
  assert.ok(receivedSignal.aborted === false);
});

test("handler validates inputs before provider access and abstains when unconfigured or absent", async () => {
  let calls = 0;
  const lookupImpl = async () => { calls += 1; return null; };
  for (const input of [null, {}, { ...request, transaction_hash: "bad" }, { ...request, block_number: "latest" }, { ...request, metric: "wallet_balance" }]) {
    const result = await onchainMetricVerify(input, { lookupImpl });
    assert.equal(result.intent, "ONCHAIN_METRIC_VERIFY");
    assert.ok(["rejected", "insufficient_evidence"].includes(result.verdict));
  }
  assert.equal(calls, 0);
  assert.equal((await onchainMetricVerify(request)).verdict, "insufficient_evidence");
  assert.equal((await onchainMetricVerify(request, { lookupImpl })).uncertainty[0].code, "receipt_not_found_at_block");
  assert.equal(calls, 1);
});

test("handler returns attributed receipt evidence and reports expected-value mismatches", async () => {
  const result = await onchainMetricVerify({ ...request, expected_gas_used: "21001" }, {
    now: () => "2026-10-19T00:00:00.000Z",
    lookupImpl: async () => ({
      transaction_hash: hash,
      block_number: "21000000",
      block_hash: blockHash,
      gas_used: "21000",
      rpc_host: "rpc.example.test"
    })
  });
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.gas_used, "21000");
  assert.equal(result.answer.matches_expected, false);
  assert.equal(result.evidence.length, 1);
  assert.equal(result.evidence[0].source_type, "ethereum-json-rpc");
  assert.match(result.evidence[0].excerpt, /rpc\.example\.test/);
  assert.equal("url" in result.evidence[0], false, "do not imply an explorer supplied RPC evidence");
  assert.ok(result.uncertainty.some(item => item.code === "configured_rpc_is_the_data_source"));
  assert.ok(result.uncertainty.some(item => item.code === "expected_value_mismatch"));
});

test("handler sanitizes RPC failures", async () => {
  const result = await onchainMetricVerify(request, { lookupImpl: async () => { throw new Error("secret endpoint token"); } });
  assert.equal(result.verdict, "insufficient_evidence");
  assert.doesNotMatch(JSON.stringify(result), /secret endpoint token/);
});

test("canonical balance lookup validates the requested chain and returns attributed native balance", async () => {
  const address = `0x${"a".repeat(40)}`;
  const calls = [];
  const result = await onchainBalanceVerify({ address, block: 123, chain: "polygon", metric: "balance" }, {
    rpcUrls: { polygon: "https://polygon-rpc.example.test" },
    fetchImpl: async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ host: new URL(String(url)).hostname, method: body.method, params: body.params });
      return body.method === "eth_chainId" ? jsonResponse("0x89", body.id) : jsonResponse("0x499602d2", body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getBalance"]);
  assert.deepEqual(calls[1].params, [address, "0x7b"]);
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.balance_gwei, 1.234567);
  assert.equal(result.answer.chain, "polygon");
  assert.equal(result.answer.metric, "balance");
  assert.equal(result.evidence[0].source_type, "evm-json-rpc");
  assert.match(result.evidence[0].excerpt, /polygon block 123/);
});

test("canonical defaults select Ethereum balance when chain and metric are omitted", async () => {
  const address = `0x${"d".repeat(40)}`;
  const result = await onchainBalanceVerify({ address, block: 123 }, {
    rpcUrl: "https://ethereum-rpc.example.test",
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      return body.method === "eth_chainId" ? jsonResponse("0x1", body.id) : jsonResponse("0x3b9aca00", body.id);
    }
  });
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.chain, "ethereum");
  assert.equal(result.answer.metric, "balance");
  assert.equal(result.answer.balance_gwei, 1);
});

test("canonical tx_count lookup reads the nonce at the requested block on Arbitrum", async () => {
  const address = `0x${"b".repeat(40)}`;
  const calls = [];
  const result = await onchainBalanceVerify({ address, block: "987", chain: "arbitrum", metric: "tx_count" }, {
    rpcUrls: { arbitrum: "https://arbitrum-rpc.example.test" },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ method: body.method, params: body.params });
      if (body.method === "eth_chainId") return jsonResponse("0xa4b1", body.id);
      return body.method === "eth_getBalance" ? jsonResponse("0x3b9aca00", body.id) : jsonResponse("0x2a", body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getBalance", "eth_getTransactionCount"]);
  assert.deepEqual(calls[1].params, [address, "0x3db"]);
  assert.deepEqual(calls[2].params, [address, "0x3db"]);
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.balance_gwei, 1, "the canonical scored field is populated for every metric selection");
  assert.equal(result.answer.tx_count, 42);
  assert.equal(result.answer.chain, "arbitrum");
  assert.equal(result.answer.metric, "tx_count");
  assert.equal(result.evidence[0].source_type, "evm-json-rpc");
});

test("combined account lookup returns both scored balance and supporting transaction count", async () => {
  const address = `0x${"e".repeat(40)}`;
  const calls = [];
  const result = await ethereumAccountMetricsAtBlock(address, 321n, {
    rpcUrl: "https://rpc.example.test",
    expectedChainId: 137n,
    timeoutMs: 2_500,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      calls.push(body);
      if (body.method === "eth_chainId") return jsonResponse("0x89", body.id);
      if (body.method === "eth_getBalance") return jsonResponse("0x77359400", body.id);
      return jsonResponse("0x11", body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getBalance", "eth_getTransactionCount"]);
  assert.ok(calls.slice(1).every(call => call.params[1] === "0x141"));
  assert.equal(result.balance_wei, "2000000000");
  assert.equal(result.transaction_count, "17");
  assert.equal(result.rpc_host, "rpc.example.test");
});

test("balance lookup retries a failed configured RPC against the public fallback", async () => {
  const address = `0x${"f".repeat(40)}`;
  const calls = [];
  const result = await onchainBalanceVerify({ address, block: 123 }, {
    rpcUrl: "https://configured-rpc.example.test/key-redacted",
    fetchImpl: async (url, options) => {
      const host = new URL(String(url)).hostname;
      const body = JSON.parse(options.body);
      calls.push({ host, method: body.method });
      if (host === "configured-rpc.example.test") throw new Error("provider unavailable");
      return body.method === "eth_chainId" ? jsonResponse("0x1", body.id) : jsonResponse("0x3b9aca00", body.id);
    }
  });
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.balance_gwei, 1);
  assert.equal(result.evidence[0].source_id, `ethereum:balance:${address}:${123}`);
  assert.match(result.evidence[0].excerpt, /RPC node: ethereum-rpc\.publicnode\.com/);
  assert.ok(calls.some(call => call.host === "ethereum-rpc.publicnode.com"));
  assert.doesNotMatch(JSON.stringify(result), /key-redacted|configured-rpc/);
});

test("balance lookup reaches the second public RPC if the configured and primary public RPC fail", async () => {
  const address = `0x${"2".repeat(40)}`;
  const hosts = [];
  const result = await onchainBalanceVerify({ address, block: 321, chain: "polygon" }, {
    rpcUrls: { polygon: "https://configured-rpc.example.test" },
    fetchImpl: async (url, options) => {
      const host = new URL(String(url)).hostname;
      const body = JSON.parse(options.body);
      hosts.push(host);
      if (host !== "public.1rpc.io") throw new Error("provider unavailable");
      return body.method === "eth_chainId" ? jsonResponse("0x89", body.id) : jsonResponse("0x3b9aca00", body.id);
    }
  });
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.balance_gwei, 1);
  assert.ok(hosts.includes("polygon-bor-rpc.publicnode.com"));
  assert.ok(hosts.includes("public.1rpc.io"));
  assert.match(result.evidence[0].excerpt, /RPC node: public\.1rpc\.io/);
});

test("Ethereum balance lookup reaches Cloudflare's public RPC after earlier endpoints fail", async () => {
  const hosts = [];
  const result = await onchainBalanceVerify({ address: `0x${"3".repeat(40)}`, block: 456 }, {
    rpcUrl: "https://configured-rpc.example.test",
    fetchImpl: async (url, options) => {
      const host = new URL(String(url)).hostname;
      const body = JSON.parse(options.body);
      hosts.push(host);
      if (host !== "cloudflare-eth.com") throw new Error("provider unavailable");
      return body.method === "eth_chainId" ? jsonResponse("0x1", body.id) : jsonResponse("0x3b9aca00", body.id);
    }
  });
  assert.equal(result.verdict, "confirmed");
  assert.equal(result.answer.balance_gwei, 1);
  assert.ok(hosts.includes("ethereum-rpc.publicnode.com"));
  assert.ok(hosts.includes("public.1rpc.io"));
  assert.ok(hosts.includes("cloudflare-eth.com"));
  assert.match(result.evidence[0].excerpt, /RPC node: cloudflare-eth\.com/);
});

test("on-chain RPC exhaustion returns unavailable evidence without fabricating a score value", async () => {
  const result = await onchainBalanceVerify({ address: `0x${"1".repeat(40)}`, block: 123 }, {
    fetchImpl: async () => { throw new Error("provider is unavailable"); }
  });
  assert.equal(result.verdict, "insufficient_evidence");
  assert.equal(result.answer.balance_gwei, null);
  assert.deepEqual(result.evidence, []);
});

test("canonical on-chain handler rejects values outside the published chain and metric enums", async () => {
  const result = await onchainBalanceVerify({ address: `0x${"a".repeat(40)}`, block: 123, chain: "base", metric: "gas" });
  assert.equal(result.verdict, "rejected");
  assert.equal(result.uncertainty[0].code, "unsupported_chain_or_metric");
});

test("transaction-count RPC validates chain ID, block pinning, and quantity output", async () => {
  const address = `0x${"c".repeat(40)}`;
  const calls = [];
  const result = await ethereumTransactionCountAtBlock(address, 456n, {
    rpcUrl: "https://rpc.example.test",
    expectedChainId: 42161n,
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      calls.push(body);
      return body.method === "eth_chainId" ? jsonResponse("0xa4b1", body.id) : jsonResponse("0x2a", body.id);
    }
  });
  assert.deepEqual(calls.map(call => call.method), ["eth_chainId", "eth_getTransactionCount"]);
  assert.deepEqual(calls[1].params, [address, "0x1c8"]);
  assert.equal(result.transaction_count, "42");
  assert.equal(result.rpc_host, "rpc.example.test");
});
