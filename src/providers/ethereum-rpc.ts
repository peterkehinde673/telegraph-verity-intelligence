const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_BLOCK_NUMBER = (1n << 64n) - 1n;

export interface EthereumReceiptMetric {
  transaction_hash: string;
  block_number: string;
  block_hash: string;
  gas_used: string;
  rpc_host: string;
}

export interface EthereumRpcOptions {
  rpcUrl: string;
  expectedChainId?: bigint;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readJsonLimited(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("Ethereum RPC returned an empty response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("Ethereum RPC response exceeded the configured limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString("utf8"));
}

function quantity(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) return null;
  try {
    return BigInt(value);
  } catch {
    return null;
  }
}

export function parseBlockNumber(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]{0,19})$/.test(value)) return null;
  try {
    const parsed = BigInt(value);
    return parsed <= MAX_BLOCK_NUMBER ? parsed : null;
  } catch {
    return null;
  }
}

async function rpcCall(
  endpoint: URL,
  method: "eth_chainId" | "eth_getTransactionReceipt" | "eth_getBalance" | "eth_getTransactionCount",
  params: unknown[],
  id: number,
  fetchImpl: typeof fetch,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<unknown> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > REQUEST_TIMEOUT_MS) {
    throw new Error("Ethereum RPC timeout must be an integer between 1 and 10000 milliseconds.");
  }
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Ethereum RPC returned HTTP ${response.status}.`);
  const payload: unknown = await readJsonLimited(response);
  if (!isRecord(payload) || payload.jsonrpc !== "2.0" || payload.id !== id || "error" in payload || !("result" in payload)) {
    throw new Error("Ethereum RPC returned an invalid JSON-RPC response.");
  }
  return payload.result;
}

export async function ethereumBalanceAtBlock(
  address: string,
  blockNumber: bigint,
  options: EthereumRpcOptions
): Promise<{ address: string; block_number: string; balance_wei: string; rpc_host: string }> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address) || blockNumber < 0n || blockNumber > MAX_BLOCK_NUMBER) {
    throw new Error("Ethereum balance request contains an invalid address or block number.");
  }
  let endpoint: URL;
  try { endpoint = new URL(options.rpcUrl); }
  catch { throw new Error("Ethereum RPC endpoint is invalid."); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Ethereum RPC endpoint must be an HTTPS URL without embedded credentials or a fragment.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const expectedChainId = options.expectedChainId ?? 1n;
  const chainId = quantity(await rpcCall(endpoint, "eth_chainId", [], 1, fetchImpl, options.timeoutMs));
  if (chainId !== expectedChainId) throw new Error("The configured RPC endpoint is not connected to the requested EVM network.");
  const balance = quantity(await rpcCall(endpoint, "eth_getBalance", [address.toLowerCase(), `0x${blockNumber.toString(16)}`], 2, fetchImpl, options.timeoutMs));
  if (balance === null) throw new Error("Ethereum RPC returned an invalid balance quantity.");
  return { address: address.toLowerCase(), block_number: blockNumber.toString(10), balance_wei: balance.toString(10), rpc_host: endpoint.hostname };
}

export async function ethereumTransactionCountAtBlock(
  address: string,
  blockNumber: bigint,
  options: EthereumRpcOptions
): Promise<{ address: string; block_number: string; transaction_count: string; rpc_host: string }> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address) || blockNumber < 0n || blockNumber > MAX_BLOCK_NUMBER) {
    throw new Error("Ethereum transaction-count request contains an invalid address or block number.");
  }
  let endpoint: URL;
  try { endpoint = new URL(options.rpcUrl); }
  catch { throw new Error("Ethereum RPC endpoint is invalid."); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Ethereum RPC endpoint must be an HTTPS URL without embedded credentials or a fragment.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const expectedChainId = options.expectedChainId ?? 1n;
  const chainId = quantity(await rpcCall(endpoint, "eth_chainId", [], 1, fetchImpl, options.timeoutMs));
  if (chainId !== expectedChainId) throw new Error("The configured RPC endpoint is not connected to the requested EVM network.");
  const count = quantity(await rpcCall(endpoint, "eth_getTransactionCount", [address.toLowerCase(), `0x${blockNumber.toString(16)}`], 2, fetchImpl, options.timeoutMs));
  if (count === null || count > 1_000_000_000_000n) {
    throw new Error("Ethereum RPC returned an invalid transaction count.");
  }
  return {
    address: address.toLowerCase(),
    block_number: blockNumber.toString(10),
    transaction_count: count.toString(10),
    rpc_host: endpoint.hostname
  };
}

export async function ethereumAccountMetricsAtBlock(
  address: string,
  blockNumber: bigint,
  options: EthereumRpcOptions
): Promise<{ address: string; block_number: string; balance_wei: string; transaction_count: string; rpc_host: string }> {
  if (!/^0x[a-fA-F0-9]{40}$/.test(address) || blockNumber < 0n || blockNumber > MAX_BLOCK_NUMBER) {
    throw new Error("Ethereum account-metrics request contains an invalid address or block number.");
  }
  let endpoint: URL;
  try { endpoint = new URL(options.rpcUrl); }
  catch { throw new Error("Ethereum RPC endpoint is invalid."); }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Ethereum RPC endpoint must be an HTTPS URL without embedded credentials or a fragment.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const expectedChainId = options.expectedChainId ?? 1n;
  const chainId = quantity(await rpcCall(endpoint, "eth_chainId", [], 1, fetchImpl, options.timeoutMs));
  if (chainId !== expectedChainId) throw new Error("The configured RPC endpoint is not connected to the requested EVM network.");

  const account = address.toLowerCase();
  const blockTag = `0x${blockNumber.toString(16)}`;
  const [balanceValue, countValue] = await Promise.all([
    rpcCall(endpoint, "eth_getBalance", [account, blockTag], 2, fetchImpl, options.timeoutMs),
    rpcCall(endpoint, "eth_getTransactionCount", [account, blockTag], 3, fetchImpl, options.timeoutMs)
  ]);
  const balance = quantity(balanceValue);
  const count = quantity(countValue);
  if (balance === null || count === null || count > 1_000_000_000_000n) {
    throw new Error("Ethereum RPC returned invalid account metrics.");
  }
  return {
    address: account,
    block_number: blockNumber.toString(10),
    balance_wei: balance.toString(10),
    transaction_count: count.toString(10),
    rpc_host: endpoint.hostname
  };
}

export async function ethereumTransactionGasUsed(
  transactionHash: string,
  expectedBlock: bigint,
  options: EthereumRpcOptions
): Promise<EthereumReceiptMetric | null> {
  let endpoint: URL;
  try {
    endpoint = new URL(options.rpcUrl);
  } catch {
    throw new Error("Ethereum RPC endpoint is invalid.");
  }
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error("Ethereum RPC endpoint must be an HTTPS URL without embedded credentials or a fragment.");
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const chainId = quantity(await rpcCall(endpoint, "eth_chainId", [], 1, fetchImpl, options.timeoutMs));
  if (chainId !== 1n) throw new Error("The configured Ethereum RPC endpoint is not connected to Ethereum mainnet.");

  const receipt = await rpcCall(endpoint, "eth_getTransactionReceipt", [transactionHash], 2, fetchImpl, options.timeoutMs);
  if (receipt === null) return null;
  if (!isRecord(receipt) ||
      typeof receipt.transactionHash !== "string" || receipt.transactionHash.toLowerCase() !== transactionHash.toLowerCase() ||
      typeof receipt.blockHash !== "string" || !/^0x[0-9a-f]{64}$/i.test(receipt.blockHash)) {
    throw new Error("Ethereum RPC returned a malformed transaction receipt.");
  }
  const blockNumber = quantity(receipt.blockNumber);
  const gasUsed = quantity(receipt.gasUsed);
  if (blockNumber === null || gasUsed === null) throw new Error("Ethereum RPC receipt omitted a valid block number or gas-used value.");
  if (blockNumber !== expectedBlock) return null;

  return {
    transaction_hash: transactionHash.toLowerCase(),
    block_number: blockNumber.toString(10),
    block_hash: receipt.blockHash.toLowerCase(),
    gas_used: gasUsed.toString(10),
    rpc_host: endpoint.hostname
  };
}
