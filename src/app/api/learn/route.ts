// The learning loop: review → candidate rule → owner-signed approval → durable allow rule.
// Making Sentry STRICTER (reject, revoke, "suspicious") needs no signature.
// Making it LOOSER (approve) needs the owner's signature from the second device.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { recoverMessageAddress, type Hex } from "viem";
import { loadDeployment } from "@/lib/chain/config";
import { approvalMessage, candidateFor } from "@/lib/sentry/learning";
import type { Finding } from "@/lib/sentry/rules";
import { readStore, writeStore } from "@/lib/server/learning";
import { loadServerEnv, stateDir } from "@/lib/server/status";

function findFinding(id: string): Finding | null {
  const file = path.join(stateDir(), "state.json");
  if (!existsSync(file)) return null;
  const state = JSON.parse(readFileSync(file, "utf8")) as { findings: Finding[] };
  return state.findings.find((f) => f.id === id) ?? null;
}

export async function POST(req: Request) {
  if (process.env.PUBLIC_DEMO === "1") return NextResponse.json({ error: "Laptop features run on the signer's own machine, not in the public demo." }, { status: 403 });
  loadServerEnv();
  const body = (await req.json().catch(() => null)) as { action?: string; findingId?: string; ruleId?: string; signature?: string } | null;
  const store = readStore();
  const now = new Date().toISOString();

  switch (body?.action) {
    case "teach": {
      const f = body.findingId ? findFinding(body.findingId) : null;
      if (!f) return NextResponse.json({ error: "Alert not found" }, { status: 404 });
      const c = candidateFor(f);
      if (!c) return NextResponse.json({ error: "This kind of alert can never be allowed." }, { status: 400 });
      const existing = store.rules.find((r) => r.rule === c.rule && r.value === c.value && r.status !== "rejected");
      if (existing) return NextResponse.json({ ok: true, rule: existing });
      const rule = { id: `rule-${Date.now().toString(36)}`, ...c, status: "candidate" as const, fromFinding: f.id, createdAt: now };
      store.rules.unshift(rule);
      writeStore(store);
      return NextResponse.json({ ok: true, rule });
    }
    case "suspicious": {
      if (!body.findingId) return NextResponse.json({ error: "No alert" }, { status: 400 });
      if (!store.confirmedSuspicious.includes(body.findingId)) store.confirmedSuspicious.unshift(body.findingId);
      writeStore(store);
      return NextResponse.json({ ok: true });
    }
    case "approve": {
      const deployment = loadDeployment();
      const rule = store.rules.find((r) => r.id === body.ruleId);
      if (!deployment || !rule || rule.status !== "candidate") return NextResponse.json({ error: "Rule not found or already decided" }, { status: 404 });
      const signer = await recoverMessageAddress({ message: approvalMessage(rule, deployment.guard), signature: (body.signature ?? "0x") as Hex }).catch(() => null);
      if (!signer || signer.toLowerCase() !== deployment.owner.toLowerCase())
        return NextResponse.json({ error: "That signature is not from the guard's owner wallet." }, { status: 403 });
      rule.status = "approved";
      rule.signature = body.signature;
      rule.decidedAt = now;
      writeStore(store);
      return NextResponse.json({ ok: true, rule });
    }
    case "reject":
    case "revoke": {
      const rule = store.rules.find((r) => r.id === body.ruleId);
      if (!rule) return NextResponse.json({ error: "Rule not found" }, { status: 404 });
      rule.status = "rejected";
      rule.decidedAt = now;
      writeStore(store);
      return NextResponse.json({ ok: true, rule });
    }
    default:
      return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  }
}
