// Compiles contracts/SentryGuard.sol into src/lib/chain/guard-artifact.json (ABI + bytecode).
// Run: `npm run compile:contract`
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
// solc ships without types.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const solc = require("solc");

const root = path.join(__dirname, "..");
const file = "SentryGuard.sol";
const source = readFileSync(path.join(root, "contracts", file), "utf8");

const input = {
  language: "Solidity",
  sources: { [file]: { content: source } },
  settings: {
    // "paris" avoids newer opcodes, so the bytecode runs on any EVM chain.
    evmVersion: "paris",
    optimizer: { enabled: true, runs: 200 },
    outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));
const errors = (output.errors ?? []).filter((e: { severity: string }) => e.severity === "error");
for (const e of output.errors ?? []) console.log(e.formattedMessage);
if (errors.length) process.exit(1);

const contract = output.contracts[file].SentryGuard;
const artifact = {
  contractName: "SentryGuard",
  compiler: solc.version(),
  evmVersion: input.settings.evmVersion,
  abi: contract.abi,
  bytecode: "0x" + contract.evm.bytecode.object,
};
const outDir = path.join(root, "src/lib/chain");
mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, "guard-artifact.json");
writeFileSync(out, JSON.stringify(artifact, null, 2) + "\n");
console.log(`Compiled with solc ${artifact.compiler} → ${path.relative(root, out)} (${(artifact.bytecode.length - 2) / 2} bytes)`);
