"use client";

// The OWNER's second device signs in the browser with their own wallet (MetaMask, Trust,
// Binance Web3 Wallet…). The app never sees that wallet's key.
import { createPublicClient, createWalletClient, custom, type Address, type EIP1193Provider } from "viem";
import { bscTestnet } from "viem/chains";
import artifact from "../chain/guard-artifact.json";

const ABI = artifact.abi;

function provider(): EIP1193Provider {
  const w = window as unknown as { ethereum?: EIP1193Provider };
  if (!w.ethereum) throw new Error("No wallet found. Open this page in a browser with MetaMask (or another wallet) installed.");
  return w.ethereum;
}

export async function connectOwner(): Promise<Address> {
  const wallet = createWalletClient({ chain: bscTestnet, transport: custom(provider()) });
  const [account] = await wallet.requestAddresses();
  if ((await wallet.getChainId()) !== bscTestnet.id) {
    try {
      await wallet.switchChain({ id: bscTestnet.id });
    } catch {
      await wallet.addChain({ chain: bscTestnet });
      await wallet.switchChain({ id: bscTestnet.id });
    }
  }
  return account;
}

export async function ownerAction(guard: Address, account: Address, functionName: "approve" | "reject" | "unfreeze", args: unknown[] = []) {
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(provider()) });
  const pub = createPublicClient({ chain: bscTestnet, transport: custom(provider()), pollingInterval: 1_000 });
  await pub.simulateContract({ address: guard, abi: ABI, functionName, args, account } as never);
  const hash = await wallet.writeContract({ address: guard, abi: ABI, functionName, args, account, chain: bscTestnet } as never);
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("The transaction failed.");
  return hash;
}

export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/user (rejected|denied)|4001/i.test(msg)) return "You cancelled it in your wallet.";
  if (/NotOwner/.test(msg)) return "This wallet is not the guard's owner (second device).";
  if (/IsFrozen/.test(msg)) return "Unfreeze the guard first.";
  if (/insufficient funds/i.test(msg)) return "Your wallet needs a little test BNB for gas.";
  return (e as { shortMessage?: string }).shortMessage ?? msg.split("\n")[0];
}

/** The owner signs the exact approval text (no gas, no transaction). */
export async function signApproval(account: Address, message: string): Promise<`0x${string}`> {
  const wallet = createWalletClient({ account, chain: bscTestnet, transport: custom(provider()) });
  return wallet.signMessage({ account, message });
}
