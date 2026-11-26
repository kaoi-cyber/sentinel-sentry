// Deterministic detection rules. The agent collects facts from the laptop; these pure
// functions decide what counts as a finding. No AI decides anything here: the wording
// below only EXPLAINS a finding that a rule produced.
import { createHash } from "node:crypto";

export type Severity = "critical" | "high" | "medium";

export type RuleId = "TRIPWIRE_USED" | "NEW_STARTUP_ITEM" | "CLIPBOARD_SWAP" | "CLIPBOARD_FAST_REPLACE" | "UNSIGNED_NETWORK" | "NEW_BROWSER_EXTENSION";

export type CheckId = "tripwire" | "persistence" | "clipboard" | "network" | "extensions";

export type Finding = {
  id: string;
  rule: RuleId;
  check: CheckId;
  severity: Severity;
  title: string;
  explanation: string;
  spoken: string;
  evidence: Record<string, string>;
  at: string;
  resolved?: boolean;
  /** Set when an owner-approved allow rule cleared this finding. */
  allowedBy?: string;
  /** When the suspicious change itself happened, if the laptop records it (e.g. file creation time). */
  occurredAt?: string;
  /** When the freeze transaction was confirmed on-chain because of this finding. */
  frozenAt?: string;
  freezeTx?: string;
  freezeExplorer?: string | null;
  /** True when the guard was already frozen by an earlier finding. */
  alreadyFrozen?: boolean;
  /** Whether the phone alert went out. */
  phone?: "sent" | "failed" | "off";
};

/** high and critical findings make the device unhealthy and freeze the guard; medium only warns. */
export const FREEZES: Record<Severity, boolean> = { critical: true, high: true, medium: false };

export const RULES: Record<RuleId, { check: CheckId; severity: Severity; title: string; explanation: string; spoken: string }> = {
  TRIPWIRE_USED: {
    check: "tripwire",
    severity: "critical",
    title: "Tripwire wallet was used: secrets on this laptop are stolen",
    explanation:
      "The bait wallet key planted on this laptop was used on-chain. No honest person or program ever touches it, so someone has read files on this laptop and is using what they found. Sentry froze the treasury guard.",
    spoken: "Critical alert. The tripwire wallet on this laptop was just used on chain. Secrets on this laptop have been stolen. The treasury guard is now frozen.",
  },
  NEW_STARTUP_ITEM: {
    check: "persistence",
    severity: "high",
    title: "New program set to start automatically",
    explanation:
      "A new startup item appeared. Malware adds itself here so it survives a restart, which is how long-running attacks stay hidden for months. Until someone checks it, this laptop is treated as unsafe for money movements.",
    spoken: "Warning. A new program was set to start automatically on this laptop. Withdrawals are frozen until it is checked.",
  },
  CLIPBOARD_SWAP: {
    check: "clipboard",
    severity: "critical",
    title: "Copied wallet address was swapped for a look-alike",
    explanation:
      "You copied one wallet address and, seconds later, the clipboard held a different address that starts and ends the same way. This is how clipboard-stealing malware redirects payments: the swap is designed to pass a quick glance.",
    spoken: "Critical alert. The wallet address you copied was swapped for a look-alike address. Do not paste it. Withdrawals are frozen.",
  },
  CLIPBOARD_FAST_REPLACE: {
    check: "clipboard",
    severity: "high",
    title: "Copied wallet address was replaced within seconds",
    explanation:
      "A wallet address in the clipboard was replaced by a different address almost immediately. People rarely copy two addresses that fast; clipboard malware does it automatically.",
    spoken: "Warning. A copied wallet address was replaced within seconds. Check the address before sending anything.",
  },
  UNSIGNED_NETWORK: {
    check: "network",
    severity: "high",
    title: "Unsigned program connected to the internet",
    explanation:
      "A program with no developer signature started talking to the internet after Sentry began watching. Legitimate apps are almost always signed; unsigned programs that call out are a common sign of a backdoor.",
    spoken: "Warning. An unsigned program on this laptop started connecting to the internet. Withdrawals are frozen until it is checked.",
  },
  NEW_BROWSER_EXTENSION: {
    check: "extensions",
    severity: "medium",
    title: "New browser extension installed",
    explanation:
      "A browser extension was added. Fake wallet extensions are a common way to steal keys. This is a warning only: confirm you installed it on purpose.",
    spoken: "Heads up. A new browser extension was installed. Make sure you added it on purpose.",
  },
};

export function makeFinding(rule: RuleId, evidence: Record<string, string>, now = new Date()): Finding {
  const r = RULES[rule];
  return {
    id: `${rule}-${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    rule,
    check: r.check,
    severity: r.severity,
    title: r.title,
    explanation: r.explanation,
    spoken: r.spoken,
    evidence,
    at: now.toISOString(),
  };
}

// ---------------------------------------------------------------- clipboard

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function isAddress(text: string): boolean {
  return ADDRESS.test(text.trim());
}

/** Same first 4 and last 4 hex characters after 0x — what people actually glance at. */
export function looksAlike(a: string, b: string): boolean {
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  return x !== y && x.slice(2, 6) === y.slice(2, 6) && x.slice(-4) === y.slice(-4);
}

export const FAST_REPLACE_MS = 3_000;

export type ClipboardMemory = { address: string; at: number } | null;

/**
 * Looks at a clipboard change. Only wallet addresses are ever examined or remembered —
 * any other clipboard content is ignored and never stored.
 */
export function checkClipboard(prev: ClipboardMemory, text: string, now: number): { memory: ClipboardMemory; finding: RuleId | null } {
  const t = text.trim();
  if (!isAddress(t)) return { memory: prev, finding: null };
  if (prev && prev.address.toLowerCase() !== t.toLowerCase()) {
    const quick = now - prev.at <= FAST_REPLACE_MS;
    if (looksAlike(prev.address, t)) return { memory: { address: t, at: now }, finding: "CLIPBOARD_SWAP" };
    if (quick) return { memory: { address: t, at: now }, finding: "CLIPBOARD_FAST_REPLACE" };
  }
  if (prev && prev.address.toLowerCase() === t.toLowerCase()) return { memory: prev, finding: null };
  return { memory: { address: t, at: now }, finding: null };
}

// ---------------------------------------------------------------- unsigned programs

/** macOS's sealed system volume is read-only and Apple-signed, so programs there are trusted. */
export function isSealedSystemPath(p: string): boolean {
  return p.startsWith("/System/") || p.startsWith("/usr/") || p.startsWith("/bin/") || p.startsWith("/sbin/");
}

/** macOS signs bundles, not the program inside: check `X.app` / `X.xpc` instead of `X.app/Contents/MacOS/X`. */
export function signatureTarget(p: string): string {
  const m = p.match(/^(.*?\.(?:app|xpc|appex|framework|bundle))\/Contents\/MacOS\//);
  return m ? m[1] : p;
}

// ---------------------------------------------------------------- baselines

/** Items present now that were not in the baseline. */
export function newItems(baseline: Set<string>, current: Iterable<string>): string[] {
  const out: string[] = [];
  for (const c of current) if (!baseline.has(c)) out.push(c);
  return out;
}

// ---------------------------------------------------------------- tripwire

export type TripwireState = { nonce: number; balance: bigint };

/** Any outgoing transaction (nonce went up) or any drop in balance means the bait key was used. */
export function tripwireFired(baseline: TripwireState, now: TripwireState): boolean {
  return now.nonce > baseline.nonce || now.balance < baseline.balance;
}

// ---------------------------------------------------------------- health report

export function isHealthy(findings: Finding[]): boolean {
  return !findings.some((f) => !f.resolved && FREEZES[f.severity]);
}

export type HealthReport = {
  schema: "sentry-health-1.1";
  generated_at: string;
  device: { hostname: string; platform: string };
  healthy: boolean;
  checks: Record<CheckId, "ok" | "alert" | "off">;
  open_findings: { rule: RuleId; severity: Severity; at: string; evidence: Record<string, string> }[];
  /** SHA-256 of the owner-approved allow rules in force when this report was made. */
  learned_rules_hash: string;
  learned_rules_count: number;
};

export function buildReport(args: {
  hostname: string;
  platform: string;
  checks: Record<CheckId, "ok" | "alert" | "off">;
  findings: Finding[];
  learnedRulesHash?: string;
  learnedRulesCount?: number;
  now?: Date;
}): HealthReport {
  const open = args.findings.filter((f) => !f.resolved);
  return {
    schema: "sentry-health-1.1",
    generated_at: (args.now ?? new Date()).toISOString(),
    device: { hostname: args.hostname, platform: args.platform },
    healthy: isHealthy(open),
    checks: args.checks,
    open_findings: open.map((f) => ({ rule: f.rule, severity: f.severity, at: f.at, evidence: f.evidence })),
    learned_rules_hash: args.learnedRulesHash ?? "none",
    learned_rules_count: args.learnedRulesCount ?? 0,
  };
}

/** SHA-256 of the report JSON → bytes32 recorded on-chain. */
export function reportHash(report: HealthReport): `0x${string}` {
  return `0x${createHash("sha256").update(JSON.stringify(report)).digest("hex")}`;
}

/** SHA-256 over the approved rules (sorted, only the fields that change behaviour). */
export function learnedRulesHash(rules: { id: string; rule: string; key: string; value: string; status: string }[]): string {
  const approved = rules
    .filter((r) => r.status === "approved")
    .map((r) => ({ id: r.id, rule: r.rule, key: r.key, value: r.value }))
    .sort((a, b) => a.id.localeCompare(b.id));
  return createHash("sha256").update(JSON.stringify(approved)).digest("hex");
}
