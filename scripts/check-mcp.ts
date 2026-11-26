// End-to-end check of the MCP server: starts it over stdio like an AI client would, lists the
// tools and calls each one. Run: npm run check:mcp
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

let failures = 0;
const check = (name: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
};
const text = (r: unknown) => ((r as { content: { text: string }[] }).content[0]?.text ?? "");

async function main() {
  const transport = new StdioClientTransport({ command: "npx", args: ["tsx", path.join(__dirname, "mcp-server.ts")], stderr: "ignore" });
  const client = new Client({ name: "sentry-check", version: "1.0.0" });
  await client.connect(transport);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  check("exposes 4 tools", JSON.stringify(names) === JSON.stringify(["check_safe_transaction", "latest_hacks", "search_hacks", "sentry_status"]), names.join(", "));
  check("all tools are read-only", tools.every((t) => t.annotations?.readOnlyHint === true));

  const status = text(await client.callTool({ name: "sentry_status", arguments: {} }));
  check("sentry_status names the Safe", /Sentry protects Safe 0x/.test(status));

  const bybit = text(
    await client.callTool({
      name: "check_safe_transaction",
      arguments: { to: "0x00000000000000000000000000000000000bad01", operation: "delegatecall", data: "0xa9059cbb00000000000000000000000000000000000000000000000000000000000bad010000000000000000000000000000000000000000000000000000000000000000" },
    }),
  );
  check("Bybit-style delegatecall → REFUSE, cites Bybit", /would REFUSE/.test(bybit) && /Bybit/.test(bybit));

  const lookalike = text(
    await client.callTool({
      name: "check_safe_transaction",
      arguments: { to: "0x0000000000000000000000000000000000000001", value_wei: "1000", shown_to: "0x0000000000000000000000000000000000000002", shown_value_wei: "1000" },
    }),
  );
  check("screen showed a different transaction → REFUSE (hash mismatch)", /would REFUSE/.test(lookalike) && /MS_HASH_MISMATCH/.test(lookalike));

  const search = text(await client.callTool({ name: "search_hacks", arguments: { query: "signer phishing safe", limit: 5 } }));
  check("search_hacks finds Bybit", /Bybit/.test(search));

  const latest = text(await client.callTool({ name: "latest_hacks", arguments: { chain: "BSC", limit: 3 } }));
  check("latest_hacks returns BSC incidents", /"BSC"/.test(latest));

  await client.close();
  console.log(failures ? `\n${failures} check(s) FAILED` : "\nAll MCP checks PASS");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
