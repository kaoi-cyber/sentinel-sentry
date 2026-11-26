// Sanity checks for the detection rules. Run: npm run check:rules (all must PASS)
import { allowedBy, approvalMessage, candidateFor, type LearnedRule } from "../src/lib/sentry/learning";
import { buildReport, checkClipboard, isHealthy, isSealedSystemPath, learnedRulesHash, signatureTarget, looksAlike, makeFinding, newItems, reportHash, tripwireFired } from "../src/lib/sentry/rules";

let failures = 0;
function check(name: string, ok: boolean) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failures++;
}

const real = "0x7a3f1c2b9d8e4f6a5b0c1d2e3f4a5b6c7d8e9f21";
const lookalike = "0x7a3f9999999999999999999999999999999e9f21";
const other = "0x1111111111111111111111111111111111112222";

check("look-alike: same start and end", looksAlike(real, lookalike));
check("look-alike: identical is not a look-alike", !looksAlike(real, real));
check("look-alike: different start", !looksAlike(real, other));

let r = checkClipboard(null, real, 1000);
check("first address copied: no finding", r.finding === null && r.memory?.address === real);
check("look-alike swap → CLIPBOARD_SWAP", checkClipboard(r.memory, lookalike, 1800).finding === "CLIPBOARD_SWAP");
check("look-alike swap even if slow → CLIPBOARD_SWAP", checkClipboard(r.memory, lookalike, 60_000).finding === "CLIPBOARD_SWAP");
check("different address fast → CLIPBOARD_FAST_REPLACE", checkClipboard(r.memory, other, 2000).finding === "CLIPBOARD_FAST_REPLACE");
check("different address later → fine (normal copying)", checkClipboard(r.memory, other, 60_000).finding === null);
check("same address again → fine", checkClipboard(r.memory, real, 1500).finding === null);
r = checkClipboard(r.memory, "hello world, my password is hunter2", 1500);
check("non-address text is ignored and not remembered", r.finding === null && r.memory?.address === real);

check("new items: finds additions only", JSON.stringify(newItems(new Set(["a", "b"]), ["a", "b", "c"])) === '["c"]');
check("new items: removals are not findings", newItems(new Set(["a", "b"]), ["a"]).length === 0);

check("tripwire: unchanged → quiet", !tripwireFired({ nonce: 0, balance: 10n }, { nonce: 0, balance: 10n }));
check("tripwire: incoming funds → quiet", !tripwireFired({ nonce: 0, balance: 10n }, { nonce: 0, balance: 20n }));
check("tripwire: outgoing tx → fires", tripwireFired({ nonce: 0, balance: 10n }, { nonce: 1, balance: 9n }));
check("tripwire: balance drop → fires", tripwireFired({ nonce: 0, balance: 10n }, { nonce: 0, balance: 5n }));

const medium = makeFinding("NEW_BROWSER_EXTENSION", { id: "abc" });
const high = makeFinding("NEW_STARTUP_ITEM", { path: "/x.plist" });
check("medium finding alone keeps device healthy", isHealthy([medium]));
check("high finding makes device unhealthy", !isHealthy([medium, high]));
check("resolved high finding → healthy again", isHealthy([medium, { ...high, resolved: true }]));

const base = { hostname: "laptop", platform: "darwin", checks: { tripwire: "ok", persistence: "ok", clipboard: "ok", network: "ok", extensions: "ok" } as const };
const now = new Date("2026-11-26T10:00:00Z");
const a = buildReport({ ...base, findings: [], now });
const b = buildReport({ ...base, findings: [], now });
const c = buildReport({ ...base, findings: [high], now });
check("report hash is stable for the same report", reportHash(a) === reportHash(b));
check("report hash changes when findings change", reportHash(a) !== reportHash(c));
check("report hash is bytes32", /^0x[0-9a-f]{64}$/.test(reportHash(a)));
check("report with high finding is unhealthy", c.healthy === false && c.open_findings.length === 1);

// ---- unsigned-program check: no false alarms on Apple's own helpers
const webkit = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking";
check("Apple system helper on the sealed volume is trusted", isSealedSystemPath(webkit));
check("user app outside the system volume is still checked", !isSealedSystemPath("/Users/me/Downloads/update"));
check("program inside an .app is checked through its bundle", signatureTarget("/Applications/Slack.app/Contents/MacOS/Slack") === "/Applications/Slack.app");
check("loose binary is checked as itself", signatureTarget("/tmp/x/evil") === "/tmp/x/evil");

// ---- learning loop
const startup = makeFinding("NEW_STARTUP_ITEM", { path: "/Users/me/Library/LaunchAgents/com.docker.helper.plist" });
const trip = makeFinding("TRIPWIRE_USED", { wallet: "0xabc" });
const swap = makeFinding("CLIPBOARD_SWAP", { copied: real, now_in_clipboard: lookalike });
const fast = makeFinding("CLIPBOARD_FAST_REPLACE", { copied: real, now_in_clipboard: other });
check("startup item can become a candidate rule", candidateFor(startup)?.key === "path");
check("tripwire can NEVER be learned", candidateFor(trip) === null);
check("clipboard swap can NEVER be learned", candidateFor(swap) === null && candidateFor(fast) === null);

const rule = (status: LearnedRule["status"], value = startup.evidence.path): LearnedRule => ({
  id: "r1", rule: "NEW_STARTUP_ITEM", key: "path", value, status, fromFinding: startup.id, createdAt: now.toISOString(),
});
check("candidate rule allows nothing", allowedBy([rule("candidate")], "NEW_STARTUP_ITEM", startup.evidence) === null);
check("rejected rule allows nothing", allowedBy([rule("rejected")], "NEW_STARTUP_ITEM", startup.evidence) === null);
check("approved rule allows the exact item", allowedBy([rule("approved")], "NEW_STARTUP_ITEM", startup.evidence)?.id === "r1");
check("approved rule does not allow a different item", allowedBy([rule("approved")], "NEW_STARTUP_ITEM", { path: "/evil.plist" }) === null);
const forged = { ...rule("approved"), rule: "TRIPWIRE_USED" as const, key: "wallet", value: "0xabc" };
check("even a forged 'approved' tripwire rule allows nothing", allowedBy([forged], "TRIPWIRE_USED", trip.evidence) === null);
check("approval message names the guard", approvalMessage(rule("candidate"), "0xABCD").includes("Guard: 0xabcd"));
check("rules hash ignores candidates", learnedRulesHash([rule("candidate")]) === learnedRulesHash([]));
check("rules hash changes when a rule is approved", learnedRulesHash([rule("approved")]) !== learnedRulesHash([]));
const withRules = buildReport({ ...base, findings: [], now, learnedRulesHash: learnedRulesHash([rule("approved")]), learnedRulesCount: 1 });
check("report carries the rules hash", withRules.learned_rules_count === 1 && reportHash(withRules) !== reportHash(a));

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll rule checks PASS");
process.exit(failures ? 1 : 0);
