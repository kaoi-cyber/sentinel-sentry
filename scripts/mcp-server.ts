// Sentry as an MCP server, so any AI agent or assistant (Claude, Cursor, agent frameworks) can ask
// Sentry before it signs anything, and can query Sentry's live hack database.
//
// Tools (all READ-ONLY — they advise; only the Sentry agent holding the guard key approves on-chain):
//   check_safe_transaction  verdict + reasons + matching incidents for a proposed Safe transaction
//   search_hacks            search the live hack feed (DeFiLlama) by words, technique or chain
//   latest_hacks            the newest incidents, optionally for one chain (e.g. BSC)
//   sentry_status           the protected Safe, its Sentry guard and signer-laptop health
//
// Run it:   npm run mcp        (stdio transport)
// Claude Code:  claude mcp add sentry -- npx tsx /path/to/sentinel-sentry/scripts/mcp-server.ts
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import type { Address, Hex } from "viem";
import { chain, chainName, explorerAddress, loadDeployment, publicClient } from "../src/lib/chain/config";
import { feedSummary, FEED_SOURCE, getFeed, searchHacks, similarHacks, usd } from "../src/lib/hacks/feed";
import { checkSafeTx } from "../src/lib/multisig/check";
import { INCIDENTS } from "../src/lib/multisig/incidents";
import { safeTxHash, simpleTx } from "../src/lib/multisig/safe";
import { activePatterns, loadMultisig, SAFE_ABI } from "../src/lib/multisig/server";
import { loadEnv, ROOT, STATE_DIR } from "./env";

// MCP clients may start us from any folder; everything below is relative to the project.
process.chdir(ROOT);
loadEnv();

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HEX = /^0x([0-9a-fA-F]{2})*$/;

function laptopHealth(): { known: boolean; healthy: boolean; openAlerts: number } {
  const file = path.join(STATE_DIR, "state.json");
  if (!existsSync(file)) return { known: false, healthy: true, openAlerts: 0 };
  try {
    const st = JSON.parse(readFileSync(file, "utf8")) as { healthy: boolean; agent: { lastTick: string }; findings: { resolved?: boolean; severity: string }[] };
    const fresh = Date.now() - new Date(st.agent.lastTick).getTime() < 60_000;
    return { known: fresh, healthy: fresh ? st.healthy : true, openAlerts: st.findings.filter((f) => !f.resolved && f.severity !== "medium").length };
  } catch {
    return { known: false, healthy: true, openAlerts: 0 };
  }
}

const json = (data: unknown, text: string) => ({ content: [{ type: "text" as const, text: `${text}\n\n${JSON.stringify(data, null, 2)}` }] });

const server = new McpServer({ name: "sentry", version: "1.0.0" });

server.registerTool(
  "check_safe_transaction",
  {
    title: "Check a Safe transaction with Sentry",
    description:
      "Ask Sentry whether a proposed Safe multisig transaction should be signed. Sentry decodes the raw transaction, recomputes its hash, checks it for security problems (hidden delegatecall, swapped payload, Safe admin changes, ownership transfers, unlimited approvals, look-alike recipients, signer-laptop health, owner-approved learned hack patterns; new recipients and unusually large amounts are warnings, not blocks) and returns a verdict with reasons and matching real incidents. Read-only: it never signs or sends anything. If what the user was SHOWN differs from the raw transaction, pass the shown_* fields too, so Sentry can detect a swapped payload.",
    inputSchema: {
      to: z.string().regex(ADDRESS).describe("Target address of the Safe transaction"),
      value_wei: z.string().regex(/^\d+$/).optional().describe("Native value in wei (default 0)"),
      data: z.string().regex(HEX).optional().describe("Calldata hex (default 0x)"),
      operation: z.enum(["call", "delegatecall"]).optional().describe("Safe operation (default call)"),
      shown_to: z.string().regex(ADDRESS).optional().describe("Target the signer's screen showed, if different"),
      shown_value_wei: z.string().regex(/^\d+$/).optional(),
      shown_data: z.string().regex(HEX).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async (args) => {
    const ms = loadMultisig(ROOT);
    const treasury = loadDeployment(ROOT);
    if (!ms || !treasury) return json({ error: "No Safe deployment found" }, "Sentry has no Safe deployment configured on this machine.");
    const nonce = (await publicClient()
      .readContract({ address: ms.safe, abi: SAFE_ABI, functionName: "nonce" } as never)
      .catch(() => 0n)) as bigint;
    const tx = simpleTx(args.to as Address, BigInt(args.value_wei ?? "0"), (args.data ?? "0x") as Hex, nonce, args.operation === "delegatecall" ? 1 : 0);
    const shown = args.shown_to ? simpleTx(args.shown_to as Address, BigInt(args.shown_value_wei ?? "0"), (args.shown_data ?? "0x") as Hex, nonce) : undefined;
    const { patterns } = await activePatterns(STATE_DIR, ms.guard, treasury.owner);
    const health = laptopHealth();
    const result = checkSafeTx({
      chainId: chain().id,
      safe: ms.safe,
      tx,
      shownHash: shown ? safeTxHash(chain().id, ms.safe, shown) : undefined,
      contacts: ms.contacts,
      perTxLimit: BigInt(ms.perTxLimit),
      delegateAllowed: [ms.multiSend],
      deviceHealthy: health.healthy,
      patterns,
    });
    const feed = await getFeed();
    const similar = similarHacks(feed.hacks, result.findings.map((f) => f.rule), { chain: "BSC" });
    const named = [...new Set(result.findings.flatMap((f) => f.incidents))].map((id) => INCIDENTS.find((i) => i.id === id)?.name ?? id);
    const headline =
      result.verdict === "approve"
        ? `Sentry would CO-SIGN: ${result.summary}`
        : `Sentry would REFUSE: ${result.summary}\nReasons:\n${result.findings.map((f) => `- [${f.severity}] ${f.title}`).join("\n")}${named.length ? `\nSame pattern as: ${named.join(", ")}` : ""}`;
    return json(
      {
        verdict: result.verdict,
        safe_tx_hash: result.safeTxHash,
        decoded: result.summary,
        findings: result.findings.map(({ rule, severity, title, explanation, incidents }) => ({ rule, severity, title, explanation, incidents })),
        similar_real_incidents: similar.map((h) => ({ name: h.name, date: h.date, loss: usd(h.amountUsd), technique: h.technique })),
        signer_laptop: health,
        note: "Advisory only. On-chain, the Safe's SentrySafeGuard enforces Sentry's decision.",
      },
      headline,
    );
  },
);

server.registerTool(
  "search_hacks",
  {
    title: "Search the live hack database",
    description: `Search Sentry's live hack feed (${FEED_SOURCE}, refreshed every 6 hours) by words such as a protocol name, technique ("signer phishing", "delegatecall", "private key") or category. Optionally filter by chain (e.g. "BSC").`,
    inputSchema: {
      query: z.string().min(2).describe("What to look for"),
      chain: z.string().optional().describe('Chain name as in the feed, e.g. "BSC", "Ethereum"'),
      limit: z.number().int().min(1).max(25).optional(),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ query, chain: ch, limit }) => {
    const feed = await getFeed();
    const hits = searchHacks(feed.hacks, query, { chain: ch, limit: limit ?? 8 });
    return json(hits, `${hits.length} incident(s) for "${query}"${ch ? ` on ${ch}` : ""} — ${FEED_SOURCE}, ${feed.live ? "live" : "offline snapshot"}.`);
  },
);

server.registerTool(
  "latest_hacks",
  {
    title: "Latest hacks",
    description: `The newest incidents in Sentry's live hack feed (${FEED_SOURCE}), optionally for one chain.`,
    inputSchema: { chain: z.string().optional(), limit: z.number().int().min(1).max(25).optional() },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  async ({ chain: ch, limit }) => {
    const feed = await getFeed();
    const list = feed.hacks.filter((h) => !ch || h.chains.some((c) => c.toLowerCase() === ch.toLowerCase())).slice(0, limit ?? 10);
    return json(
      list.map((h) => ({ name: h.name, date: h.date, loss: usd(h.amountUsd), chains: h.chains, technique: h.technique, description: h.description })),
      `Latest ${list.length} incident(s)${ch ? ` on ${ch}` : ""} (${feed.hacks.length} in the feed).`,
    );
  },
);

server.registerTool(
  "sentry_status",
  {
    title: "Sentry status",
    description: "Which Safe Sentry protects, its on-chain guard, signer-laptop health and hack-feed freshness.",
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async () => {
    const ms = loadMultisig(ROOT);
    const feed = feedSummary(await getFeed());
    const data = {
      chain: chainName(),
      safe: ms ? { address: ms.safe, explorer: explorerAddress(ms.safe), threshold: `${ms.threshold}-of-${ms.owners.length}` } : null,
      guard: ms ? { address: ms.guard, explorer: explorerAddress(ms.guard) } : null,
      signer_laptop: laptopHealth(),
      hack_feed: { source: feed.source, incidents: feed.count, live: feed.live, fetched_at: feed.fetchedAt, latest: feed.latest[0]?.name },
    };
    return json(data, ms ? `Sentry protects Safe ${ms.safe} on ${chainName()}.` : "No Safe deployment found.");
  },
);

server
  .connect(new StdioServerTransport())
  .then(() => console.error("Sentry MCP server running on stdio"))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
