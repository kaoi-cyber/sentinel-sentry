// Self-improving with a human gate: a newly reported hack becomes a DRAFT pattern, which is
// tested automatically (it must catch the hack and must not flag normal transactions), and only
// then can the owner approve it with a signature. Sentry never changes its own rules alone —
// an attacker who could feed it fake "hack reports" must not be able to switch rules off.
import type { Address, Hex } from "viem";
import type { HackPattern } from "./check";
import type { SafeTx, SafeTxJson } from "./safe";

export type LearnedIncident = {
  id: string;
  name: string;
  date: string;
  summary: string;
  tx: SafeTxJson;
  pattern: Omit<HackPattern, "id" | "incidentName">;
  test: { caughtIncident: boolean; falseAlarms: number; benignTested: number };
  status: "candidate" | "approved" | "rejected";
  createdAt: string;
  decidedAt?: string;
  signature?: Hex;
  verified?: boolean;
};

// Selectors used by everyday transactions — a pattern on these alone would flag normal payments.
const COMMON = new Set(["0xa9059cbb" /* transfer */, "0x095ea7b3" /* approve */, "0x23b872dd" /* transferFrom */]);

/** Pick the narrowest thing that identifies this attack: its function selector, or its target. */
export function draftPattern(tx: SafeTx): Omit<HackPattern, "id" | "incidentName"> {
  const selector = tx.data && tx.data.length >= 10 ? tx.data.slice(0, 10).toLowerCase() : null;
  if (tx.operation === 0 && selector && !COMMON.has(selector)) return { kind: "selector", value: selector };
  return { kind: "target", value: tx.to.toLowerCase() };
}

export function patternMatches(p: Omit<HackPattern, "id" | "incidentName">, tx: SafeTx): boolean {
  if (p.kind === "selector") return !!tx.data && tx.data.slice(0, 10).toLowerCase() === p.value.toLowerCase();
  return tx.to.toLowerCase() === p.value.toLowerCase();
}

export function testPattern(p: Omit<HackPattern, "id" | "incidentName">, incidentTx: SafeTx, benign: SafeTx[]) {
  return {
    caughtIncident: patternMatches(p, incidentTx),
    falseAlarms: benign.filter((b) => patternMatches(p, b)).length,
    benignTested: benign.length,
  };
}

export const approvable = (i: Pick<LearnedIncident, "test">) => i.test.caughtIncident && i.test.falseAlarms === 0;

/** Exactly what the owner signs to activate a learned pattern. */
export function patternApprovalMessage(i: Pick<LearnedIncident, "id" | "name" | "pattern">, guard: Address | string): string {
  return ["Sentinel Sentry: approve hack pattern", `Incident: ${i.id} (${i.name})`, `Pattern: ${i.pattern.kind} ${i.pattern.value}`, `Guard: ${guard.toLowerCase()}`].join("\n");
}
