// Public demo mode (PUBLIC_DEMO=1, e.g. on Vercel): there is no laptop agent and no shared
// disk, so the website itself plays the co-signer, using the SAME rules and the SAME guard
// contract on BNB testnet. Nothing is stored on the server: each visitor's decisions live in
// their own browser, and learned hack patterns only count with a valid owner signature.
import { formatEther, recoverMessageAddress, type Hex } from "viem";
import { chainName, explorerAddress, loadDeployment, publicClient } from "../chain/config";
import { EXAMPLE_NEW_HACK, INCIDENTS, SCENARIOS } from "./incidents";
import type { HackPattern } from "./check";
import { patternApprovalMessage, type LearnedIncident } from "./learnedPatterns";
import { loadMultisig, SAFE_ABI } from "./server";
import { feedSummary, getFeed } from "../hacks/feed";

export const isPublicDemo = () => process.env.PUBLIC_DEMO === "1";

/** Learned patterns sent by the browser: only those signed by the treasury owner are used. */
export async function verifiedPatterns(learned: LearnedIncident[] | undefined, guard: string, owner: string): Promise<HackPattern[]> {
  const out: HackPattern[] = [];
  for (const i of (learned ?? []).slice(0, 20)) {
    if (i?.status !== "approved" || !i.signature || !i.pattern) continue;
    const signer = await recoverMessageAddress({ message: patternApprovalMessage(i, guard), signature: i.signature as Hex }).catch(() => null);
    if (signer && signer.toLowerCase() === owner.toLowerCase()) out.push({ id: i.id, incidentName: i.name, kind: i.pattern.kind, value: i.pattern.value });
  }
  return out;
}

export async function publicStatus() {
  const ms = loadMultisig();
  const treasury = loadDeployment();
  if (!ms || !treasury) return { ready: false as const };
  const pub = publicClient();
  const read = (fn: string) => pub.readContract({ address: ms.safe, abi: SAFE_ABI, functionName: fn } as never) as Promise<unknown>;
  const [nonce, owners, threshold, balance, block] = await Promise.all([read("nonce"), read("getOwners"), read("getThreshold"), pub.getBalance({ address: ms.safe }), pub.getBlock()]);
  return {
    ready: true as const,
    mode: "public" as const,
    chain: chainName(),
    safe: { address: ms.safe, explorer: explorerAddress(ms.safe), owners, threshold: Number(threshold), nonce: Number(nonce), balance: formatEther(balance) },
    guard: { address: ms.guard, explorer: explorerAddress(ms.guard), sentinel: ms.sentinel, overrideDelay: ms.overrideDelay },
    treasuryOwner: treasury.owner,
    devices: { online: false, healthy: true, hostname: null, openAlerts: 0, phone: false, demo: true },
    scenarios: SCENARIOS.map((s) => ({ id: s.id, title: s.title, shown: s.shown, incident: s.incident })),
    incidents: INCIDENTS,
    exampleHack: EXAMPLE_NEW_HACK,
    contacts: ms.contacts,
    feed: feedSummary(await getFeed()),
    learned: [] as LearnedIncident[],
    chainNow: Number(block.timestamp),
    proposals: [],
  };
}

// Simple per-instance rate limit so the public link can't drain the demo's test BNB.
const hits = new Map<string, number[]>();
export function rateLimited(req: Request, max = 12, windowMs = 10 * 60_000, bucket = "spend"): boolean {
  const ip = `${bucket}:${req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local"}`;
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= max) return true;
  recent.push(now);
  hits.set(ip, recent);
  return false;
}
