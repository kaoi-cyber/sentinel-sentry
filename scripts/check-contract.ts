// Contract tests on a local chain. Start one first (in another terminal):
//   npx ganache@7.9.2 --port 8547 --chain.chainId 1337 --wallet.deterministic
// Then: npm run check:contract
import { createPublicClient, createWalletClient, http, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { GUARD_ABI, GUARD_BYTECODE, localChain } from "../src/lib/chain/config";

const RPC = process.env.SENTRY_RPC_URL || "http://127.0.0.1:8547";
// ganache --wallet.deterministic mnemonic (public test mnemonic, test funds only)
const MNEMONIC = "myth like bonus scare over problem client lizard pioneer submit female collect";
const acct = (i: number) => mnemonicToAccount(MNEMONIC, { addressIndex: i });
const [ownerA, operatorA, reporterA, tripwireA, recipientA, strangerA] = [0, 1, 2, 3, 4, 5].map(acct);

const pub = createPublicClient({ chain: localChain, transport: http(RPC), pollingInterval: 200 });
const w = (a: ReturnType<typeof acct>) => createWalletClient({ account: a, chain: localChain, transport: http(RPC) });

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function call(a: ReturnType<typeof acct>, guard: Address, functionName: string, args: unknown[] = []) {
  const hash = await w(a).writeContract({ address: guard, abi: GUARD_ABI, functionName, args, gas: 500_000n } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  return { receipt, events: parseEventLogs({ abi: GUARD_ABI, logs: receipt.logs }) as unknown as { eventName: string; args: Record<string, unknown> }[] };
}

async function reverts(a: ReturnType<typeof acct>, guard: Address, functionName: string, args: unknown[] = []) {
  try {
    await pub.simulateContract({ address: guard, abi: GUARD_ABI, functionName, args, account: a } as never);
    return false;
  } catch {
    return true;
  }
}

const read = (guard: Address, functionName: string, args: unknown[] = []) =>
  pub.readContract({ address: guard, abi: GUARD_ABI, functionName, args } as never) as Promise<unknown>;

async function main() {
  const hash = await w(ownerA).deployContract({
    abi: GUARD_ABI,
    bytecode: GUARD_BYTECODE,
    args: [ownerA.address, operatorA.address, reporterA.address, tripwireA.address, parseEther("0.01"), parseEther("0.03"), 600n],
    value: parseEther("1"),
  });
  const guard = (await pub.waitForTransactionReceipt({ hash })).contractAddress as Address;
  check("deploys with 1 tBNB", (await pub.getBalance({ address: guard })) === parseEther("1"));

  const r = recipientA.address;
  const h = (s: string) => ("0x" + Buffer.from(s.padEnd(32, "\0")).toString("hex")) as Hex;

  // 1. No health report yet → blocked
  let res = await call(operatorA, guard, "withdraw", [r, parseEther("0.005")]);
  check("blocks before any health report", res.events.some((e) => e.eventName === "WithdrawalBlocked"));

  // 2. Only the reporter can report
  check("stranger cannot report health", await reverts(strangerA, guard, "reportHealth", [h("x"), true]));
  check("stranger cannot withdraw", await reverts(strangerA, guard, "withdraw", [r, 1n]));

  // 3. Healthy report → small payment goes out
  await call(reporterA, guard, "reportHealth", [h("healthy-1"), true]);
  const before = await pub.getBalance({ address: r });
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.005")]);
  check("healthy + within limit → sent", res.events.some((e) => e.eventName === "WithdrawalSent"));
  check("recipient received it", (await pub.getBalance({ address: r })) - before === parseEther("0.005"));

  // 4. Above per-payment limit → held, owner approves
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.02")]);
  check("above per-payment limit → held", res.events.some((e) => e.eventName === "WithdrawalHeld"));
  check("operator cannot approve own request", await reverts(operatorA, guard, "approve", [0n]));
  res = await call(ownerA, guard, "approve", [0n]);
  check("owner approves held payment", res.events.some((e) => e.eventName === "WithdrawalSent"));
  check("cannot approve twice", await reverts(ownerA, guard, "approve", [0n]));

  // 5. Daily limit: 0.005 spent; 3 × 0.009 = 0.027 → total 0.032 > 0.03 → third is held
  await call(operatorA, guard, "withdraw", [r, parseEther("0.009")]);
  await call(operatorA, guard, "withdraw", [r, parseEther("0.009")]);
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.009")]);
  check("daily limit → held", res.events.some((e) => e.eventName === "WithdrawalHeld"));
  res = await call(ownerA, guard, "reject", [1n]);
  check("owner rejects held payment", res.events.some((e) => e.eventName === "WithdrawalRejected"));

  // 6. Unhealthy report → frozen, everything blocked
  res = await call(reporterA, guard, "reportHealth", [h("bad"), false]);
  check("unhealthy report freezes the guard", (await read(guard, "frozen")) === true && res.events.some((e) => e.eventName === "Frozen"));
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.001")]);
  check("frozen → even tiny payment blocked", res.events.some((e) => e.eventName === "WithdrawalBlocked"));

  // 7. Only owner (second device) can unfreeze
  check("reporter cannot unfreeze", await reverts(reporterA, guard, "unfreeze"));
  check("operator cannot unfreeze", await reverts(operatorA, guard, "unfreeze"));
  await call(ownerA, guard, "unfreeze");
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.001")]);
  check("unfrozen but last report unhealthy → still blocked", res.events.some((e) => e.eventName === "WithdrawalBlocked"));

  // 8. Reporter freeze (tripwire) works, stranger can't freeze
  await call(reporterA, guard, "reportHealth", [h("healthy-2"), true]);
  check("stranger cannot freeze", await reverts(strangerA, guard, "freeze", ["x"]));
  await call(reporterA, guard, "freeze", ["Tripwire wallet was used"]);
  check("reporter freeze records reason", (await read(guard, "freezeReason")) === "Tripwire wallet was used");
  check("cannot approve while frozen", await reverts(ownerA, guard, "approve", [2n]));
  await call(ownerA, guard, "unfreeze");

  // 9. Stale report → blocked
  await pub.request({ method: "evm_increaseTime" as never, params: [700] as never });
  await pub.request({ method: "evm_mine" as never, params: [] as never });
  res = await call(operatorA, guard, "withdraw", [r, parseEther("0.001")]);
  check("stale health report → blocked", res.events.some((e) => e.eventName === "WithdrawalBlocked"));

  // 10. Owner-only limits
  check("operator cannot change limits", await reverts(operatorA, guard, "setLimits", [1n, 1n, 1n]));

  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll contract checks PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
