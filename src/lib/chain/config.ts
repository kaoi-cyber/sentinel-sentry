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

/** Wallet client for one of the generated testnet keys (reporter or operator). */
export function walletFor(envName: "REPORTER_KEY" | "OPERATOR_KEY") {
  const key = process.env[envName];
  if (!key) throw new Error(`${envName} is missing from .env.local — run \`npm run setup\` first.`);
  const account = privateKeyToAccount(key as Hex);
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
