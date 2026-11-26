// Property-based tests for SentryGuard. Instead of a few hand-picked examples, this fires
// hundreds of RANDOM actions (random caller, random function, random amounts, random time
// jumps) at a fresh guard and checks, after every single step, rules that must ALWAYS hold.
//
// Needs the local chain (other terminal):
//   npx ganache@7.9.2 --port 8547 --chain.chainId 1337 --wallet.deterministic
// Run:  npm run check:properties            (default 400 steps, random seed)
//       npm run check:properties -- 1000 42 (1000 steps, seed 42: same run every time)
//       npm run check:properties -- 400 7 --mutant=frozen   (plants a bug: the test must FAIL)
//         mutants: frozen (ignores the freeze), limit (ignores the per-payment limit),
//                  unfreeze (anyone can unfreeze), daily (ignores the daily limit)
import { createPublicClient, createWalletClient, http, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GUARD_ABI, GUARD_BYTECODE, localChain } from "../src/lib/chain/config";

const RPC = process.env.SENTRY_RPC_URL || "http://127.0.0.1:8547";
const MNEMONIC = "myth like bonus scare over problem client lizard pioneer submit female collect";
const positional = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const STEPS = Number(positional[0] || 400);
const SEED = Number(positional[1] || Math.floor(Math.random() * 1e9));
const MUTANT = process.argv.find((a) => a.startsWith("--mutant="))?.split("=")[1];

// A mutant is the real contract with one deliberate bug. A good test suite must catch every one.
const MUTATIONS: Record<string, [string, string]> = {
  frozen: ["if (frozen) return _block(to, amount, string.concat(\"Guard is frozen: \", freezeReason));", ""],
  limit: ["if (amount > perTxLimit) return _hold(", "if (false) return _hold("],
  unfreeze: ["function unfreeze() external onlyOwner {", "function unfreeze() external {"],
  daily: ["if (spentToday + amount > dailyLimit) return _hold(", "if (false) return _hold("],
};

function bytecode(): Hex {
  if (!MUTANT) return GUARD_BYTECODE;
  const m = MUTATIONS[MUTANT];
  if (!m) throw new Error(`Unknown mutant ${MUTANT}. Try: ${Object.keys(MUTATIONS).join(", ")}`);
  const source = readFileSync(path.join(__dirname, "..", "contracts", "SentryGuard.sol"), "utf8");
  if (!source.includes(m[0])) throw new Error(`Mutation ${MUTANT} no longer matches the contract source.`);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const solc = require("solc");
  const out = JSON.parse(
    solc.compile(
      JSON.stringify({
        language: "Solidity",
        sources: { "SentryGuard.sol": { content: source.replace(m[0], m[1]) } },
        settings: { evmVersion: "paris", optimizer: { enabled: true, runs: 200 }, outputSelection: { "*": { "*": ["evm.bytecode.object"] } } },
      }),
    ),
  );
  return `0x${out.contracts["SentryGuard.sol"].SentryGuard.evm.bytecode.object}` as Hex;
}

// Small seeded random generator (mulberry32) so a failing run can be replayed exactly.
let t = SEED >>> 0;
const rand = () => {
  t = (t + 0x6d2b79f5) >>> 0;
  let x = Math.imul(t ^ (t >>> 15), 1 | t);
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
};
const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rand() * xs.length)];

const acct = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
const actors = { owner: acct(0), operator: acct(1), reporter: acct(2), stranger: acct(5) } as const;
type Actor = keyof typeof actors;
const RECIPIENT = acct(4).address;
const pub = createPublicClient({ chain: localChain, transport: http(RPC), pollingInterval: 100 });
const walletOf = (a: Actor) => createWalletClient({ account: actors[a], chain: localChain, transport: http(RPC) });

const PER_TX = parseEther("0.01");
const DAILY = parseEther("0.03");
const MAX_AGE = 600n;
const AMOUNTS = ["0", "0.001", "0.005", "0.009", "0.01", "0.0101", "0.02", "0.05", "5"].map((a) => parseEther(a));

// Who is ALLOWED to succeed at each function. Any other caller succeeding is a bug.
const ALLOWED: Record<string, Actor[]> = {
  withdraw: ["operator"],
  reportHealth: ["reporter"],
  freeze: ["reporter", "owner"],
  unfreeze: ["owner"],
  approve: ["owner"],
  reject: ["owner"],
};

type Snapshot = { balance: bigint; frozen: boolean; lastHealthy: boolean; lastReportAt: bigint; spentToday: bigint; now: bigint };

async function main() {
  console.log(`Property test · ${STEPS} random steps · seed ${SEED}${MUTANT ? ` · MUTANT "${MUTANT}" (a planted bug — this run should FAIL)` : ""}`);
  const hash = await walletOf("owner").deployContract({
    abi: GUARD_ABI,
    bytecode: bytecode(),
    args: [actors.owner.address, actors.operator.address, actors.reporter.address, acct(3).address, PER_TX, DAILY, MAX_AGE],
    value: parseEther("0.5"),
  });
  const guard = (await pub.waitForTransactionReceipt({ hash })).contractAddress as Address;
  const read = (fn: string, args: unknown[] = []) => pub.readContract({ address: guard, abi: GUARD_ABI, functionName: fn, args } as never) as Promise<unknown>;
  const snap = async (): Promise<Snapshot> => {
    const [balance, frozen, lastHealthy, lastReportAt, spentToday, block] = await Promise.all([
      pub.getBalance({ address: guard }),
      read("frozen"),
      read("lastHealthy"),
      read("lastReportAt"),
      read("spentToday"),
      pub.getBlock(),
    ]);
    return { balance, frozen: frozen as boolean, lastHealthy: lastHealthy as boolean, lastReportAt: lastReportAt as bigint, spentToday: spentToday as bigint, now: block.timestamp };
  };

  const paidPending = new Set<string>();
  const history: string[] = [];
  const stats = { sent: 0, held: 0, blocked: 0, reverted: 0, approvedPaid: 0 };
  let violations = 0;
  const fail = (property: string, detail: string) => {
    violations++;
    console.log(`\nFAIL  ${property}\n      ${detail}\n      last steps:\n        ${history.slice(-8).join("\n        ")}`);
  };

  for (let step = 1; step <= STEPS && violations === 0; step++) {
    // Sometimes jump time forward (up to ~1.5 days), so stale reports and day rollovers happen.
    if (rand() < 0.12) {
      const secs = pick([30, 400, 700, 3600, 50_000, 90_000]);
      await pub.request({ method: "evm_increaseTime" as never, params: [secs] as never });
      await pub.request({ method: "evm_mine" as never, params: [] as never });
      history.push(`#${step} time +${secs}s`);
    }

    const before = await snap();
    const pendingCount = Number((await read("pendingCount")) as bigint);
    // Weighted so every path gets exercised: a frozen guard is often unfrozen, freezes are rarer.
    // While frozen, a healthy report often arrives before the owner unfreezes (the real
    // review flow), so "frozen but laptop looks healthy" gets tested hard.
    const r0 = rand();
    const fn = before.frozen && r0 < 0.25 ? "unfreeze" : before.frozen && r0 < 0.5 ? "reportHealth" : pick(["withdraw", "withdraw", "withdraw", "withdraw", "reportHealth", "reportHealth", "approve", "reject", rand() < 0.6 ? "freeze" : "withdraw", "unfreeze"] as const);
    // Mostly the right caller, sometimes someone who should be refused.
    const actor: Actor = rand() < 0.75 ? pick(ALLOWED[fn]) : pick(["owner", "operator", "reporter", "stranger"] as const);
    let args: unknown[] = [];
    if (fn === "withdraw") args = [RECIPIENT, pick(AMOUNTS)];
    if (fn === "reportHealth") args = [(`0x${step.toString(16).padStart(64, "0")}`) as Hex, before.frozen ? rand() < 0.95 : rand() < 0.85];
    if (fn === "freeze") args = ["random freeze"];
    if (fn === "approve" || fn === "reject") args = [BigInt(pendingCount === 0 ? 0 : Math.floor(rand() * (pendingCount + 1)))];

    const tx = await walletOf(actor).writeContract({ address: guard, abi: GUARD_ABI, functionName: fn, args, gas: 400_000n } as never);
    const receipt = await pub.waitForTransactionReceipt({ hash: tx });
    const ok = receipt.status === "success";
    const events = ok ? (parseEventLogs({ abi: GUARD_ABI, logs: receipt.logs }) as unknown as { eventName: string; args: Record<string, unknown> }[]) : [];
    const after = await snap();
    history.push(`#${step} ${actor}.${fn}(${args.map(String).join(", ")}) → ${ok ? events.map((e) => e.eventName).join("+") || "ok" : "reverted"}`);
    if (!ok) stats.reverted++;

    // P1 — only the right role can ever succeed.
    if (ok && !ALLOWED[fn].includes(actor)) fail("P1 only the right role can act", `${actor} succeeded at ${fn}`);

    // P2 — money never leaves while the guard is frozen.
    if (before.frozen && after.balance < before.balance) fail("P2 no money leaves while frozen", `balance ${before.balance} → ${after.balance}`);

    // P3 — balance only drops by exactly what WithdrawalSent events say (no hidden outflow).
    const sentSum = events.filter((e) => e.eventName === "WithdrawalSent").reduce((s, e) => s + (e.args.amount as bigint), 0n);
    if (before.balance - after.balance !== sentSum) fail("P3 every outflow is a recorded payment", `drop ${before.balance - after.balance}, events ${sentSum}`);

    for (const e of events) {
      if (e.eventName === "WithdrawalSent") {
        const pendingId = e.args.pendingId as bigint;
        const direct = pendingId === 2n ** 256n - 1n;
        if (direct) {
          stats.sent++;
          // P4 — a payment that skips the owner is within the per-payment limit…
          if ((e.args.amount as bigint) > PER_TX) fail("P4 direct payments respect the per-payment limit", `sent ${e.args.amount}`);
          // P5 — …and only happens when the laptop's last report was healthy and fresh.
          const fresh = before.lastHealthy && after.now - before.lastReportAt <= MAX_AGE;
          if (!fresh) fail("P5 direct payments need a fresh healthy report", `healthy=${before.lastHealthy} age=${after.now - before.lastReportAt}s`);
          if (actor !== "operator") fail("P5b direct payments come only from the operator", actor);
        } else {
          stats.approvedPaid++;
          // P6 — a held request can be paid at most once, and only by the owner.
          if (paidPending.has(String(pendingId))) fail("P6 a held request is paid at most once", `#${pendingId} paid twice`);
          paidPending.add(String(pendingId));
          if (actor !== "owner") fail("P6b held requests are paid only by the owner", actor);
        }
      }
      if (e.eventName === "WithdrawalHeld") stats.held++;
      if (e.eventName === "WithdrawalBlocked") stats.blocked++;
    }

    // P7 — spending that skips the owner never exceeds the daily limit.
    if (after.spentToday > DAILY) fail("P7 daily limit is never exceeded without the owner", `spentToday ${after.spentToday}`);

    // P8 — an unhealthy report always leaves the guard frozen.
    if (ok && fn === "reportHealth" && args[1] === false && !after.frozen) fail("P8 an unhealthy report always freezes", "guard not frozen");

    // P9 — only the owner can turn a frozen guard back on.
    if (before.frozen && !after.frozen && actor !== "owner") fail("P9 only the owner can unfreeze", `${actor} unfroze it`);

    if (step % 100 === 0) process.stdout.write(`  ${step} steps…\n`);
  }

  console.log(
    `\nOutcomes: ${stats.sent} sent directly, ${stats.held} held, ${stats.approvedPaid} paid after owner approval, ${stats.blocked} blocked, ${stats.reverted} refused calls`,
  );
  if (MUTANT) {
    console.log(violations ? `\nGood: the planted "${MUTANT}" bug was caught.` : `\nBAD: the planted "${MUTANT}" bug was NOT caught — the properties need strengthening.`);
    process.exit(violations ? 0 : 1);
  }
  console.log(violations ? `\nProperty violated (replay with: npm run check:properties -- ${STEPS} ${SEED})` : `\nAll 9 properties held for ${STEPS} random steps (seed ${SEED})`);
  process.exit(violations ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
