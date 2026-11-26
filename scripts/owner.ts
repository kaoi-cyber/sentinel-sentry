// Owner actions for the LOCAL rehearsal chain only (on BSC testnet the owner uses their own
// wallet in the dashboard). Uses ganache's first public test account.
//   npm run owner -- unfreeze | approve <id> | reject <id>
import { createWalletClient, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { chainName, GUARD_ABI, loadDeployment, localChain, publicClient, rpcUrl } from "../src/lib/chain/config";
import { loadEnv, ROOT } from "./env";

loadEnv();

async function main() {
  if (chainName() !== "local") throw new Error("On BSC testnet, use the owner wallet in the dashboard.");
  const d = loadDeployment(ROOT);
  if (!d) throw new Error("No deployment.");
  const account = mnemonicToAccount("myth like bonus scare over problem client lizard pioneer submit female collect", { addressIndex: 0 });
  const wallet = createWalletClient({ account, chain: localChain, transport: http(rpcUrl()) });
  const [cmd, id] = process.argv.slice(2);
  if (!["unfreeze", "approve", "reject"].includes(cmd)) throw new Error("Usage: npm run owner -- unfreeze | approve <id> | reject <id>");
  const args = cmd === "unfreeze" ? [] : [BigInt(id)];
  const hash = await wallet.writeContract({ address: d.guard, abi: GUARD_ABI, functionName: cmd, args } as never);
  await publicClient().waitForTransactionReceipt({ hash });
  console.log(`${cmd} done (${hash})`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message.split("\n")[0] : e);
  process.exit(1);
});
