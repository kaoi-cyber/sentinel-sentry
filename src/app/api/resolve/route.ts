// "Mark reviewed": tells the agent a person has checked the alerts. The agent then takes a
// fresh baseline and sends a healthy report. It does NOT unfreeze the guard — only the
// owner's second device can do that, on-chain.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { loadServerEnv, stateDir } from "@/lib/server/status";

export async function POST() {
  if (process.env.PUBLIC_DEMO === "1") return NextResponse.json({ error: "Laptop features run on the signer's own machine, not in the public demo." }, { status: 403 });
  loadServerEnv();
  mkdirSync(stateDir(), { recursive: true });
  writeFileSync(path.join(stateDir(), "resolve.json"), JSON.stringify({ at: new Date().toISOString() }));
  return NextResponse.json({ ok: true });
}
