// HARMLESS demo "attack" for the pitch. It imitates three things real crypto-stealing
// malware does, so Sentry has something to catch — nothing here is dangerous:
//   1. persistence — writes a DISABLED startup item that only runs /usr/bin/true
//   2. clipboard  — copies a wallet address, then swaps it for a look-alike
//   3. tripwire   — reads the bait "hot wallet backup" and moves a tiny amount of TEST BNB
//
//   npm run demo:attack                      all three, with pauses
//   npm run demo:attack -- --step clipboard  just one (persistence | clipboard | tripwire)
//   npm run demo:cleanup                     removes the startup item and clears the clipboard
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWalletClient, formatEther, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { chain, explorerTx, publicClient, rpcUrl } from "../src/lib/chain/config";
import { BAIT_FILE, loadEnv } from "./env";

loadEnv();

const PLIST = path.join(os.homedir(), "Library/LaunchAgents/com.sentry-demo.updater.plist");
// Where the "attacker" sends the stolen test BNB (a fixed, keyless burn-style address).
const ATTACKER = "0x000000000000000000000000000000000000dEaD";
const REAL = "0x7a3f1c2b9d8e4f6a5b0c1d2e3f4a5b6c7d8e9f21";
const LOOKALIKE = "0x7a3f0bad0bad0bad0bad0bad0bad0bad0bad9f21";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (s: string) => console.log(`\n▶ ${s}`);

function persistence() {
  say("Step 1 — malware installs itself to survive a restart (startup item)");
  writeFileSync(
    PLIST,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.sentry-demo.updater</string>
  <!-- Sentinel Sentry DEMO. Disabled and harmless: it would only run /usr/bin/true. -->
  <key>Disabled</key><true/>
  <key>ProgramArguments</key><array><string>/usr/bin/true</string></array>
</dict>
</plist>
`,
  );
  console.log(`  wrote ${PLIST} (disabled, runs nothing)`);
}

async function clipboard() {
  say("Step 2 — clipboard malware swaps a copied wallet address for a look-alike");
  execFileSync("pbcopy", { input: REAL });
  console.log(`  you copied   ${REAL}`);
  await wait(1200);
  execFileSync("pbcopy", { input: LOOKALIKE });
  console.log(`  swapped to   ${LOOKALIKE}  (same start, same end)`);
}

async function tripwire() {
  say("Step 3 — malware finds the 'hot wallet backup' and uses the key");
  if (!existsSync(BAIT_FILE)) throw new Error(`Bait file not found at ${BAIT_FILE}. Run npm run setup.`);
  const key = readFileSync(BAIT_FILE, "utf8").match(/HOT_WALLET_PRIVATE_KEY=(0x[0-9a-fA-F]{64})/)?.[1] as Hex | undefined;
  if (!key) throw new Error("Bait file has no key.");
  console.log(`  read ${BAIT_FILE}`);
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain: chain(), transport: http(rpcUrl()) });
  const pub = publicClient();
  const balance = await pub.getBalance({ address: account.address });
  const amount = balance > parseEther("0.0005") ? parseEther("0.0005") : balance / 4n;
  const hash = await wallet.sendTransaction({ to: ATTACKER, value: amount });
  await pub.waitForTransactionReceipt({ hash });
  console.log(`  moved ${formatEther(amount)} test BNB from the bait wallet → ${ATTACKER}`);
  const link = explorerTx(hash);
  if (link) console.log(`  ${link}`);
}

function cleanup() {
  rmSync(PLIST, { force: true });
  execFileSync("pbcopy", { input: "" });
  console.log("Removed the demo startup item and cleared the clipboard.");
  console.log("In the dashboard: 'Mark reviewed', then unfreeze from the owner wallet.");
}

async function main() {
  if (process.argv.includes("--cleanup")) return cleanup();
  const step = process.argv.includes("--step") ? process.argv[process.argv.indexOf("--step") + 1] : "all";
  console.log("Sentinel Sentry — HARMLESS demo attack (testnet only)");
  if (step === "all" || step === "persistence") persistence();
  if (step === "all") await wait(6000);
  if (step === "all" || step === "clipboard") await clipboard();
  if (step === "all") await wait(6000);
  if (step === "all" || step === "tripwire") await tripwire();
  console.log("\nDone. Watch the dashboard. Clean up afterwards with: npm run demo:cleanup");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
