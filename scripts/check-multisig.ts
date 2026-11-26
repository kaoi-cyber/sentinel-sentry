// Sanity checks for the multisig co-signer rules and hack-pattern learning.
// Run: npm run check:multisig (all must PASS)
import { encodeFunctionData, parseEther, type Address } from "viem";
import { checkSafeTx, type CheckInput } from "../src/lib/multisig/check";
import { ABI, ATTACKER, benignCorpus, EXAMPLE_NEW_HACK, INCIDENTS, lookalikeOf, SCENARIOS } from "../src/lib/multisig/incidents";
import { approvable, draftPattern, testPattern } from "../src/lib/multisig/learnedPatterns";
import { safeTxHash, simpleTx } from "../src/lib/multisig/safe";
import { searchHacks, similarHacks, type Hack } from "../src/lib/hacks/feed";
import snapshot from "../data/hack-feed-snapshot.json";
const feedForPolicy = () => (snapshot as unknown as { hacks: Hack[] }).hacks;

let failures = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures++;
}

const safe = "0x1111111111111111111111111111111111111111" as Address;
const contacts = ["0x2222aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3333", "0x4444bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb5555"] as Address[];
const multiSend = "0x9999999999999999999999999999999999999999" as Address;
const EX_TX = simpleTx(EXAMPLE_NEW_HACK.to, 0n, EXAMPLE_NEW_HACK.data, 0n);
const base = { chainId: 97, safe, contacts, perTxLimit: parseEther("0.01"), delegateAllowed: [multiSend], deviceHealthy: true, patterns: [] } satisfies Omit<CheckInput, "tx">;

for (const s of SCENARIOS) {
  const built = s.build({ safe, nonce: 0n, contacts });
  const r = checkSafeTx({ ...base, tx: built.tx, deviceHealthy: built.deviceHealthy ?? true, shownHash: built.shownTx ? safeTxHash(97, safe, built.shownTx) : undefined });
  if (s.id === "normal") check("normal payment to a contact → Sentry co-signs", r.verdict === "approve" && r.findings.length === 0);
  else if (s.id === "copycat") {
    // A brand-new attack the built-in rules don't know: passes until the pattern is learned.
    check("copycat of an unknown new hack → not caught by built-in rules (the gap learning closes)", r.verdict === "approve");
    const p = draftPattern(EX_TX);
    const learned = checkSafeTx({ ...base, tx: built.tx, patterns: [{ id: "new", incidentName: "Fake vault migration drain", ...p }] });
    check("copycat after learning the reported hack → blocked", learned.verdict === "block");
  }
  else {
    check(`${s.id}: blocked`, r.verdict === "block");
    if (s.incident) check(`${s.id}: cites incident ${s.incident}`, r.findings.some((f) => f.incidents.includes(s.incident!)));
  }
}

check("delegatecall to the approved MultiSend is allowed", checkSafeTx({ ...base, tx: simpleTx(multiSend, 0n, "0x", 0n, 1) }).verdict === "approve");
// Sentry checks SECURITY, not who you may pay: new recipients and large amounts only warn…
const newRecipient = checkSafeTx({ ...base, strictPolicy: false, tx: simpleTx(ATTACKER, parseEther("0.001"), "0x", 0n) });
check("new (unknown) recipient → co-signed with a warning", newRecipient.verdict === "approve" && newRecipient.findings.some((f) => f.rule === "MS_UNKNOWN_RECIPIENT" && f.severity === "medium"));
const big = checkSafeTx({ ...base, strictPolicy: false, tx: simpleTx(contacts[0], parseEther("0.5"), "0x", 0n) });
check("large payment to a contact → co-signed with a warning", big.verdict === "approve" && big.findings.some((f) => f.rule === "MS_OVER_LIMIT" && f.severity === "medium"));
// …unless the team turns on strict treasury policy.
check("strict policy: unknown recipient → blocked", checkSafeTx({ ...base, strictPolicy: true, tx: simpleTx(ATTACKER, parseEther("0.001"), "0x", 0n) }).verdict === "block");
check("strict policy: over-limit payment → blocked", checkSafeTx({ ...base, strictPolicy: true, tx: simpleTx(contacts[0], parseEther("0.5"), "0x", 0n) }).verdict === "block");
check("look-alike recipient is still blocked without strict policy (address poisoning is an attack)", checkSafeTx({ ...base, strictPolicy: false, tx: simpleTx(lookalikeOf(contacts[0]), parseEther("0.001"), "0x", 0n) }).verdict === "block");
check("policy warnings don't pull in hack lookups", similarHacks(feedForPolicy(), ["MS_UNKNOWN_RECIPIENT", "MS_OVER_LIMIT"]).length === 0);
check("matching shown hash → no mismatch finding", !checkSafeTx({ ...base, tx: simpleTx(contacts[0], 1n, "0x", 0n), shownHash: safeTxHash(97, safe, simpleTx(contacts[0], 1n, "0x", 0n)) }).findings.some((f) => f.rule === "MS_HASH_MISMATCH"));
check("hash depends on chain id (no cross-chain replay)", safeTxHash(97, safe, simpleTx(contacts[0], 1n, "0x", 0n)) !== safeTxHash(56, safe, simpleTx(contacts[0], 1n, "0x", 0n)));
check("hash depends on nonce", safeTxHash(97, safe, simpleTx(contacts[0], 1n, "0x", 0n)) !== safeTxHash(97, safe, simpleTx(contacts[0], 1n, "0x", 1n)));
check("every built-in incident names a rule", INCIDENTS.every((i) => i.caughtBy.length > 0));

// ---- learning new hacks
const benign = benignCorpus({ safe, contacts });
const newHackTx = simpleTx("0x7777777777777777777777777777777777777777", 0n, "0xdeadbeef00000000", 0n);
const p1 = draftPattern(newHackTx);
check("new hack with an unusual function → selector pattern", p1.kind === "selector" && p1.value === "0xdeadbeef");
const t1 = testPattern(p1, newHackTx, benign);
check("selector pattern catches the hack with 0 false alarms → approvable", t1.caughtIncident && t1.falseAlarms === 0 && approvable({ test: t1 }));

const transferHack = simpleTx("0x0000000000000000000000000000000000070ce1", 0n, encodeFunctionData({ abi: ABI, functionName: "transfer", args: [ATTACKER, 1n] }), 0n);
const p2 = draftPattern(transferHack);
check("hack using plain transfer() → targets the contract, not the common selector", p2.kind === "target");
const t2 = testPattern(p2, transferHack, benign);
check("pattern that would flag normal token transfers is NOT approvable", t2.falseAlarms > 0 && !approvable({ test: t2 }));

const learned = { id: "new-hack", incidentName: "New hack", ...p1 };
const r = checkSafeTx({ ...base, tx: { ...newHackTx, to: contacts[0] }, patterns: [learned] });
check("approved learned pattern blocks a matching transaction", r.verdict === "block" && r.findings.some((f) => f.rule === "LEARNED:new-hack"));

// ---- live hack feed retrieval (on the committed snapshot)
const feed = (snapshot as unknown as { hacks: Hack[] }).hacks;
check("hack feed snapshot has 1,000+ incidents", feed.length > 1000);
check("delegatecall finding → similar incidents include Bybit", similarHacks(feed, ["MS_DELEGATECALL"]).some((h) => h.name === "Bybit"));
check("unhealthy laptop finding → similar incidents include the Binance CEX breach", similarHacks(feed, ["MS_DEVICE_UNHEALTHY"], { chain: "BSC" }).some((h) => /Binance/.test(h.name)));
check("no findings → no similar incidents (retrieval never invents context)", similarHacks(feed, []).length === 0);
check("search 'signer phishing' finds Bybit", searchHacks(feed, "signer phishing").some((h) => h.name === "Bybit"));

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll multisig checks PASS");
process.exit(failures ? 1 : 0);
