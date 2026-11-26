// Multisig demo API. Three throwaway testnet signer keys stand in for three team members'
// laptops; Sentry (the agent process) is the fourth participant whose approval the guard needs.
import { NextResponse } from "next/server";
import { createWalletClient, formatEther, http, recoverMessageAddress, type Address, type Hex } from "viem";
import { chain, chainName, explorerAddress, explorerTx, loadDeployment, publicClient, rpcUrl } from "@/lib/chain/config";
import { EXAMPLE_NEW_HACK, INCIDENTS, SCENARIOS, benignCorpus } from "@/lib/multisig/incidents";
import { approvable, draftPattern, patternApprovalMessage, testPattern, type LearnedIncident } from "@/lib/multisig/learnedPatterns";
import { fromJson, safeTxHash, simpleTx, toJson } from "@/lib/multisig/safe";
import {
  activePatterns,
  executeSafeTx,
  loadMultisig,
  ownerAccounts,
  readExecutions,
  readIncidents,
  readProposals,
  readVerdicts,
  SAFE_ABI,
  SAFE_GUARD_ABI,
  signSafeTx,
  writeExecutions,
  writeIncidents,
  writeProposals,
  type Proposal,
} from "@/lib/multisig/server";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Finding } from "@/lib/sentry/rules";
import { loadServerEnv, stateDir } from "@/lib/server/status";
import { isPublicDemo, publicStatus } from "@/lib/multisig/publicDemo";
import { feedSummary, getFeed, similarHacks } from "@/lib/hacks/feed";
import { checkCustom } from "@/lib/multisig/customCheck";

/** Health of the signer laptop(s), from the Sentry agent running on them. */
function signerDevices() {
  const file = path.join(stateDir(), "state.json");
  if (!existsSync(file)) return { online: false, healthy: null as boolean | null, hostname: null as string | null, openAlerts: 0, phone: false };
  try {
    const st = JSON.parse(readFileSync(file, "utf8")) as { agent: { lastTick: string; hostname: string }; healthy: boolean; findings: Finding[]; phone?: { enabled: boolean } };
    return {
      online: Date.now() - new Date(st.agent.lastTick).getTime() < 15_000,
      healthy: st.healthy,
      hostname: st.agent.hostname,
      openAlerts: st.findings.filter((f) => !f.resolved && f.severity !== "medium").length,
      phone: !!st.phone?.enabled,
    };
  } catch {
    return { online: false, healthy: null, hostname: null, openAlerts: 0, phone: false };
  }
}

export const dynamic = "force-dynamic";

export async function GET() {
  if (isPublicDemo()) return NextResponse.json(await publicStatus(), { headers: { "Cache-Control": "no-store" } });
  loadServerEnv();
  const ms = loadMultisig();
  const treasury = loadDeployment();
  if (!ms || !treasury) return NextResponse.json({ ready: false });
  const pub = publicClient();
  const dir = stateDir();
  const read = (fn: string, args: unknown[] = []) => pub.readContract({ address: ms.safe, abi: SAFE_ABI, functionName: fn, args } as never) as Promise<unknown>;
  const [nonce, owners, threshold, balance] = await Promise.all([read("nonce"), read("getOwners"), read("getThreshold"), pub.getBalance({ address: ms.safe })]);
  const verdicts = readVerdicts(dir);
  const executions = readExecutions(dir);
  const proposals = readProposals(dir).slice(0, 12);
  const overrides = await Promise.all(
    proposals.map((p) => pub.readContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "overrideRequestedAt", args: [ms.safe, p.safeTxHash] } as never) as Promise<bigint>),
  );
  const block = await pub.getBlock();
  const feed = await getFeed();
  const { incidents: learned } = await activePatterns(dir, ms.guard, treasury.owner);

  return NextResponse.json(
    {
      ready: true,
      chain: chainName(),
      safe: { address: ms.safe, explorer: explorerAddress(ms.safe), owners, threshold: Number(threshold), nonce: Number(nonce), balance: formatEther(balance) },
      guard: { address: ms.guard, explorer: explorerAddress(ms.guard), sentinel: ms.sentinel, overrideDelay: ms.overrideDelay },
      treasuryOwner: treasury.owner,
      devices: signerDevices(),
      contacts: ms.contacts,
      perTxLimit: formatEther(BigInt(ms.perTxLimit)),
      scenarios: SCENARIOS.map((s) => ({ id: s.id, title: s.title, shown: s.shown, incident: s.incident })),
      incidents: INCIDENTS,
      exampleHack: EXAMPLE_NEW_HACK,
      feed: feedSummary(feed),
      learned,
      chainNow: Number(block.timestamp),
      proposals: proposals.map((p, i) => ({
        ...p,
        verdict: verdicts[p.id] ?? null,
        similar: verdicts[p.id] ? similarHacks(feed.hacks, verdicts[p.id].findings.map((f) => f.rule), { chain: "BSC" }) : [],
        execution: executions[p.id] ?? null,
        stale: !executions[p.id]?.ok && BigInt(p.tx.nonce) < (nonce as bigint),
        overrideAt: overrides[i] > 0n ? Number(overrides[i]) + ms.overrideDelay : null,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  if (isPublicDemo()) return NextResponse.json({ error: "Use /api/public in the public demo" }, { status: 403 });
  loadServerEnv();
  const ms = loadMultisig();
  const treasury = loadDeployment();
  if (!ms || !treasury) return NextResponse.json({ error: "Multisig not deployed. Run npm run deploy:multisig." }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as Record<string, string>;
  const dir = stateDir();
  const owners = ownerAccounts();
  const pub = publicClient();
  const chainId = chain().id;

  try {
    switch (body.action) {
      case "check-custom": {
        // Check-only: nothing is proposed, signed or sent.
        const { patterns } = await activePatterns(dir, ms.guard, treasury.owner);
        const devices = signerDevices();
        const result = await checkCustom(ms, body, { deviceHealthy: devices.healthy !== false, patterns });
        return NextResponse.json({ ok: true, result });
      }
      case "propose": {
        const s = SCENARIOS.find((x) => x.id === body.scenario);
        if (!s) return NextResponse.json({ error: "Unknown scenario" }, { status: 400 });
        const nonce = (await pub.readContract({ address: ms.safe, abi: SAFE_ABI, functionName: "nonce" } as never)) as bigint;
        const built = s.build({ safe: ms.safe, nonce, contacts: ms.contacts });
        // Two of the three signers approve what their (possibly compromised) screens show them.
        const signers = owners.slice(0, 2);
        const p: Proposal = {
          id: `p-${Date.now().toString(36)}`,
          scenario: s.id,
          title: s.title,
          shown: s.shown,
          incident: s.incident,
          tx: toJson(built.tx),
          safeTxHash: safeTxHash(chainId, ms.safe, built.tx),
          shownHash: built.shownTx ? safeTxHash(chainId, ms.safe, built.shownTx) : undefined,
          deviceHealthy: built.deviceHealthy ?? true,
          signers: signers.map((o) => o.address),
          signatures: await signSafeTx(signers, chainId, ms.safe, built.tx),
          createdAt: new Date().toISOString(),
        };
        writeProposals(dir, [p, ...readProposals(dir)].slice(0, 30));
        return NextResponse.json({ ok: true, proposal: p });
      }
      case "execute": {
        const p = readProposals(dir).find((x) => x.id === body.id);
        if (!p) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });
        const r = await executeSafeTx(owners[0], ms.safe, fromJson(p.tx), p.signatures as Hex);
        const executions = readExecutions(dir);
        executions[p.id] = { proposalId: p.id, at: new Date().toISOString(), ok: r.ok, txHash: r.txHash, explorer: r.txHash ? explorerTx(r.txHash) : null, reason: r.reason };
        writeExecutions(dir, executions);
        return NextResponse.json({ ok: true, execution: executions[p.id] });
      }
      case "override": {
        const p = readProposals(dir).find((x) => x.id === body.id);
        if (!p) return NextResponse.json({ error: "Proposal not found" }, { status: 404 });
        const wallet = createWalletClient({ account: owners[0], chain: chain(), transport: http(rpcUrl()) });
        const hash = await wallet.writeContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "requestOverride", args: [ms.safe, p.safeTxHash] } as never);
        await pub.waitForTransactionReceipt({ hash });
        return NextResponse.json({ ok: true, txHash: hash, explorer: explorerTx(hash) });
      }
      case "report-hack": {
        // A newly reported hack: the transaction that did it, in Safe form.
        const to = (body.to || "").trim() as Address;
        const data = ((body.data || "0x").trim() || "0x") as Hex;
        if (!/^0x[0-9a-fA-F]{40}$/.test(to) || !/^0x([0-9a-fA-F]{2})*$/.test(data)) return NextResponse.json({ error: "Give a valid target address and hex data." }, { status: 400 });
        const tx = simpleTx(to.toLowerCase() as Address, 0n, data, 0n, body.operation === "1" ? 1 : 0);
        const pattern = draftPattern(tx);
        const test = testPattern(pattern, tx, benignCorpus({ safe: ms.safe, contacts: ms.contacts }));
        const incident: LearnedIncident = {
          id: `hack-${Date.now().toString(36)}`,
          name: (body.name || "Reported hack").slice(0, 80),
          date: (body.date || new Date().toISOString().slice(0, 10)).slice(0, 20),
          summary: (body.summary || "").slice(0, 400),
          tx: toJson(tx),
          pattern,
          test,
          status: "candidate",
          createdAt: new Date().toISOString(),
        };
        writeIncidents(dir, [incident, ...readIncidents(dir)]);
        return NextResponse.json({ ok: true, incident, approvable: approvable(incident) });
      }
      case "approve-hack": {
        const incidents = readIncidents(dir);
        const i = incidents.find((x) => x.id === body.id && x.status === "candidate");
        if (!i) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
        if (!approvable(i)) return NextResponse.json({ error: "This pattern failed its automatic test, so it can't be approved." }, { status: 400 });
        const signer = await recoverMessageAddress({ message: patternApprovalMessage(i, ms.guard), signature: (body.signature || "0x") as Hex }).catch(() => null);
        if (!signer || signer.toLowerCase() !== treasury.owner.toLowerCase()) return NextResponse.json({ error: "That signature is not from the owner wallet." }, { status: 403 });
        i.status = "approved";
        i.signature = body.signature as Hex;
        i.decidedAt = new Date().toISOString();
        writeIncidents(dir, incidents);
        return NextResponse.json({ ok: true });
      }
      case "reject-hack": {
        const incidents = readIncidents(dir);
        const i = incidents.find((x) => x.id === body.id);
        if (i) {
          i.status = "rejected";
          i.decidedAt = new Date().toISOString();
          writeIncidents(dir, incidents);
        }
        return NextResponse.json({ ok: true });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message.split("\n")[0] : String(e) }, { status: 500 });
  }
}
