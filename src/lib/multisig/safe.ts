// Safe (v1.4.1) transaction helpers. Sentry computes the transaction hash ITSELF from the raw
// fields, so it never relies on what a (possibly compromised) signer's screen claims.
import { hashTypedData, type Address, type Hex } from "viem";

export type SafeTx = {
  to: Address;
  value: bigint;
  data: Hex;
  /** 0 = call, 1 = delegatecall */
  operation: 0 | 1;
  safeTxGas: bigint;
  baseGas: bigint;
  gasPrice: bigint;
  gasToken: Address;
  refundReceiver: Address;
  nonce: bigint;
};

export const ZERO: Address = "0x0000000000000000000000000000000000000000";

export const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

export function safeTypedData(chainId: number, safe: Address, tx: SafeTx) {
  return {
    domain: { chainId, verifyingContract: safe },
    types: SAFE_TX_TYPES,
    primaryType: "SafeTx" as const,
    message: tx,
  };
}

/** The EIP-712 hash every Safe owner signs and the Safe checks. */
export function safeTxHash(chainId: number, safe: Address, tx: SafeTx): Hex {
  return hashTypedData(safeTypedData(chainId, safe, tx));
}

export function simpleTx(to: Address, value: bigint, data: Hex, nonce: bigint, operation: 0 | 1 = 0): SafeTx {
  return { to, value, data, operation, safeTxGas: 0n, baseGas: 0n, gasPrice: 0n, gasToken: ZERO, refundReceiver: ZERO, nonce };
}

/** JSON-safe form (bigints as strings) for files and API responses. */
export type SafeTxJson = Omit<SafeTx, "value" | "safeTxGas" | "baseGas" | "gasPrice" | "nonce"> & {
  value: string;
  safeTxGas: string;
  baseGas: string;
  gasPrice: string;
  nonce: string;
};

export const toJson = (t: SafeTx): SafeTxJson => ({
  ...t,
  value: t.value.toString(),
  safeTxGas: t.safeTxGas.toString(),
  baseGas: t.baseGas.toString(),
  gasPrice: t.gasPrice.toString(),
  nonce: t.nonce.toString(),
});

export const fromJson = (t: SafeTxJson): SafeTx => ({
  ...t,
  value: BigInt(t.value),
  safeTxGas: BigInt(t.safeTxGas),
  baseGas: BigInt(t.baseGas),
  gasPrice: BigInt(t.gasPrice),
  nonce: BigInt(t.nonce),
});
