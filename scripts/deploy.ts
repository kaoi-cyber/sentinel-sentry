// Deploys SentryGuard and hands out test BNB:
//   - guard treasury deposit (SENTRY_DEPOSIT, default 0.05)
//   - gas money for the operator (laptop) wallet
//   - a little bait money for the tripwire wallet
// On BSC testnet the reporter wallet pays (fund it from the faucet first).
// On the local chain, ganache's first test account pays.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createWalletClient, formatEther, http, parseEther, type Address, type Hex } from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { chain, chainName, deploymentFile, explorerAddress, GUARD_ABI, GUARD_BYTECODE, publicClient, rpcUrl } from "../src/lib/chain/config";
import { loadEnv, ROOT } from "./env";

loadEnv();

const LOCAL_MNEMONIC = "myth like bonus scare over problem client lizard pioneer submit female collect";

async function main() {
  const name = chainName();
  const pub = publicClient();
  const reporter = privateKeyToAccount(process.env.REPORTER_KEY as Hex);
  const operator = privateKeyToAccount(process.env.OPERATOR_KEY as Hex);
  const tripwire = process.env.TRIPWIRE_ADDRESS as Address;
  if (!reporter || !operator || !tripwire) throw new Error("Run `npm run setup` first.");

  const payer = name === "local" ? mnemonicToAccount(LOCAL_MNEMONIC, { addressIndex: 0 }) : reporter;
  const owner = (process.env.OWNER_ADDRESS as Address) || (name === "local" ? payer.address : undefined);
  if (!owner) throw new Error("OWNER_ADDRESS is missing. Run `npm run setup -- --owner 0x...`.");
  const wallet = createWalletClient({ account: payer, chain: chain(), transport: http(rpcUrl()) });

  const deposit = parseEther(process.env.SENTRY_DEPOSIT || "0.05");
  const operatorGas = parseEther(name === "local" ? "1" : "0.005");
  const bait = parseEther(name === "local" ? "0.1" : "0.002");
  const reporterTopUp = name === "local" ? parseEther("1") : 0n;

  const balance = await pub.getBalance({ address: payer.address });
  const needed = deposit + operatorGas + bait + reporterTopUp + parseEther("0.005");
  console.log(`Chain ${name} · payer ${payer.address} · balance ${formatEther(balance)} tBNB`);
  if (balance < needed) {
    console.error(`Not enough test BNB. Need about ${formatEther(needed)} tBNB in ${payer.address}.`);
    console.error("Get free test BNB from https://www.bnbchain.org/en/testnet-faucet and try again.");
    process.exit(1);
  }

  // Limits: per payment 0.01, daily 0.03, health report must be < 10 minutes old.
  const perTx = parseEther(process.env.SENTRY_PER_TX || "0.01");
  const daily = parseEther(process.env.SENTRY_DAILY || "0.03");
  const maxAge = BigInt(process.env.SENTRY_MAX_REPORT_AGE || "600");

  console.log("Deploying SentryGuard…");
  const txHash = await wallet.deployContract({
    abi: GUARD_ABI,
    bytecode: GUARD_BYTECODE,
    args: [owner, operator.address, reporter.address, tripwire, perTx, daily, maxAge],
    value: deposit,
  });
  const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error("Deployment failed.");
  const guard = receipt.contractAddress;
  console.log(`  Guard ${guard}`);

  const send = async (to: Address, value: bigint, label: string) => {
    if (value === 0n) return;
    const h = await wallet.sendTransaction({ to, value });
    await pub.waitForTransactionReceipt({ hash: h });
    console.log(`  Sent ${formatEther(value)} tBNB → ${label}`);
  };
  await send(operator.address, operatorGas, "operator (laptop) for gas");
  await send(tripwire, bait, "tripwire (bait)");
  if (payer.address !== reporter.address) await send(reporter.address, reporterTopUp, "reporter (agent) for gas");

  const deployment = {
    chain: name,
    guard,
    owner,
    operator: operator.address,
    reporter: reporter.address,
    tripwire,
    txHash,
    deployedAt: new Date().toISOString(),
  };
  const file = deploymentFile(ROOT);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(deployment, null, 2) + "\n");
  console.log(`\nSaved ${path.relative(ROOT, file)}`);
  const link = explorerAddress(guard);
  if (link) console.log(`View on BscScan: ${link}`);
  console.log("\nNext: `npm run agent` (keep it running) and `npm run dev` for the dashboard.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
