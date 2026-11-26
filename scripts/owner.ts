// Owner actions for the LOCAL rehearsal chain only (on BSC testnet the owner uses their own
// wallet in the dashboard). Uses ganache's first public test account.
//   npm run owner -- unfreeze | approve <id> | reject <id> | approve-rule <rule-id> | approve-hack <hack-id>
import { createWalletClient, http } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { chainName, GUARD_ABI, loadDeployment, localChain, publicClient, rpcUrl } from "../src/lib/chain/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { approvalMessage, type LearningStore } from "../src/lib/sentry/learning";
import { approvable, patternApprovalMessage } from "../src/lib/multisig/learnedPatterns";
import { loadMultisig, readIncidents, writeIncidents } from "../src/lib/multisig/server";
import { LEARN_FILE, loadEnv, ROOT, STATE_DIR } from "./env";

loadEnv();

async function main() {
  if (chainName() !== "local") throw new Error("On BSC testnet, use the owner wallet in the dashboard.");
  const d = loadDeployment(ROOT);
  if (!d) throw new Error("No deployment.");
  const account = mnemonicToAccount("myth like bonus scare over problem client lizard pioneer submit female collect", { addressIndex: 0 });
  const wallet = createWalletClient({ account, chain: localChain, transport: http(rpcUrl()) });
  const [cmd, id] = process.argv.slice(2);
  if (cmd === "approve-hack") {
    const ms = loadMultisig(ROOT);
    if (!ms) throw new Error("No multisig deployment.");
    const incidents = readIncidents(STATE_DIR);
    const i = incidents.find((x) => x.id === id && x.status === "candidate");
    if (!i) throw new Error(`No candidate hack pattern ${id}.`);
    if (!approvable(i)) throw new Error("This pattern failed its automatic test, so it can't be approved.");
    i.signature = await account.signMessage({ message: patternApprovalMessage(i, ms.guard) });
    i.status = "approved";
    i.decidedAt = new Date().toISOString();
    writeIncidents(STATE_DIR, incidents);
    return console.log(`Hack pattern ${id} approved and signed by the owner.`);
  }
  if (cmd === "approve-rule") {
    if (!existsSync(LEARN_FILE)) throw new Error("No learning file yet.");
    const store = JSON.parse(readFileSync(LEARN_FILE, "utf8")) as LearningStore;
    const rule = store.rules.find((r) => r.id === id && r.status === "candidate");
    if (!rule) throw new Error(`No candidate rule ${id}.`);
    rule.signature = await account.signMessage({ message: approvalMessage(rule, d.guard) });
    rule.status = "approved";
    rule.decidedAt = new Date().toISOString();
    writeFileSync(LEARN_FILE, JSON.stringify(store, null, 2));
    return console.log(`Rule ${id} approved and signed by the owner.`);
  }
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
