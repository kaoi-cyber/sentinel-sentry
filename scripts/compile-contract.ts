// Compiles the contracts into ABI + bytecode JSON files the app uses:
//   contracts/SentryGuard.sol      → src/lib/chain/guard-artifact.json
//   contracts/SentrySafeGuard.sol  → src/lib/multisig/safe-guard-artifact.json
// Run: `npm run compile:contract`
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
// solc ships without types.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const solc = require("solc");

const root = path.join(__dirname, "..");
function compile(file: string, name: string, outFile: string, viaIR = false) {
  const source = readFileSync(path.join(root, "contracts", file), "utf8");
  const input = {
    language: "Solidity",
    sources: { [file]: { content: source } },
    settings: {
      // "paris" avoids newer opcodes, so the bytecode runs on any EVM chain.
      evmVersion: "paris",
      optimizer: { enabled: true, runs: 200 },
      // The Safe guard interface has 11 inputs; the IR pipeline avoids "stack too deep".
      ...(viaIR ? { viaIR: true } : {}),
      outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
    },
  };
  const output = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = (output.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
  for (const e of output.errors ?? []) console.log(e.formattedMessage);
  if (errors.length) process.exit(1);
  const contract = output.contracts[file][name];
  const artifact = { contractName: name, compiler: solc.version(), evmVersion: "paris", abi: contract.abi, bytecode: "0x" + contract.evm.bytecode.object };
  const out = path.join(root, outFile);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(artifact, null, 2) + "\n");
  console.log(`Compiled ${name} with solc ${artifact.compiler} → ${outFile} (${(artifact.bytecode.length - 2) / 2} bytes)`);
}

compile("SentryGuard.sol", "SentryGuard", "src/lib/chain/guard-artifact.json");
compile("SentrySafeGuard.sol", "SentrySafeGuard", "src/lib/multisig/safe-guard-artifact.json", true);
