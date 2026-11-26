// "Test your own transaction": Sentry checks ANY transaction a visitor or judge types in, with the
// exact same rules as the co-signer. Check-only: nothing is signed, proposed or sent.
import { isAddress, parseEther, type Address, type Hex } from "viem";
import { chain } from "../chain/config";
import { getFeed, similarHacks } from "../hacks/feed";
import { checkSafeTx, type HackPattern } from "./check";
import { safeTxHash, simpleTx } from "./safe";
import { SAFE_ABI, type MultisigDeployment } from "./server";
import { publicClient } from "../chain/config";

export type CustomInput = {
  to?: string;
  amount?: string; // in tBNB, e.g. "0.002"
  data?: string;
  operation?: string; // "call" | "delegatecall"
  shownTo?: string;
  shownAmount?: string;
  shownData?: string;
};

const HEX = /^0x([0-9a-fA-F]{2})*$/;

function parseAmount(v: string | undefined, label: string): bigint {
  const s = (v ?? "").trim() || "0";
  if (!/^\d+(\.\d{1,18})?$/.test(s)) throw new Error(`${label}: give an amount like 0.002`);
  return parseEther(s);
}

function parseData(v: string | undefined, label: string): Hex {
  const s = (v ?? "").trim() || "0x";
  if (!HEX.test(s)) throw new Error(`${label}: calldata must be hex starting with 0x`);
  if (s.length > 20_000) throw new Error(`${label}: calldata is too long for the demo`);
  return s as Hex;
}

export async function checkCustom(ms: MultisigDeployment, input: CustomInput, opts: { deviceHealthy: boolean; patterns: HackPattern[] }) {
  const to = (input.to ?? "").trim();
  if (!isAddress(to, { strict: false })) throw new Error("Target: give a valid 0x address (40 hex characters)");
  const nonce = (await publicClient()
    .readContract({ address: ms.safe, abi: SAFE_ABI, functionName: "nonce" } as never)
    .catch(() => 0n)) as bigint;
  const tx = simpleTx(to.toLowerCase() as Address, parseAmount(input.amount, "Amount"), parseData(input.data, "Data"), nonce, input.operation === "delegatecall" ? 1 : 0);

  let shownHash: Hex | undefined;
  const shownTo = (input.shownTo ?? "").trim();
  if (shownTo) {
    if (!isAddress(shownTo, { strict: false })) throw new Error("Shown target: give a valid 0x address");
    const shown = simpleTx(shownTo.toLowerCase() as Address, parseAmount(input.shownAmount, "Shown amount"), parseData(input.shownData, "Shown data"), nonce);
    shownHash = safeTxHash(chain().id, ms.safe, shown);
  }

  const result = checkSafeTx({
    chainId: chain().id,
    safe: ms.safe,
    tx,
    shownHash,
    contacts: ms.contacts,
    perTxLimit: BigInt(ms.perTxLimit),
    delegateAllowed: [ms.multiSend],
    deviceHealthy: opts.deviceHealthy,
    patterns: opts.patterns,
  });
  const similar = similarHacks((await getFeed()).hacks, result.findings.map((f) => f.rule), { chain: "BSC" });
  return { ...result, similar, checkOnly: true as const };
}
