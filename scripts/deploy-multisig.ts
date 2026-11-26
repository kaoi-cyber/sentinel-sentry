// Deploys a real Safe multisig (official Safe v1.4.1 contracts, unmodified) with the
// Sentinel Sentry agent attached as its guard:
//   - Safe singleton, proxy factory and MultiSendCallOnly
//   - a 2-of-3 Safe owned by three throwaway TESTNET signer keys (they stand in for three
//     team members' laptops; keys go to .env.local as SAFE_OWNER_KEYS, never printed)
//   - SentrySafeGuard with the Sentry agent (reporter wallet) as the sentinel
//   - Safe.setGuard(guard), signed by two owners
// Run after `npm run deploy`:  npm run deploy:multisig
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createWalletClient, encodeFunctionData, formatEther, http, parseEther, parseEventLogs, type Address, type Hex } from "viem";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { chain, chainName, explorerAddress, publicClient, rpcUrl } from "../src/lib/chain/config";
import { ABI } from "../src/lib/multisig/incidents";
import { simpleTx } from "../src/lib/multisig/safe";
import artifacts from "../src/lib/multisig/safe-artifacts.json";
import guardArtifact from "../src/lib/multisig/safe-guard-artifact.json";
import { executeSafeTx, multisigFile, ownerAccounts, SAFE_ABI, signSafeTx } from "../src/lib/multisig/server";
import { ENV_FILE, loadEnv, ROOT } from "./env";

loadEnv();
const LOCAL_MNEMONIC = "myth like bonus scare over problem client lizard pioneer submit female collect";

async function main() {
  const name = chainName();
  const local = name === "local";
  const pub = publicClient();

  if (!process.env.SAFE_OWNER_KEYS) {
    const keys = [generatePrivateKey(), generatePrivateKey(), generatePrivateKey()];
    const env = readFileSync(ENV_FILE, "utf8");
    appendFileSync(ENV_FILE, `${env.endsWith("\n") ? "" : "\n"}# Three throwaway TESTNET Safe signer keys (stand-ins for three team laptops)\nSAFE_OWNER_KEYS=${keys.join(",")}\n`);
    process.env.SAFE_OWNER_KEYS = keys.join(",");
    console.log("Created 3 testnet Safe signer keys in .env.local");
  }
  const owners = ownerAccounts();
  const reporter = privateKeyToAccount(process.env.REPORTER_KEY as Hex);
  const payer = local ? mnemonicToAccount(LOCAL_MNEMONIC, { addressIndex: 0 }) : reporter;
  const wallet = createWalletClient({ account: payer, chain: chain(), transport: http(rpcUrl()) });
  const treasuryOwner = (process.env.OWNER_ADDRESS as Address) || payer.address;
  const contacts: Address[] = [treasuryOwner, local ? mnemonicToAccount(LOCAL_MNEMONIC, { addressIndex: 9 }).address : privateKeyToAccount(generatePrivateKey()).address];

  const fundSafe = parseEther(process.env.SENTRY_SAFE_FUND || (local ? "1" : "0.01"));
  const fundSigner = parseEther(local ? "1" : "0.003");
  const balance = await pub.getBalance({ address: payer.address });
  console.log(`Chain ${name} · payer ${payer.address} · balance ${formatEther(balance)} tBNB`);
  if (balance < fundSafe + fundSigner + parseEther("0.01")) {
    console.error(`Not enough test BNB in ${payer.address} — about ${formatEther(fundSafe + fundSigner + parseEther("0.01"))} tBNB needed.`);
    process.exit(1);
  }

  const deploy = async (label: string, abi: unknown, bytecode: string, args: unknown[] = []) => {
    const hash = await wallet.deployContract({ abi: abi as never, bytecode: bytecode as Hex, args: args as never });
    const r = await pub.waitForTransactionReceipt({ hash });
    if (!r.contractAddress) throw new Error(`${label} deployment failed`);
    console.log(`  ${label.padEnd(18)} ${r.contractAddress}`);
    return r.contractAddress;
  };

  console.log("Deploying official Safe v1.4.1 contracts…");
  const singleton = await deploy("Safe singleton", artifacts.Safe.abi, artifacts.Safe.bytecode);
  const factory = await deploy("Proxy factory", artifacts.SafeProxyFactory.abi, artifacts.SafeProxyFactory.bytecode);
  const multiSend = await deploy("MultiSendCallOnly", artifacts.MultiSendCallOnly.abi, artifacts.MultiSendCallOnly.bytecode);

  const ZERO = "0x0000000000000000000000000000000000000000";
  const initializer = encodeFunctionData({ abi: SAFE_ABI, functionName: "setup", args: [owners.map((o) => o.address), 2n, ZERO, "0x", ZERO, ZERO, 0n, ZERO] } as never);
  const createHash = await wallet.writeContract({
    address: factory,
    abi: artifacts.SafeProxyFactory.abi,
    functionName: "createProxyWithNonce",
    args: [singleton, initializer, BigInt(Date.now())],
  } as never);
  const createReceipt = await pub.waitForTransactionReceipt({ hash: createHash });
  const created = parseEventLogs({ abi: artifacts.SafeProxyFactory.abi, logs: createReceipt.logs }) as unknown as { eventName: string; args: { proxy: Address } }[];
  const safe = created.find((e) => e.eventName === "ProxyCreation")!.args.proxy;
  console.log(`  ${"Safe (2-of-3)".padEnd(18)} ${safe}`);

  for (const [to, value, label] of [
    [safe, fundSafe, "Safe treasury"],
    [owners[0].address, fundSigner, "signer 1 (pays gas to execute)"],
  ] as const) {
    const h = await wallet.sendTransaction({ to, value });
    await pub.waitForTransactionReceipt({ hash: h });
    console.log(`  Sent ${formatEther(value)} tBNB → ${label}`);
  }

  const overrideDelay = Number(process.env.SENTRY_OVERRIDE_DELAY || (local ? 60 : 600));
  const guard = await deploy("SentrySafeGuard", guardArtifact.abi, guardArtifact.bytecode, [reporter.address, BigInt(overrideDelay), [multiSend]]);

  // Attach the guard: a normal Safe transaction signed by 2 of the 3 owners.
  const chainId = chain().id;
  const nonce = (await pub.readContract({ address: safe, abi: SAFE_ABI, functionName: "nonce" } as never)) as bigint;
  const tx = simpleTx(safe, 0n, encodeFunctionData({ abi: ABI, functionName: "setGuard", args: [guard] }), nonce);
  const sigs = await signSafeTx(owners.slice(0, 2), chainId, safe, tx);
  const r = await executeSafeTx(payer, safe, tx, sigs);
  if (!r.ok) throw new Error(`setGuard failed: ${r.reason}`);
  console.log("  Guard attached: every Safe transaction now needs Sentry's approval.");

  const deployment = {
    chain: name,
    safe,
    guard,
    singleton,
    factory,
    multiSend,
    owners: owners.map((o) => o.address),
    threshold: 2,
    sentinel: reporter.address,
    contacts,
    perTxLimit: parseEther(process.env.SENTRY_SAFE_PER_TX || "0.01").toString(),
    overrideDelay,
    deployedAt: new Date().toISOString(),
  };
  writeFileSync(multisigFile(ROOT), JSON.stringify(deployment, null, 2) + "\n");
  console.log(`\nSaved ${path.relative(ROOT, multisigFile(ROOT))}`);
  const link = explorerAddress(safe);
  if (link) console.log(`Safe on BscScan: ${link}`);
  console.log("Restart `npm run agent` so it starts co-signing, then open /multisig.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message.split("\n")[0] : e);
  process.exit(1);
});
