// Server-only: everything the dashboard shows, read from the agent's state file and the chain.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { formatEther, recoverMessageAddress, type Address, type Hex } from "viem";
import { chainName, explorerAddress, explorerTx, GUARD_ABI, loadDeployment, publicClient } from "../chain/config";
import type { Finding } from "../sentry/rules";
import { approvalMessage, emptyStore, type LearningStore } from "../sentry/learning";

function readLearning(): LearningStore {
  const file = path.join(stateDir(), "learning.json");
  if (!existsSync(file)) return emptyStore();
  try {
    return JSON.parse(readFileSync(file, "utf8")) as LearningStore;
  } catch {
    return emptyStore();
  }
}

// A rehearsal on the local chain can point the server at its own settings file.
let envLoaded = false;
export function loadServerEnv() {
  if (envLoaded) return;
  envLoaded = true;
  const file = process.env.SENTRY_ENV_FILE;
  if (!file || !existsSync(file)) return;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

export const stateDir = () => process.env.SENTRY_STATE_DIR || path.join(process.cwd(), ".sentry");

type AgentState = {
  agent: { pid: number; startedAt: string; lastTick: string; chain: string; hostname: string };
  checks: Record<string, { label: string; status: "ok" | "alert" | "off"; detail: string; lastRun: string | null }>;
  findings: Finding[];
  healthy: boolean;
  actions: { kind: string; healthy?: boolean; hash?: string; reason?: string; txHash: string | null; explorer: string | null; at: string }[];
  learning?: { approved: number; rulesHash: string; invalidSignatures: number; allowedEvents: number };
  phone?: { enabled: boolean; sent: number; lastError: string | null };
  lastError: string | null;
};

function readAgentState(): AgentState | null {
  const file = path.join(stateDir(), "state.json");
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as AgentState;
  } catch {
    return null;
  }
}

let deployBlock: bigint | null = null;

export type ActivityItem = { event: string; text: string; tone: "good" | "warn" | "bad" | "info"; txHash: string; explorer: string | null; block: string };

export async function getStatus() {
  loadServerEnv();
  const deployment = loadDeployment();
  const agent = readAgentState();
  const agentOnline = !!agent && Date.now() - new Date(agent.agent.lastTick).getTime() < 15_000;
  const learning = readLearning();
  // Check every "approved" rule's signature here too, so the page never shows a forged rule as signed.
  if (deployment) {
    for (const r of learning.rules) {
      if (r.status !== "approved") continue;
      const signer = await recoverMessageAddress({ message: approvalMessage(r, deployment.guard), signature: (r.signature ?? "0x") as Hex }).catch(() => null);
      (r as typeof r & { verified?: boolean }).verified = !!signer && signer.toLowerCase() === deployment.owner.toLowerCase();
    }
  }
  if (!deployment) return { ready: false as const, chain: chainName(), agent, agentOnline, learning };

  const pub = publicClient();
  const g = { address: deployment.guard, abi: GUARD_ABI } as const;
  const read = (functionName: string, args: unknown[] = []) => pub.readContract({ ...g, functionName, args } as never) as Promise<unknown>;

  try {
    const [balance, frozen, freezeReason, perTxLimit, dailyLimit, maxReportAge, lastHealthy, lastReportAt, lastReportHash, spentToday, pendingCount, latest] = await Promise.all([
      pub.getBalance({ address: deployment.guard }),
      read("frozen"),
      read("freezeReason"),
      read("perTxLimit"),
      read("dailyLimit"),
      read("maxReportAge"),
      read("lastHealthy"),
      read("lastReportAt"),
      read("lastReportHash"),
      read("spentToday"),
      read("pendingCount"),
      pub.getBlock(),
    ]);

    const count = Number(pendingCount as bigint);
    const pendingRaw = await Promise.all(Array.from({ length: Math.min(count, 20) }, (_, i) => count - 1 - i).map((i) => read("pending", [BigInt(i)]).then((p) => ({ i, p: p as [Address, bigint, boolean] }))));
    const pending = pendingRaw.filter(({ p }) => !p[2]).map(({ i, p }) => ({ id: i, to: p[0], amount: formatEther(p[1]) }));

    if (deployBlock === null) {
      const receipt = await pub.getTransactionReceipt({ hash: deployment.txHash }).catch(() => null);
      deployBlock = receipt?.blockNumber ?? 0n;
    }
    const from = latest.number - 4000n > deployBlock ? latest.number - 4000n : deployBlock;
    const logs = await pub.getContractEvents({ ...g, fromBlock: from, toBlock: latest.number }).catch(() => []);
    const activity: ActivityItem[] = (logs as unknown as { eventName: string; args: Record<string, unknown>; transactionHash: string; blockNumber: bigint }[])
      .slice(-25)
      .reverse()
      .map((l) => ({ ...describe(l.eventName, l.args), event: l.eventName, txHash: l.transactionHash, explorer: explorerTx(l.transactionHash), block: l.blockNumber.toString() }));

    // Wall clock, not the latest block: a quiet local chain only mines when there is a transaction.
    const ageSec = Math.max(0, Math.round(Date.now() / 1000) - Number(lastReportAt as bigint));
    return {
      ready: true as const,
      chain: chainName(),
      agent,
      agentOnline,
      learning,
      guard: {
        address: deployment.guard,
        explorer: explorerAddress(deployment.guard),
        owner: deployment.owner,
        operator: deployment.operator,
        reporter: deployment.reporter,
        tripwire: deployment.tripwire,
        balance: formatEther(balance),
        frozen: frozen as boolean,
        freezeReason: freezeReason as string,
        perTxLimit: formatEther(perTxLimit as bigint),
        dailyLimit: formatEther(dailyLimit as bigint),
        spentToday: formatEther(spentToday as bigint),
        maxReportAge: Number(maxReportAge as bigint),
        lastHealthy: lastHealthy as boolean,
        lastReportAgeSec: (lastReportAt as bigint) === 0n ? null : ageSec,
        lastReportHash: lastReportHash as string,
        reportFresh: (lastHealthy as boolean) && (lastReportAt as bigint) > 0n && ageSec <= Number(maxReportAge as bigint),
        pending,
      },
      activity,
    };
  } catch (e) {
    return { ready: false as const, chain: chainName(), agent, agentOnline, learning, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  }
}

const short = (a: unknown) => (typeof a === "string" ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const bnb = (v: unknown) => `${formatEther(v as bigint)} tBNB`;

function describe(event: string, a: Record<string, unknown>): { text: string; tone: ActivityItem["tone"] } {
  switch (event) {
    case "Deposited":
      return { text: `${bnb(a.amount)} deposited into the guard`, tone: "info" };
    case "HealthReported":
      return { text: `Device report ${String(a.reportHash).slice(0, 10)}… — ${a.healthy ? "healthy" : "UNHEALTHY"}`, tone: a.healthy ? "good" : "bad" };
    case "Frozen":
      return { text: `Guard FROZEN: ${a.reason}`, tone: "bad" };
    case "Unfrozen":
      return { text: `Guard unfrozen by the second device`, tone: "good" };
    case "WithdrawalSent":
      return { text: `Sent ${bnb(a.amount)} to ${short(a.to)}${a.pendingId !== undefined && (a.pendingId as bigint) < 2n ** 255n ? ` (approved request #${a.pendingId})` : ""}`, tone: "good" };
    case "WithdrawalHeld":
      return { text: `Held request #${a.pendingId}: ${bnb(a.amount)} — ${a.reason}`, tone: "warn" };
    case "WithdrawalBlocked":
      return { text: `BLOCKED ${bnb(a.amount)} to ${short(a.to)} — ${a.reason}`, tone: "bad" };
    case "WithdrawalRejected":
      return { text: `Request #${a.pendingId} rejected by the second device`, tone: "info" };
    case "LimitsChanged":
      return { text: `Limits changed: ${bnb(a.perTxLimit)} per payment, ${bnb(a.dailyLimit)} per day`, tone: "info" };
    default:
      return { text: event, tone: "info" };
  }
}
