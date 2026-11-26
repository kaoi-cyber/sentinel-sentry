// Server/script-only multisig helpers: deployment info, files, signing and execution.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createWalletClient, http, recoverMessageAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount, type LocalAccount, type PrivateKeyAccount } from "viem/accounts";
import { chain, chainName, keysFromEnv, publicClient, rpcUrl } from "../chain/config";
import type { CheckResult, HackPattern } from "./check";
import { patternApprovalMessage, type LearnedIncident } from "./learnedPatterns";
import { safeTypedData, type SafeTx, type SafeTxJson } from "./safe";
import artifacts from "./safe-artifacts.json";
import guardArtifact from "./safe-guard-artifact.json";

export const SAFE_ABI = artifacts.Safe.abi;
export const SAFE_GUARD_ABI = guardArtifact.abi;

export type MultisigDeployment = {
  chain: string;
  safe: Address;
  guard: Address;
  singleton: Address;
  factory: Address;
  multiSend: Address;
  owners: Address[];
  threshold: number;
  sentinel: Address;
  contacts: Address[];
  perTxLimit: string;
  overrideDelay: number;
  deployedAt: string;
};

export function multisigFile(root = process.cwd()) {
  return path.join(root, "deployments", `${chainName()}-multisig.json`);
}

export function loadMultisig(root = process.cwd()): MultisigDeployment | null {
  const f = multisigFile(root);
  return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as MultisigDeployment) : null;
}

export function ownerAccounts(): PrivateKeyAccount[] {
  const { keys, problem } = keysFromEnv("SAFE_OWNER_KEYS");
  if (problem) throw new Error(`${problem}. It should be three 0x… keys separated by commas.`);
  if (keys.length < 2) throw new Error("SAFE_OWNER_KEYS needs at least 2 signer keys (the Safe is 2-of-3).");
  return keys.map((k) => privateKeyToAccount(k));
}

/** Safe-to-show configuration check for hosts: says ok / missing / invalid, never the values. */
export function configCheck() {
  const reporter = keysFromEnv("REPORTER_KEY");
  const owners = keysFromEnv("SAFE_OWNER_KEYS");
  return {
    REPORTER_KEY: reporter.problem ?? "ok",
    SAFE_OWNER_KEYS: owners.problem ?? (owners.keys.length >= 2 ? `ok (${owners.keys.length} keys)` : "needs at least 2 keys"),
    PUBLIC_DEMO: process.env.PUBLIC_DEMO === "1" ? "ok" : "not set to 1",
  };
}

// ---------------------------------------------------------------- files

export type Proposal = {
  id: string;
  scenario: string;
  title: string;
  shown: string;
  incident?: string;
  tx: SafeTxJson;
  safeTxHash: Hex;
  shownHash?: Hex;
  deviceHealthy: boolean;
  signers: Address[];
  signatures: Hex;
  createdAt: string;
};

export type Verdict = CheckResult & {
  proposalId: string;
  decidedAt: string;
  onchain: { kind: "approveTx" | "flagTx"; txHash: Hex | null; explorer: string | null; error?: string } | null;
};

export type Execution = { proposalId: string; at: string; ok: boolean; txHash: Hex | null; explorer: string | null; reason: string | null };

function readJson<T>(file: string, fallback: T): T {
  if (!existsSync(file)) return fallback;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

function writeJson(file: string, data: unknown) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(data, null, 2));
  renameSync(file + ".tmp", file);
}

export function msFiles(stateDir: string) {
  return {
    proposals: path.join(stateDir, "multisig-proposals.json"),
    verdicts: path.join(stateDir, "multisig-verdicts.json"),
    executions: path.join(stateDir, "multisig-executions.json"),
    incidents: path.join(stateDir, "incidents.json"),
  };
}

export const readProposals = (dir: string) => readJson<Proposal[]>(msFiles(dir).proposals, []);
export const writeProposals = (dir: string, p: Proposal[]) => writeJson(msFiles(dir).proposals, p);
export const readVerdicts = (dir: string) => readJson<Record<string, Verdict>>(msFiles(dir).verdicts, {});
export const writeVerdicts = (dir: string, v: Record<string, Verdict>) => writeJson(msFiles(dir).verdicts, v);
export const readExecutions = (dir: string) => readJson<Record<string, Execution>>(msFiles(dir).executions, {});
export const writeExecutions = (dir: string, e: Record<string, Execution>) => writeJson(msFiles(dir).executions, e);
export const readIncidents = (dir: string) => readJson<LearnedIncident[]>(msFiles(dir).incidents, []);
export const writeIncidents = (dir: string, i: LearnedIncident[]) => writeJson(msFiles(dir).incidents, i);

/** Learned patterns that count: approved AND signed by the treasury owner. Checked every time. */
export async function activePatterns(dir: string, guard: Address, owner: Address): Promise<{ patterns: HackPattern[]; incidents: LearnedIncident[] }> {
  const incidents = readIncidents(dir);
  const patterns: HackPattern[] = [];
  for (const i of incidents) {
    i.verified = false;
    if (i.status !== "approved" || !i.signature) continue;
    const signer = await recoverMessageAddress({ message: patternApprovalMessage(i, guard), signature: i.signature }).catch(() => null);
    i.verified = !!signer && signer.toLowerCase() === owner.toLowerCase();
    if (i.verified) patterns.push({ id: i.id, incidentName: i.name, ...i.pattern });
  }
  return { patterns, incidents };
}

// ---------------------------------------------------------------- signing + execution

/** Owners sign the EIP-712 Safe hash; Safe wants signatures sorted by signer address. */
export async function signSafeTx(owners: PrivateKeyAccount[], chainId: number, safe: Address, tx: SafeTx): Promise<Hex> {
  const sorted = [...owners].sort((a, b) => (a.address.toLowerCase() < b.address.toLowerCase() ? -1 : 1));
  const sigs = await Promise.all(sorted.map((o) => o.signTypedData(safeTypedData(chainId, safe, tx))));
  return `0x${sigs.map((s) => s.slice(2)).join("")}` as Hex;
}

export async function executeSafeTx(executor: LocalAccount, safe: Address, tx: SafeTx, signatures: Hex) {
  const pub = publicClient();
  const wallet = createWalletClient({ account: executor, chain: chain(), transport: http(rpcUrl()) });
  const args = [tx.to, tx.value, tx.data, tx.operation, tx.safeTxGas, tx.baseGas, tx.gasPrice, tx.gasToken, tx.refundReceiver, signatures] as const;
  try {
    await pub.simulateContract({ address: safe, abi: SAFE_ABI, functionName: "execTransaction", args, account: executor } as never);
  } catch (e) {
    // The guard refused: report its reason without spending gas.
    const msg = e instanceof Error ? e.message : String(e);
    const reason = msg.match(/reverted with the following reason:\s*\n?\s*(.+)/)?.[1] ?? msg.match(/Sentry[^"\n]*/)?.[0] ?? msg.split("\n")[0];
    return { ok: false, txHash: null, reason: reason.trim() };
  }
  const txHash = await wallet.writeContract({ address: safe, abi: SAFE_ABI, functionName: "execTransaction", args, gas: 600_000n } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
  return { ok: receipt.status === "success", txHash, reason: receipt.status === "success" ? null : "Transaction reverted" };
}
