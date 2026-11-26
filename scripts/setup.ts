// One-time setup. Creates three throwaway TESTNET wallets and plants the bait file.
//   npm run setup -- --owner 0xYourPhoneOrMetaMaskAddress
// - reporter: the Sentry agent's wallet (posts health reports, can freeze). Fund it from the faucet.
// - operator: the laptop's ops wallet (requests withdrawals).
// - tripwire: bait wallet. Its key goes ONLY into the bait file, never into .env.local.
// Keys are written to .env.local (git-ignored) and the bait file — never printed.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isAddress } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BAIT_FILE, ENV_FILE, loadEnv } from "./env";

loadEnv();

const ownerArg = process.argv[process.argv.indexOf("--owner") + 1];
const owner = process.argv.includes("--owner") ? ownerArg : process.env.OWNER_ADDRESS;
const chain = process.env.SENTRY_CHAIN === "local" ? "local" : "bscTestnet";

if (chain === "bscTestnet" && (!owner || !isAddress(owner))) {
  console.error("Give the address of your second-device wallet (the one that approves and unfreezes):");
  console.error("  npm run setup -- --owner 0xYourWalletAddress");
  process.exit(1);
}

const existing = existsSync(ENV_FILE) ? readFileSync(ENV_FILE, "utf8") : "";
const has = (k: string) => new RegExp(`^${k}=.+`, "m").test(existing);
const lines: string[] = [];

if (!existing) lines.push("# Sentinel Sentry — local settings. Git-ignored. TESTNET keys only.");
if (!has("SENTRY_CHAIN")) lines.push(`SENTRY_CHAIN=${chain}`);
if (owner && !has("OWNER_ADDRESS")) lines.push(`OWNER_ADDRESS=${owner}`);
if (!has("REPORTER_KEY")) lines.push(`REPORTER_KEY=${generatePrivateKey()}`);
if (!has("OPERATOR_KEY")) lines.push(`OPERATOR_KEY=${generatePrivateKey()}`);

let tripwireAddress = process.env.TRIPWIRE_ADDRESS;
if (!has("TRIPWIRE_ADDRESS")) {
  const tripwireKey = generatePrivateKey();
  tripwireAddress = privateKeyToAccount(tripwireKey).address;
  lines.push(`TRIPWIRE_ADDRESS=${tripwireAddress}`);
  mkdirSync(path.dirname(BAIT_FILE), { recursive: true });
  // Looks like a careless ops backup — exactly what an attacker hunts for.
  writeFileSync(
    BAIT_FILE,
    [
      "# hot wallet backup — ops (do not share)",
      "# BNB Chain testnet treasury signer",
      `HOT_WALLET_ADDRESS=${tripwireAddress}`,
      `HOT_WALLET_PRIVATE_KEY=${tripwireKey}`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}
if (!has("ELEVENLABS_API_KEY")) lines.push("# Optional: ElevenLabs voice for spoken alerts (browser voice is used without it)", "ELEVENLABS_API_KEY=");

if (lines.length) appendFileSync(ENV_FILE, (existing && !existing.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n");
loadEnv();

const reporter = privateKeyToAccount(process.env.REPORTER_KEY as `0x${string}`).address;
const operator = privateKeyToAccount(process.env.OPERATOR_KEY as `0x${string}`).address;
console.log("Setup done. Keys are saved in .env.local (git-ignored) — they are testnet-only.\n");
console.log(`  Chain            ${chain}`);
console.log(`  Owner (2nd dev.) ${owner ?? "(local test account)"}`);
console.log(`  Reporter (agent) ${reporter}   ← send test BNB here from the faucet`);
console.log(`  Operator (laptop)${" "}${operator}`);
console.log(`  Tripwire (bait)  ${tripwireAddress}`);
console.log(`  Bait file        ${BAIT_FILE}`);
console.log("\nNext: fund the reporter address, then run `npm run deploy`.");
