// Refreshes the hack feed from DeFiLlama and updates the committed offline snapshot
// (data/hack-feed-snapshot.json), so the demo still works if the API is unreachable.
// Run: npm run hacks:sync   (the agent and the website also refresh it on their own every 6 h)
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FEED_SOURCE, getFeed, usd } from "../src/lib/hacks/feed";
import { ROOT } from "./env";

async function main() {
  const feed = await getFeed(true);
  if (!feed.live) {
    console.error("Could not reach the live feed; snapshot left unchanged.");
    process.exit(1);
  }
  const out = path.join(ROOT, "data", "hack-feed-snapshot.json");
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ ...feed, live: false, source: FEED_SOURCE }) + "\n");
  console.log(`${FEED_SOURCE}: ${feed.hacks.length} incidents saved to data/hack-feed-snapshot.json`);
  for (const h of feed.hacks.slice(0, 5)) console.log(`  ${h.date}  ${h.name.padEnd(28)} ${usd(h.amountUsd).padStart(8)}  ${h.technique} (${h.chains.join(", ")})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
