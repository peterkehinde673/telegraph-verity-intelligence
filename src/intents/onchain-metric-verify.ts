import type { VerityResponse } from "../contracts/verity-response.js";
import { normalizeEvidence } from "../evidence/normalize.js";
import { ethereumAccountMetricsAtBlock, ethereumBalanceAtBlock, ethereumTransactionCountAtBlock, ethereumTransactionGasUsed, parseBlockNumber, type EthereumRpcOptions } from "../providers/ethereum-rpc.js";

const HASH_PATTERN = /^0x[a-fA-F0-9]{64}$/;
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]{0,39})$/;

export interface OnchainMetricAnswer {
  network: "ethereum-mainnet";
  metric: "transaction_gas_used";
  transaction_hash: string;
  block_number: string;
  gas_used: string | null;
  expected_gas_used: string | null;
  matches_expected: boolean | null;
}

export interface OnchainMetricVerifyOptions extends Partial<EthereumRpcOptions> {
  rpcUrls?: Partial<Record<OnchainChain, string>>;
  lookupImpl?: (transactionHash: string, blockNumber: bigint) => Promise<Awaited<ReturnType<typeof ethereumTransactionGasUsed>>>;
  lookupBalanceImpl?: (address: string, blockNumber: bigint) => Promise<Awaited<ReturnType<typeof ethereumBalanceAtBlock>>>;
  lookupChainBalanceImpl?: (address: string, blockNumber: bigint, chain: OnchainChain) => Promise<Awaited<ReturnType<typeof ethereumBalanceAtBlock>>>;
  lookupTransactionCountImpl?: (address: string, blockNumber: bigint, chain: OnchainChain) => Promise<Awaited<ReturnType<typeof ethereumTransactionCountAtBlock>>>;
  now?: () => string;
}

export type OnchainChain = "ethereum" | "polygon" | "arbitrum";
type OnchainMetric = "balance" | "tx_count";

const ONCHAIN_RPC_TIMEOUT_MS = 2_500;
const ONCHAIN_CHAINS: Record<OnchainChain, { chainId: bigint; envVar: string; publicRpc: string; fallbackRpc: string; additionalRpc?: string }> = {
  ethereum: { chainId: 1n, envVar: "ETHEREUM_RPC_URL", publicRpc: "https://ethereum-rpc.publicnode.com", fallbackRpc: "https://public.1rpc.io/eth", additionalRpc: "https://cloudflare-eth.com" },
  polygon: { chainId: 137n, envVar: "POLYGON_RPC_URL", publicRpc: "https://polygon-bor-rpc.publicnode.com", fallbackRpc: "https://public.1rpc.io/matic" },
  arbitrum: { chainId: 42161n, envVar: "ARBITRUM_RPC_URL", publicRpc: "https://arbitrum-one-rpc.publicnode.com", fallbackRpc: "https://public.1rpc.io/arb" }
};

function rpcUrlFor(chain: OnchainChain, options: OnchainMetricVerifyOptions): string {
  const explicit = options.rpcUrls?.[chain]?.trim();
  if (explicit) return explicit;
  if (chain === "ethereum" && options.rpcUrl?.trim()) return options.rpcUrl.trim();
  return process.env[ONCHAIN_CHAINS[chain].envVar]?.trim() || ONCHAIN_CHAINS[chain].publicRpc;
}

function rpcUrlsFor(chain: OnchainChain, options: OnchainMetricVerifyOptions): string[] {
  return [...new Set([
    rpcUrlFor(chain, options),
    ONCHAIN_CHAINS[chain].publicRpc,
    ONCHAIN_CHAINS[chain].fallbackRpc,
    ...(ONCHAIN_CHAINS[chain].additionalRpc ? [ONCHAIN_CHAINS[chain].additionalRpc] : [])
  ])];
}

async function withRpcFallback<T>(urls: string[], lookup: (url: string) => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (const url of urls) {
    try {
      return await lookup(url);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("No on-chain RPC endpoint is configured.");
}

export async function onchainBalanceVerify(input: unknown, options: OnchainMetricVerifyOptions = {}): Promise<VerityResponse<Record<string, unknown>>> {
  const value = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const address = typeof value.address === "string" ? value.address.trim() : "";
  const chainValue = value.chain === undefined ? "ethereum" : value.chain;
  const metricValue = value.metric === undefined ? "balance" : value.metric;
  const chain = chainValue as OnchainChain;
  const metric = metricValue as OnchainMetric;
  const blockValue = typeof value.block === "number" && Number.isSafeInteger(value.block) && value.block >= 0
    ? String(value.block)
    : typeof value.block === "string" ? value.block.trim() : "";
  const blockNumber = parseBlockNumber(blockValue);
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const baseAnswer = {
    address,
    block: blockValue,
    chain: typeof chainValue === "string" ? chainValue : "",
    metric: typeof metricValue === "string" ? metricValue : ""
  };
  const unavailable = (code: string, message: string): VerityResponse<Record<string, unknown>> => ({
    intent: "ONCHAIN_METRIC_VERIFY", verdict: "insufficient_evidence", confidence: 0,
    answer: { ...baseAnswer, ...(metric === "tx_count" ? { tx_count: null } : { balance_gwei: null }) }, evidence: [],
    uncertainty: [{ code, message }], retrieved_at: retrievedAt
  });
  if (!Object.hasOwn(ONCHAIN_CHAINS, chain) || (metric !== "balance" && metric !== "tx_count")) {
    return { intent: "ONCHAIN_METRIC_VERIFY", verdict: "rejected", confidence: 1,
      answer: { ...baseAnswer, balance_gwei: null, tx_count: null }, evidence: [],
      uncertainty: [{ code: "unsupported_chain_or_metric", message: "Supported chains are ethereum, polygon, and arbitrum; supported metrics are balance and tx_count." }], retrieved_at: retrievedAt };
  }
  if (!/^0x[a-fA-F0-9]{40}$/.test(address) || blockNumber === null || blockNumber > 1_000_000_000_000n) {
    return { intent: "ONCHAIN_METRIC_VERIFY", verdict: "rejected", confidence: 1,
      answer: { ...baseAnswer, ...(metric === "tx_count" ? { tx_count: null } : { balance_gwei: null }) }, evidence: [],
      uncertainty: [{ code: "invalid_onchain_request", message: "Provide a valid EVM address and a block number from 0 to 1000000000000." }], retrieved_at: retrievedAt };
  }
  try {
    const rpcUrls = rpcUrlsFor(chain, options);
    const rpcOptions = {
      expectedChainId: ONCHAIN_CHAINS[chain].chainId,
      timeoutMs: ONCHAIN_RPC_TIMEOUT_MS,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {})
    };
    if (metric === "tx_count") {
      let balanceWei: string;
      let countText: string;
      let rpcHost: string;
      if (!options.lookupTransactionCountImpl && !options.lookupChainBalanceImpl && !options.lookupBalanceImpl) {
        const result = await withRpcFallback(rpcUrls, (rpcUrl) => ethereumAccountMetricsAtBlock(address, blockNumber, { ...rpcOptions, rpcUrl }));
        balanceWei = result.balance_wei;
        countText = result.transaction_count;
        rpcHost = result.rpc_host;
      } else {
        const balanceLookup = options.lookupChainBalanceImpl
          ? options.lookupChainBalanceImpl(address, blockNumber, chain)
          : chain === "ethereum" && options.lookupBalanceImpl
            ? options.lookupBalanceImpl(address, blockNumber)
            : withRpcFallback(rpcUrls, (rpcUrl) => ethereumBalanceAtBlock(address, blockNumber, { ...rpcOptions, rpcUrl }));
        const countLookup = options.lookupTransactionCountImpl
          ? options.lookupTransactionCountImpl(address, blockNumber, chain)
          : withRpcFallback(rpcUrls, (rpcUrl) => ethereumTransactionCountAtBlock(address, blockNumber, { ...rpcOptions, rpcUrl }));
        const [balanceResult, countResult] = await Promise.all([balanceLookup, countLookup]);
        balanceWei = balanceResult.balance_wei;
        countText = countResult.transaction_count;
        rpcHost = countResult.rpc_host;
      }
      const count = Number(countText);
      if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000_000_000) throw new Error("invalid_transaction_count");
      const balanceGwei = Number((BigInt(balanceWei) / 1000n).toString()) / 1_000_000;
      const answer = {
        ...baseAnswer,
        address,
        block: blockNumber.toString(10),
        balance_gwei: balanceGwei,
        balance_wei: balanceWei,
        tx_count: count,
        rpc_host: rpcHost
      };
      const evidence = normalizeEvidence({
        source_id: `${chain}:account-metrics:${address.toLowerCase()}:${blockNumber}`,
        source_type: "evm-json-rpc",
        title: `${chain} account balance and transaction count at block ${blockNumber}`,
        excerpt: `${address.toLowerCase()} had ${balanceGwei} Gwei (${balanceWei} Wei) and transaction count ${count} on ${chain} at block ${blockNumber}. Independently reproducible with eth_getBalance and eth_getTransactionCount at that chain and block. RPC node: ${rpcHost}.`,
        retrieved_at: retrievedAt
      });
      return { intent: "ONCHAIN_METRIC_VERIFY", verdict: "confirmed", confidence: 1, answer, evidence: [evidence],
        uncertainty: [{ code: "single_rpc_source", message: "The value reflects one RPC response. It can be independently reproduced by querying the same address and block on the stated chain." }], retrieved_at: retrievedAt };
    }

    const result = options.lookupChainBalanceImpl
      ? await options.lookupChainBalanceImpl(address, blockNumber, chain)
      : chain === "ethereum" && options.lookupBalanceImpl
        ? await options.lookupBalanceImpl(address, blockNumber)
        : await withRpcFallback(rpcUrls, (rpcUrl) => ethereumBalanceAtBlock(address, blockNumber, { ...rpcOptions, rpcUrl }));
    const balanceWei = BigInt(result.balance_wei);
    // The published contract expresses native-token balances in Gwei to six decimals.
    const balanceGwei = Number((balanceWei / 1000n).toString()) / 1_000_000;
    const answer = {
      ...baseAnswer,
      balance_gwei: balanceGwei,
      balance_wei: result.balance_wei,
      address: result.address,
      block: result.block_number,
      chain,
      rpc_host: result.rpc_host
    };
    const evidence = normalizeEvidence({
      source_id: `${chain}:balance:${result.address}:${result.block_number}`,
      source_type: "evm-json-rpc",
      title: `${chain} native-token balance at block ${result.block_number}`,
      excerpt: `${result.address} had ${balanceGwei} Gwei (${result.balance_wei} Wei) at ${chain} block ${result.block_number}. Independently reproducible with eth_getBalance at that chain and block. RPC node: ${result.rpc_host}.`,
      retrieved_at: retrievedAt
    });
    return { intent: "ONCHAIN_METRIC_VERIFY", verdict: "confirmed", confidence: 1, answer, evidence: [evidence],
      uncertainty: [{ code: "single_rpc_source", message: "The value reflects one RPC response. It can be independently reproduced by querying the same address and block on the stated chain." }], retrieved_at: retrievedAt };
  } catch {
    return unavailable("onchain_rpc_failed", `The ${chain} RPC endpoint could not return a valid ${metric} value at the requested block.`);
  }
}

function emptyAnswer(transactionHash = "", blockNumber = "", expected: string | null = null): OnchainMetricAnswer {
  return {
    network: "ethereum-mainnet",
    metric: "transaction_gas_used",
    transaction_hash: transactionHash,
    block_number: blockNumber,
    gas_used: null,
    expected_gas_used: expected,
    matches_expected: null
  };
}

function abstain(
  answer: OnchainMetricAnswer,
  retrievedAt: string,
  code: string,
  message: string
): VerityResponse<OnchainMetricAnswer> {
  return {
    intent: "ONCHAIN_METRIC_VERIFY",
    verdict: "insufficient_evidence",
    confidence: 0,
    answer,
    evidence: [],
    uncertainty: [{ code, message }],
    retrieved_at: retrievedAt
  };
}

export async function onchainMetricVerify(input: unknown, options: OnchainMetricVerifyOptions = {}): Promise<VerityResponse<OnchainMetricAnswer>> {
  const value = input && typeof input === "object" && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
  const transactionHash = typeof value.transaction_hash === "string" ? value.transaction_hash.trim() : "";
  const blockText = typeof value.block_number === "string" ? value.block_number.trim() : "";
  const blockNumber = parseBlockNumber(blockText);
  const expected = typeof value.expected_gas_used === "string" ? value.expected_gas_used.trim() : null;
  const retrievedAt = options.now?.() ?? new Date().toISOString();
  const answer = emptyAnswer(transactionHash.toLowerCase(), blockText, expected);

  if (value.metric !== "transaction_gas_used") {
    return {
      intent: "ONCHAIN_METRIC_VERIFY", verdict: "rejected", confidence: 1, answer, evidence: [],
      uncertainty: [{ code: "unsupported_metric", message: "This implementation supports only the transaction_gas_used metric." }],
      retrieved_at: retrievedAt
    };
  }
  if (!HASH_PATTERN.test(transactionHash) || blockNumber === null ||
      (expected !== null && !DECIMAL_PATTERN.test(expected))) {
    return {
      intent: "ONCHAIN_METRIC_VERIFY", verdict: "rejected", confidence: 1, answer, evidence: [],
      uncertainty: [{ code: "invalid_metric_request", message: "Provide an Ethereum transaction hash, a decimal block number, and an optional non-negative decimal expected_gas_used value." }],
      retrieved_at: retrievedAt
    };
  }
  if (!options.lookupImpl && !options.rpcUrl?.trim()) {
    return abstain(answer, retrievedAt, "ethereum_rpc_unconfigured", "An Ethereum mainnet JSON-RPC endpoint is required for this lookup.");
  }

  try {
    const receipt = options.lookupImpl
      ? await options.lookupImpl(transactionHash, blockNumber)
      : await ethereumTransactionGasUsed(transactionHash, blockNumber, { rpcUrl: options.rpcUrl! });
    if (!receipt) return abstain(answer, retrievedAt, "receipt_not_found_at_block", "No transaction receipt was returned for this transaction at the requested block.");
    const gas = BigInt(receipt.gas_used);
    const matches = expected === null ? null : gas === BigInt(expected);
    const resultAnswer: OnchainMetricAnswer = {
      ...answer,
      transaction_hash: receipt.transaction_hash,
      block_number: receipt.block_number,
      gas_used: receipt.gas_used,
      matches_expected: matches
    };
    const evidence = normalizeEvidence({
      source_id: `ethereum-mainnet:receipt:${receipt.transaction_hash}:${receipt.block_hash}`,
      source_type: "ethereum-json-rpc",
      title: `Ethereum transaction receipt at block ${receipt.block_number}`,
      excerpt: `Transaction ${receipt.transaction_hash} was included in block ${receipt.block_number} (${receipt.block_hash}); gasUsed=${receipt.gas_used}. RPC node: ${receipt.rpc_host}.`,
      retrieved_at: retrievedAt
    });

    return {
      intent: "ONCHAIN_METRIC_VERIFY",
      verdict: "confirmed",
      confidence: 1,
      answer: resultAnswer,
      evidence: [evidence],
      uncertainty: [
        { code: "configured_rpc_is_the_data_source", message: "This result reflects the configured Ethereum RPC node; the receipt is not independently cross-checked against another node or a light client." },
        ...(matches === false ? [{ code: "expected_value_mismatch", message: "The retrieved gas-used value does not match the supplied expected_gas_used value." }] : [])
      ],
      retrieved_at: retrievedAt
    };
  } catch {
    return abstain(answer, retrievedAt, "ethereum_rpc_failed", "The configured Ethereum RPC endpoint could not return a valid mainnet transaction receipt.");
  }
}
