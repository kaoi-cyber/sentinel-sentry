// Generate → Verify → Learn. A person's review of an alert turns into a CANDIDATE allow rule;
// it only takes effect after the OWNER signs it from the second device. Approved rules make
// Sentry quieter for the team without making it softer on attackers:
// the tripwire and clipboard-swap checks can never be allowed.
// Pure functions only (no Node imports), so the browser can use them too.
import type { Finding, RuleId } from "./rules";

export type LearnedRule = {
  id: string;
  rule: RuleId;
  /** Evidence field the rule matches on, e.g. "path". */
  key: string;
  /** Exact value it allows, e.g. "/Users/me/Library/LaunchAgents/com.docker.helper.plist". */
  value: string;
  status: "candidate" | "approved" | "rejected";
  fromFinding: string;
  createdAt: string;
  decidedAt?: string;
  /** The owner's signature over approvalMessage() — proof the second device approved it. */
  signature?: string;
  /** Filled in by the server when it shows the rule: does the signature really come from the owner? */
  verified?: boolean;
};

export type LearningStore = {
  schema: "sentry-learning-1.0";
  rules: LearnedRule[];
  /** Findings a person confirmed as suspicious (kept for the record; nothing is allowed). */
  confirmedSuspicious: string[];
};

export const emptyStore = (): LearningStore => ({ schema: "sentry-learning-1.0", rules: [], confirmedSuspicious: [] });

/** Which evidence field a rule may be allowed on. Missing = can never be allowed. */
export const LEARNABLE: Partial<Record<RuleId, { key: string; label: string }>> = {
  NEW_STARTUP_ITEM: { key: "path", label: "startup item" },
  UNSIGNED_NETWORK: { key: "program", label: "program" },
  NEW_BROWSER_EXTENSION: { key: "id", label: "browser extension" },
};

export const NEVER_LEARNABLE_REASON: Partial<Record<RuleId, string>> = {
  TRIPWIRE_USED: "The tripwire is never touched by anything honest, so it can't be allowed.",
  CLIPBOARD_SWAP: "Address swaps are never legitimate, so they can't be allowed.",
  CLIPBOARD_FAST_REPLACE: "Clipboard address checks can't be allowed: one wrong exception could redirect a payment.",
};

/** The candidate rule a "That was me" review would create, or null if this kind of finding can't be learned. */
export function candidateFor(f: Finding): { rule: RuleId; key: string; value: string } | null {
  const spec = LEARNABLE[f.rule];
  if (!spec) return null;
  const value = f.evidence[spec.key];
  if (!value) return null;
  return { rule: f.rule, key: spec.key, value };
}

/** True if an APPROVED rule covers this finding. Candidates and rejected rules allow nothing. */
export function allowedBy(rules: LearnedRule[], rule: RuleId, evidence: Record<string, string>): LearnedRule | null {
  if (!LEARNABLE[rule]) return null;
  return rules.find((r) => r.status === "approved" && r.rule === rule && evidence[r.key] === r.value) ?? null;
}

export function describeRule(r: Pick<LearnedRule, "rule" | "value">): string {
  const label = LEARNABLE[r.rule]?.label ?? "item";
  return `Allow ${label} ${r.value}`;
}

/** The exact text the owner signs in their wallet. Binds the rule to this guard. */
export function approvalMessage(r: Pick<LearnedRule, "id" | "rule" | "key" | "value">, guard: string): string {
  return [
    "Sentinel Sentry: approve allow rule",
    `Rule id: ${r.id}`,
    `Check: ${r.rule}`,
    `Allow when ${r.key} = ${r.value}`,
    `Guard: ${guard.toLowerCase()}`,
  ].join("\n");
}
