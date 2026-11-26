// Sanity checks for the detection rules. Run: npm run check:rules (all must PASS)
import { buildReport, checkClipboard, isHealthy, looksAlike, makeFinding, newItems, reportHash, tripwireFired } from "../src/lib/sentry/rules";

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

console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll rule checks PASS");
process.exit(failures ? 1 : 0);
