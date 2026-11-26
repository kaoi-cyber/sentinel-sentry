// The LAPTOP asks the guard for a withdrawal, using its operator wallet (a testnet key in
// .env.local). Whether the money moves is decided by the contract, not by this server.
import { NextResponse } from "next/server";
import { parseEther, parseEventLogs, type Address } from "viem";
import { explorerTx, GUARD_ABI, loadDeployment, publicClient, walletFor } from "@/lib/chain/config";
import { loadServerEnv } from "@/lib/server/status";

const ALLOWED = new Set(["0.001", "0.005", "0.02"]);

export async function POST(req: Request) {
  if (process.env.PUBLIC_DEMO === "1") return NextResponse.json({ error: "Laptop features run on the signer's own machine, not in the public demo." }, { status: 403 });
  loadServerEnv();
  const deployment = loadDeployment();
  if (!deployment) return NextResponse.json({ error: "Guard not deployed yet" }, { status: 503 });
  const body = await req.json().catch(() => null);
  const amount = String(body?.amount ?? "");
  if (!ALLOWED.has(amount)) return NextResponse.json({ error: "Unknown amount" }, { status: 400 });

  // Demo recipient: the owner's own wallet, so no test BNB is lost.
  const to = deployment.owner as Address;
  try {
    const wallet = walletFor("OPERATOR_KEY");
    const pub = publicClient();
    const hash = await wallet.writeContract({ address: deployment.guard, abi: GUARD_ABI, functionName: "withdraw", args: [to, parseEther(amount)], gas: 300_000n });
    const receipt = await pub.waitForTransactionReceipt({ hash });
    const events = parseEventLogs({ abi: GUARD_ABI, logs: receipt.logs }) as unknown as { eventName: string; args: Record<string, unknown> }[];
    const e = events.find((x) => x.eventName.startsWith("Withdrawal"));
    const outcome = e?.eventName === "WithdrawalSent" ? "sent" : e?.eventName === "WithdrawalHeld" ? "held" : "blocked";
    return NextResponse.json({ outcome, reason: (e?.args.reason as string) ?? null, amount, to, txHash: hash, explorer: explorerTx(hash) });
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return NextResponse.json({ error: /insufficient funds/i.test(msg) ? "The laptop wallet has no test BNB for gas." : msg }, { status: 500 });
  }
}
