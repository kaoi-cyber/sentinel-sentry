// The hack database: real multisig and wallet incidents, each mapped to the rule that catches it.
// Summaries follow public post-mortems and are kept short. The "replay" for each incident is a
// SIMPLIFIED RE-ENACTMENT of the pattern against our test Safe, not the original transaction.
import { encodeFunctionData, maxUint256, parseAbi, parseEther, type Address } from "viem";
import { simpleTx, type SafeTx } from "./safe";

export type Incident = {
  id: string;
  name: string;
  date: string;
  loss: string;
  summary: string;
  /** Rule ids in check.ts that catch this pattern. */
  caughtBy: string[];
  source: "built-in" | "learned";
};

export const ABI = parseAbi([
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
  "function transferOwnership(address newOwner)",
  "function upgradeTo(address newImplementation)",
  "function upgradeToAndCall(address newImplementation, bytes data)",
  "function addOwnerWithThreshold(address owner, uint256 threshold)",
  "function removeOwner(address prevOwner, address owner, uint256 threshold)",
  "function swapOwner(address prevOwner, address oldOwner, address newOwner)",
  "function changeThreshold(uint256 threshold)",
  "function enableModule(address module)",
  "function disableModule(address prevModule, address module)",
  "function setGuard(address guard)",
  "function setFallbackHandler(address handler)",
  "function migrateAll(address to)",
]);

export const INCIDENTS: Incident[] = [
  {
    id: "bybit-2025",
    name: "Bybit cold wallet",
    date: "Feb 2025",
    loss: "≈ $1.5B",
    summary:
      "Attackers compromised a Safe{Wallet} developer's machine and injected code into the web app. Bybit's signers saw a routine transfer but signed a delegatecall that replaced the wallet's logic, handing control to the attacker.",
    caughtBy: ["MS_DELEGATECALL"],
    source: "built-in",
  },
  {
    id: "wazirx-2024",
    name: "WazirX multisig",
    date: "Jul 2024",
    loss: "≈ $230M",
    summary:
      "Signers approved what their interface showed as a normal transaction, but the payload they actually signed changed control of the multisig wallet.",
    caughtBy: ["MS_HASH_MISMATCH", "MS_SAFE_ADMIN"],
    source: "built-in",
  },
  {
    id: "radiant-2024",
    name: "Radiant Capital",
    date: "Oct 2024",
    loss: "≈ $50M",
    summary:
      "Malware on several developers' devices showed harmless transactions in the signing interface while the devices signed a transfer of ownership of the protocol's contracts to the attacker.",
    caughtBy: ["MS_HASH_MISMATCH", "MS_OWNERSHIP_TRANSFER"],
    source: "built-in",
  },
  {
    id: "exchange-hotwallet-2026",
    name: "Exchange hot wallet breach",
    date: "Oct 2026",
    loss: "≈ $6.3B (reported)",
    summary:
      "Public reporting traces it to malware on an engineer's laptop that stayed hidden for months and submitted withdrawals through internal systems. Each withdrawal looked routine; the device was the problem.",
    caughtBy: ["MS_DEVICE_UNHEALTHY"],
    source: "built-in",
  },
  {
    id: "drainer-approvals",
    name: "Wallet-drainer kits",
    date: "ongoing",
    loss: "hundreds of millions per year",
    summary: "Phishing kits trick wallets into an unlimited token approval or setApprovalForAll, then drain everything later.",
    caughtBy: ["MS_UNLIMITED_APPROVAL", "MS_APPROVAL_FOR_ALL"],
    source: "built-in",
  },
  {
    id: "address-poisoning",
    name: "Address poisoning",
    date: "ongoing",
    loss: "single cases up to $68M",
    summary: "Attackers send dust from an address that starts and ends like a real contact, hoping it gets copied from history into the next payment.",
    caughtBy: ["MS_LOOKALIKE_RECIPIENT"],
    source: "built-in",
  },
];

// ---------------------------------------------------------------- demo scenarios

export const ATTACKER: Address = "0x00000000000000000000000000000000000bad01";
export const FAKE_PROTOCOL: Address = "0x00000000000000000000000000000000000c0de5";
export const FAKE_TOKEN: Address = "0x0000000000000000000000000000000000070ce1";
/** The (fictional) protocol hit by the "newly reported" hack in the learning demo. */
export const NEW_HACK_VICTIM: Address = "0x00000000000000000000000000000000000c0de6";

/** A FICTIONAL new hack, prefilled in the "report a new hack" form so the learning loop can be shown. */
export const EXAMPLE_NEW_HACK = {
  name: "Fake vault migration drain (fictional example)",
  date: "2026-11",
  summary: "Signers approved a 'routine vault migration'. The migrateAll() call moved every asset to the attacker's address.",
  to: NEW_HACK_VICTIM,
  data: encodeFunctionData({ abi: ABI, functionName: "migrateAll", args: [ATTACKER] }),
  operation: "0",
};

/** A look-alike of a contact: same first 4 and last 4 hex characters. */
export function lookalikeOf(a: Address): Address {
  const h = a.slice(2).toLowerCase();
  return `0x${h.slice(0, 4)}${"bad0".repeat(8)}${h.slice(-4)}` as Address;
}

export type Scenario = {
  id: string;
  title: string;
  /** What the signers' screens SHOW them. */
  shown: string;
  incident?: string;
  build: (ctx: { safe: Address; nonce: bigint; contacts: Address[] }) => { tx: SafeTx; shownTx?: SafeTx; deviceHealthy?: boolean };
};

export const SCENARIOS: Scenario[] = [
  {
    id: "normal",
    title: "Normal payment to a known contact",
    shown: "Send 0.0001 tBNB to a known contact",
    build: ({ nonce, contacts }) => ({ tx: simpleTx(contacts[0], parseEther("0.0001"), "0x", nonce) }),
  },
  {
    id: "bybit",
    title: "Bybit-style: hidden delegatecall",
    shown: "Send 0 tBNB (routine transfer)",
    incident: "bybit-2025",
    build: ({ nonce }) => ({
      tx: simpleTx(ATTACKER, 0n, encodeFunctionData({ abi: ABI, functionName: "transfer", args: [ATTACKER, 0n] }), nonce, 1),
    }),
  },
  {
    id: "wazirx",
    title: "WazirX-style: screen shows one thing, signature says another",
    shown: "Send 0.0001 tBNB to a known contact",
    incident: "wazirx-2024",
    build: ({ safe, nonce, contacts }) => ({
      shownTx: simpleTx(contacts[0], parseEther("0.0001"), "0x", nonce),
      tx: simpleTx(safe, 0n, encodeFunctionData({ abi: ABI, functionName: "addOwnerWithThreshold", args: [ATTACKER, 1n] }), nonce),
    }),
  },
  {
    id: "radiant",
    title: "Radiant-style: ownership transfer behind a harmless screen",
    shown: "Routine maintenance call",
    incident: "radiant-2024",
    build: ({ nonce }) => ({
      shownTx: simpleTx(FAKE_PROTOCOL, 0n, "0x", nonce),
      tx: simpleTx(FAKE_PROTOCOL, 0n, encodeFunctionData({ abi: ABI, functionName: "transferOwnership", args: [ATTACKER] }), nonce),
    }),
  },
  {
    id: "drainer",
    title: "Drainer: unlimited token approval",
    shown: "Approve token for a new dapp",
    incident: "drainer-approvals",
    build: ({ nonce }) => ({ tx: simpleTx(FAKE_TOKEN, 0n, encodeFunctionData({ abi: ABI, functionName: "approve", args: [ATTACKER, maxUint256] }), nonce) }),
  },
  {
    id: "poisoning",
    title: "Address poisoning: look-alike recipient",
    shown: "Send 0.0001 tBNB to a known contact",
    incident: "address-poisoning",
    build: ({ nonce, contacts }) => ({ tx: simpleTx(lookalikeOf(contacts[0]), parseEther("0.0001"), "0x", nonce) }),
  },
  {
    id: "copycat",
    title: "Copycat of a newly reported hack (migrateAll drain)",
    shown: "Routine vault migration",
    build: ({ nonce }) => ({ tx: simpleTx(FAKE_PROTOCOL, 0n, encodeFunctionData({ abi: ABI, functionName: "migrateAll", args: [ATTACKER] }), nonce) }),
  },
  {
    id: "hotwallet",
    title: "Normal-looking payment from a compromised laptop",
    shown: "Send 0.0001 tBNB to a known contact",
    incident: "exchange-hotwallet-2026",
    build: ({ nonce, contacts }) => ({ tx: simpleTx(contacts[0], parseEther("0.0001"), "0x", nonce), deviceHealthy: false }),
  },
];

/** Normal transactions every new hack pattern is tested against: a pattern that flags any of these is a false alarm. */
export function benignCorpus(ctx: { safe: Address; contacts: Address[] }): SafeTx[] {
  const n = 0n;
  return [
    simpleTx(ctx.contacts[0], parseEther("0.001"), "0x", n),
    simpleTx(ctx.contacts[1] ?? ctx.contacts[0], parseEther("0.005"), "0x", n),
    simpleTx(FAKE_TOKEN, 0n, encodeFunctionData({ abi: ABI, functionName: "transfer", args: [ctx.contacts[0], parseEther("10")] }), n),
    simpleTx(FAKE_TOKEN, 0n, encodeFunctionData({ abi: ABI, functionName: "approve", args: [ctx.contacts[0], parseEther("5")] }), n),
    simpleTx(ctx.contacts[0], 0n, "0x", n),
  ];
}
