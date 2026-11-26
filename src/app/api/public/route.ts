// Stateless co-signer for the public demo (PUBLIC_DEMO=1). Same rules (checkSafeTx), same Safe,
// same SentrySafeGuard on BNB testnet; the decision is recorded on-chain inside the request.
// The browser keeps its own list of decisions and sends back what it needs.
import { NextResponse } from "next/server";
import { createWalletClient, http, recoverMessageAddress, type Address, type Hex } from "viem";
import { chain, explorerTx, loadDeployment, publicClient, rpcUrl } from "@/lib/chain/config";
import { checkSafeTx } from "@/lib/multisig/check";
import { benignCorpus, SCENARIOS } from "@/lib/multisig/incidents";
import { approvable, draftPattern, patternApprovalMessage, testPattern, type LearnedIncident } from "@/lib/multisig/learnedPatterns";
import { isPublicDemo, publicStatus, rateLimited, verifiedPatterns } from "@/lib/multisig/publicDemo";
import { fromJson, safeTxHash, simpleTx, toJson, type SafeTxJson } from "@/lib/multisig/safe";
import { configCheck, executeSafeTx, loadMultisig, ownerAccounts, SAFE_ABI, SAFE_GUARD_ABI, signSafeTx } from "@/lib/multisig/server";
import { walletFor } from "@/lib/chain/config";
import { getFeed, similarHacks } from "@/lib/hacks/feed";
import { checkCustom } from "@/lib/multisig/customCheck";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET() {
  // Includes a configuration check (ok / missing / invalid — never the key values).
  return NextResponse.json({ ...(await publicStatus()), config: configCheck() }, { headers: { "Cache-Control": "no-store" } });
}

type ClientProposal = { id: string; tx: SafeTxJson; signatures: Hex; safeTxHash: Hex };

export async function POST(req: Request) {
  if (!isPublicDemo()) return NextResponse.json({ error: "Public demo mode is off" }, { status: 404 });
  const ms = loadMultisig();
  const treasury = loadDeployment();
  if (!ms || !treasury) return NextResponse.json({ error: "Not deployed" }, { status: 503 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action ?? "");
  const pub = publicClient();
  const chainId = chain().id;
  let ownersCache: ReturnType<typeof ownerAccounts> | null = null;
  const owners = () => (ownersCache ??= ownerAccounts());

  // Actions that spend test BNB are rate-limited per visitor.
  if (["propose", "execute", "override"].includes(action) && rateLimited(req)) {
    return NextResponse.json({ error: "Demo limit reached for now. Try again in a few minutes." }, { status: 429 });
  }

  if (action === "check-custom" && rateLimited(req, 60, 10 * 60_000, "check")) {
    return NextResponse.json({ error: "Too many checks for now. Try again in a few minutes." }, { status: 429 });
  }

  try {
    switch (action) {
      case "check-custom": {
        // Check-only: nothing is proposed, signed or sent, so it costs no test BNB.
        const patterns = await verifiedPatterns(body.learned as LearnedIncident[] | undefined, ms.guard, treasury.owner);
        const result = await checkCustom(ms, body as Record<string, string>, { deviceHealthy: true, patterns });
        return NextResponse.json({ ok: true, result });
      }
      case "propose": {
        const s = SCENARIOS.find((x) => x.id === body.scenario);
        if (!s) return NextResponse.json({ error: "Unknown scenario" }, { status: 400 });
        const nonce = (await pub.readContract({ address: ms.safe, abi: SAFE_ABI, functionName: "nonce" } as never)) as bigint;
        const built = s.build({ safe: ms.safe, nonce, contacts: ms.contacts });
        const signers = owners().slice(0, 2);
        const patterns = await verifiedPatterns(body.learned as LearnedIncident[] | undefined, ms.guard, treasury.owner);
        const shownHash = built.shownTx ? safeTxHash(chainId, ms.safe, built.shownTx) : undefined;
        const result = checkSafeTx({
          chainId,
          safe: ms.safe,
          tx: built.tx,
          shownHash,
          contacts: ms.contacts,
          perTxLimit: BigInt(ms.perTxLimit),
          delegateAllowed: [ms.multiSend],
          deviceHealthy: built.deviceHealthy ?? true,
          patterns,
        });
        // Sentry records its decision on-chain, exactly like the laptop agent does.
        const sentry = walletFor("REPORTER_KEY");
        const approve = result.verdict === "approve";
        const reason = result.findings.map((f) => f.title).join("; ").slice(0, 180);
        const txHash = approve
          ? await sentry.writeContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "approveTx", args: [ms.safe, result.safeTxHash] } as never)
          : await sentry.writeContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "flagTx", args: [ms.safe, result.safeTxHash, reason] } as never);
        await pub.waitForTransactionReceipt({ hash: txHash });
        const proposal = {
          id: `p-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
          scenario: s.id,
          title: s.title,
          shown: s.shown,
          incident: s.incident,
          tx: toJson(built.tx),
          safeTxHash: result.safeTxHash,
          shownHash,
          signers: signers.map((o) => o.address),
          signatures: await signSafeTx(signers, chainId, ms.safe, built.tx),
          createdAt: new Date().toISOString(),
          verdict: { ...result, proposalId: "", decidedAt: new Date().toISOString(), onchain: { kind: approve ? "approveTx" : "flagTx", txHash, explorer: explorerTx(txHash) } },
          similar: similarHacks((await getFeed()).hacks, result.findings.map((f) => f.rule), { chain: "BSC" }),
          execution: null,
          stale: false,
          overrideAt: null,
        };
        return NextResponse.json({ ok: true, proposal });
      }
      case "execute": {
        const p = body.proposal as ClientProposal;
        if (!p?.tx || !p.signatures) return NextResponse.json({ error: "Missing proposal" }, { status: 400 });
        const r = await executeSafeTx(owners()[0], ms.safe, fromJson(p.tx), p.signatures);
        return NextResponse.json({ ok: true, execution: { ok: r.ok, txHash: r.txHash, explorer: r.txHash ? explorerTx(r.txHash) : null, reason: r.reason, at: new Date().toISOString() } });
      }
      case "override": {
        const p = body.proposal as ClientProposal;
        if (!p?.safeTxHash) return NextResponse.json({ error: "Missing proposal" }, { status: 400 });
        const wallet = createWalletClient({ account: owners()[0], chain: chain(), transport: http(rpcUrl()) });
        const hash = await wallet.writeContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "requestOverride", args: [ms.safe, p.safeTxHash] } as never);
        await pub.waitForTransactionReceipt({ hash });
        const at = (await pub.readContract({ address: ms.guard, abi: SAFE_GUARD_ABI, functionName: "overrideRequestedAt", args: [ms.safe, p.safeTxHash] } as never)) as bigint;
        return NextResponse.json({ ok: true, overrideAt: Number(at) + ms.overrideDelay, explorer: explorerTx(hash) });
      }
      case "report-hack": {
        const f = body as Record<string, string>;
        const to = (f.to || "").trim() as Address;
        const data = ((f.data || "0x").trim() || "0x") as Hex;
        if (!/^0x[0-9a-fA-F]{40}$/.test(to) || !/^0x([0-9a-fA-F]{2})*$/.test(data)) return NextResponse.json({ error: "Give a valid target address and hex data." }, { status: 400 });
        const tx = simpleTx(to.toLowerCase() as Address, 0n, data, 0n, f.operation === "1" ? 1 : 0);
        const pattern = draftPattern(tx);
        const test = testPattern(pattern, tx, benignCorpus({ safe: ms.safe, contacts: ms.contacts }));
        const incident: LearnedIncident = {
          id: `hack-${Date.now().toString(36)}`,
          name: (f.name || "Reported hack").slice(0, 80),
          date: (f.date || new Date().toISOString().slice(0, 10)).slice(0, 20),
          summary: (f.summary || "").slice(0, 400),
          tx: toJson(tx),
          pattern,
          test,
          status: "candidate",
          createdAt: new Date().toISOString(),
        };
        return NextResponse.json({ ok: true, incident, approvable: approvable(incident) });
      }
      case "approve-hack": {
        const i = body.incident as LearnedIncident;
        const signature = String(body.signature ?? "0x") as Hex;
        if (!i?.pattern || !approvable(i)) return NextResponse.json({ error: "This pattern failed its automatic test, so it can't be approved." }, { status: 400 });
        // Re-run the test on the server: the browser's copy is not trusted.
        const recheck = testPattern(i.pattern, fromJson(i.tx), benignCorpus({ safe: ms.safe, contacts: ms.contacts }));
        if (!approvable({ test: recheck })) return NextResponse.json({ error: "The pattern failed the server-side test." }, { status: 400 });
        const signer = await recoverMessageAddress({ message: patternApprovalMessage(i, ms.guard), signature }).catch(() => null);
        if (!signer || signer.toLowerCase() !== treasury.owner.toLowerCase()) return NextResponse.json({ error: "Only the treasury owner's wallet can approve new hack patterns." }, { status: 403 });
        return NextResponse.json({ ok: true, incident: { ...i, test: recheck, status: "approved", signature, verified: true, decidedAt: new Date().toISOString() } });
      }
      default:
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message.split("\n")[0] : String(e) }, { status: 500 });
  }
}
