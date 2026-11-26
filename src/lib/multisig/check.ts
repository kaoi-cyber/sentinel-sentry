// Sentry's co-signer check for a proposed Safe transaction. Fixed rules decide; every finding
// cites the real incident it comes from. Any critical/high finding → Sentry refuses to co-sign.
import { decodeFunctionData, toFunctionSelector, type Address, type Hex } from "viem";
import { ABI, INCIDENTS } from "./incidents";
import { safeTxHash, type SafeTx } from "./safe";

export type MsSeverity = "critical" | "high" | "medium";

export type MsFinding = { rule: string; severity: MsSeverity; title: string; explanation: string; incidents: string[] };

/** A hack pattern learned from a reported incident (see learnedPatterns.ts). */
export type HackPattern = { id: string; incidentName: string; kind: "selector" | "target"; value: string };

export type CheckInput = {
  chainId: number;
  safe: Address;
  tx: SafeTx;
  /** Hash of what the signers' screens showed, when known. */
  shownHash?: Hex;
  contacts: Address[];
  perTxLimit: bigint;
  delegateAllowed: Address[];
  deviceHealthy: boolean;
  /**
   * Strict treasury policy: payments only to known contacts and within the per-payment limit.
   * Off by default — Sentry checks whether a transaction is SAFE, not who you may pay, so these
   * two rules only warn. Teams can turn it on with SENTRY_STRICT_POLICY=1.
   */
  strictPolicy?: boolean;
  patterns: HackPattern[];
};

export type CheckResult = {
  verdict: "approve" | "block";
  safeTxHash: Hex;
  summary: string;
  findings: MsFinding[];
};

const SAFE_ADMIN = new Set(["addOwnerWithThreshold", "removeOwner", "swapOwner", "changeThreshold", "enableModule", "disableModule", "setGuard", "setFallbackHandler"]);
const lower = (a: string) => a.toLowerCase();

function looksAlike(a: string, b: string) {
  const x = lower(a);
  const y = lower(b);
  return x !== y && x.slice(2, 6) === y.slice(2, 6) && x.slice(-4) === y.slice(-4);
}

function decode(data: Hex): { name: string; args: readonly unknown[] } | null {
  if (!data || data === "0x" || data.length < 10) return null;
  try {
    const d = decodeFunctionData({ abi: ABI, data });
    return { name: d.functionName, args: d.args ?? [] };
  } catch {
    return null;
  }
}

export function describeTx(tx: SafeTx, safe: Address): string {
  const d = decode(tx.data);
  const op = tx.operation === 1 ? "DELEGATECALL" : "call";
  const value = tx.value > 0n ? `${Number(tx.value) / 1e18} tBNB ` : "";
  if (!d) return `${op} ${value}to ${tx.to}${tx.data !== "0x" ? ` with unknown data ${tx.data.slice(0, 10)}…` : ""}`;
  const where = lower(tx.to) === lower(safe) ? "the Safe itself" : tx.to;
  return `${op} ${d.name}(${d.args.map((a) => (typeof a === "bigint" ? (a > 10n ** 30n ? "UNLIMITED" : a.toString()) : String(a))).join(", ")}) on ${where}${value ? ` + ${value}` : ""}`;
}

export function checkSafeTx(input: CheckInput): CheckResult {
  const { tx, safe } = input;
  const hash = safeTxHash(input.chainId, safe, tx);
  const findings: MsFinding[] = [];
  const add = (rule: string, severity: MsSeverity, title: string, explanation: string) =>
    findings.push({ rule, severity, title, explanation, incidents: INCIDENTS.filter((i) => i.caughtBy.includes(rule)).map((i) => i.id) });
  const d = decode(tx.data);
  const contacts = input.contacts.map(lower);
  const strict = input.strictPolicy ?? process.env.SENTRY_STRICT_POLICY === "1";

  if (input.shownHash && lower(input.shownHash) !== lower(hash))
    add(
      "MS_HASH_MISMATCH",
      "critical",
      "What the signers saw is not what they are signing",
      "Sentry recomputed the Safe transaction hash from the raw data. It does not match the transaction the signers' screens showed, so a compromised device or interface changed it.",
    );

  if (tx.operation === 1 && !input.delegateAllowed.map(lower).includes(lower(tx.to)))
    add(
      "MS_DELEGATECALL",
      "critical",
      "Delegatecall to an unknown contract",
      "A delegatecall runs someone else's code with the Safe's own powers: it can rewrite the wallet and take it over. Only approved helper contracts may be delegatecalled.",
    );

  if (d && lower(tx.to) === lower(safe) && SAFE_ADMIN.has(d.name))
    add("MS_SAFE_ADMIN", "high", `Changes who controls the wallet (${d.name})`, "This transaction changes the Safe's owners, threshold, modules or guard. That needs a separate, deliberate review — never a routine signing round.");

  if (d && ["transferOwnership", "upgradeTo", "upgradeToAndCall"].includes(d.name))
    add("MS_OWNERSHIP_TRANSFER", "critical", `Hands over a contract (${d.name})`, "This gives control of a contract to a new owner or replaces its code. That is how protocol takeovers are finished.");

  if (d?.name === "approve" && (d.args[1] as bigint) >= 2n ** 128n)
    add("MS_UNLIMITED_APPROVAL", "high", "Unlimited token approval", "This lets the spender take ALL of this token from the Safe, now or any time later.");

  if (d?.name === "setApprovalForAll" && d.args[1] === true)
    add("MS_APPROVAL_FOR_ALL", "high", "Approval for all NFTs/tokens", "This lets the operator move every item of this collection out of the Safe.");

  // Who receives value?
  const recipient: string | null = tx.value > 0n ? tx.to : d?.name === "transfer" ? String(d.args[0]) : null;
  if (recipient) {
    const alike = input.contacts.find((c) => looksAlike(c, recipient));
    if (alike)
      add("MS_LOOKALIKE_RECIPIENT", "critical", "Recipient is a look-alike of a known contact", `The recipient starts and ends like your contact ${alike.slice(0, 6)}…${alike.slice(-4)} but is a different address.`);
    else if (!contacts.includes(lower(recipient)))
      add(
        "MS_UNKNOWN_RECIPIENT",
        strict ? "high" : "medium",
        strict ? "Recipient is not a known contact" : "New recipient (not in your contacts)",
        strict
          ? "Strict treasury policy: payments from the Safe go only to contacts on the list."
          : "Not a security problem on its own. Sentry co-signs, but double-check the address with the recipient through a second channel.",
      );
  }
  if (tx.value > input.perTxLimit)
    add(
      "MS_OVER_LIMIT",
      strict ? "high" : "medium",
      strict ? "Above the per-payment limit" : "Larger than this team's usual payments",
      strict
        ? `Strict treasury policy: more than ${Number(input.perTxLimit) / 1e18} tBNB in one payment is not allowed.`
        : `More than ${Number(input.perTxLimit) / 1e18} tBNB in one payment. Not blocked; flagged so the signers notice the size.`,
    );

  if (!input.deviceHealthy)
    add("MS_DEVICE_UNHEALTHY", "high", "Proposed from a laptop with warning signs", "Sentry's agent on the proposing laptop has open alerts. A routine-looking transaction from a compromised device is exactly how hot-wallet breaches happen.");

  // Learned hack patterns (owner-approved).
  const selector = tx.data && tx.data.length >= 10 ? lower(tx.data.slice(0, 10)) : null;
  for (const p of input.patterns) {
    const hit = p.kind === "selector" ? selector === lower(p.value) : lower(tx.to) === lower(p.value);
    if (hit) findings.push({ rule: `LEARNED:${p.id}`, severity: "critical", title: `Matches a learned hack pattern: ${p.incidentName}`, explanation: `This transaction matches the pattern Sentry learned from "${p.incidentName}" (${p.kind} ${p.value}).`, incidents: [p.id] });
  }

  const blocking = findings.some((f) => f.severity !== "medium");
  return { verdict: blocking ? "block" : "approve", safeTxHash: hash, summary: describeTx(tx, safe), findings };
}

/** Selector of a known function name, for drafting patterns. */
export const selectorOf = (signature: string) => toFunctionSelector(signature);
