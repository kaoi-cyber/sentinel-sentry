// Chain settings shared by the Node scripts (agent, deploy, demo) and the server API routes.
// Never imported by browser code: it reads keys from the environment.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import artifact from "./guard-artifact.json";

export const GUARD_ABI = artifact.abi as typeof artifact.abi;
export const GUARD_BYTECODE = artifact.bytecode as Hex;

/** A local test chain (ganache) for rehearsing without spending testnet BNB. */
export const localChain = defineChain({
  id: 1337,
  name: "Local test chain",
  nativeCurrency: { name: "Test BNB", symbol: "tBNB", decimals: 18 },
  rpcUrls: { default: { http: ["http://127.0.0.1:8547"] } },
});

export type ChainName = "bscTestnet" | "local";

export function chainName(): ChainName {
  return process.env.SENTRY_CHAIN === "local" ? "local" : "bscTestnet";
}

export function chain() {
  return chainName() === "local" ? localChain : bscTestnet;
}

export function rpcUrl(): string {
  return process.env.SENTRY_RPC_URL || chain().rpcUrls.default.http[0];
}

export function explorerTx(hash: string): string | null {
  return chainName() === "bscTestnet" ? `https://testnet.bscscan.com/tx/${hash}` : null;
}

export function explorerAddress(address: string): string | null {
  return chainName() === "bscTestnet" ? `https://testnet.bscscan.com/address/${address}` : null;
}

export function publicClient() {
  return createPublicClient({ chain: chain(), transport: http(rpcUrl()), pollingInterval: 1_000 });
}

/**
 * Reads private keys from an environment variable, forgiving the usual copy-paste slips on hosts
 * like Vercel: surrounding quotes, spaces, line breaks, or the "NAME=" prefix pasted into the value.
 * Never returns or logs the key itself in an error.
 */
export function keysFromEnv(envName: string): { keys: Hex[]; problem: string | null } {
  let raw = (process.env[envName] ?? "").trim();
  if (raw.startsWith(`${envName}=`)) raw = raw.slice(envName.length + 1);
  const parts = raw
    .split(/[\s,;]+/)
    .map((p) => p.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean)
    .map((p) => (/^[0-9a-fA-F]{64}$/.test(p) ? `0x${p}` : p));
  if (!parts.length) return { keys: [], problem: `${envName} is missing` };
  const bad = parts.filter((p) => !/^0x[0-9a-fA-F]{64}$/.test(p)).length;
  if (bad) return { keys: [], problem: `${envName} has ${bad} value(s) that are not a 0x + 64 hex private key` };
  return { keys: parts as Hex[], problem: null };
}

/** Wallet client for one of the generated testnet keys (reporter or operator). */
export function walletFor(envName: "REPORTER_KEY" | "OPERATOR_KEY") {
  const { keys, problem } = keysFromEnv(envName);
  if (problem) throw new Error(`${problem}. Locally run \`npm run setup\`; on a host, check its environment variables.`);
  const account = privateKeyToAccount(keys[0]);
  return createWalletClient({ account, chain: chain(), transport: http(rpcUrl()) });
}

export type Deployment = {
  chain: ChainName;
  guard: Address;
  owner: Address;
  operator: Address;
  reporter: Address;
  tripwire: Address;
  txHash: Hex;
  deployedAt: string;
};

export function deploymentFile(root = process.cwd()): string {
  return path.join(root, "deployments", `${chainName()}.json`);
}

export function loadDeployment(root = process.cwd()): Deployment | null {
  const file = deploymentFile(root);
  if (!existsSync(file)) return null;
  return JSON.parse(readFileSync(file, "utf8")) as Deployment;
}
