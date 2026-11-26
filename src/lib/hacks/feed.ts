// Live hack intelligence. Sentry pulls DeFiLlama's public hacks dataset (free, no key) and keeps
// it fresh: refreshed every few hours, with a committed snapshot as an offline fallback.
// Retrieval ("similar real incidents") gives every decision context and evidence — it NEVER
// decides. The fixed rules decide, so a wrong or poisoned feed entry can't approve anything.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const FEED_URL = "https://api.llama.fi/hacks";
export const FEED_SOURCE = "DeFiLlama hacks dataset";
export const FEED_PAGE = "https://defillama.com/hacks";
const TTL_MS = 6 * 60 * 60_000;

export type Hack = {
  id: string;
  name: string;
  date: string; // YYYY-MM-DD
  amountUsd: number | null;
  chains: string[];
  classification: string;
  technique: string;
  targetType: string;
  description: string;
};

type Raw = { defillamaId?: string | number; name?: string; date?: number; amount?: number | null; chain?: string[]; classification?: string | null; technique?: string | null; targetType?: string | null; description?: string | null };

export function normalize(raw: Raw[]): Hack[] {
  return raw
    .filter((h) => h && h.name && h.date)
    .map((h) => ({
      id: String(h.defillamaId ?? `${h.name}-${h.date}`),
      name: String(h.name),
      date: new Date(Number(h.date) * 1000).toISOString().slice(0, 10),
      amountUsd: typeof h.amount === "number" ? h.amount : null,
      chains: Array.isArray(h.chain) ? h.chain.map(String) : [],
      classification: h.classification ?? "Unknown",
      technique: h.technique ?? "Unknown",
      targetType: h.targetType ?? "Unknown",
      description: (h.description ?? "").slice(0, 400),
    }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

// ---------------------------------------------------------------- loading + caching

export type Feed = { hacks: Hack[]; fetchedAt: string; live: boolean };

let memory: Feed | null = null;
const SNAPSHOT = path.join(process.cwd(), "data", "hack-feed-snapshot.json");
const cacheFile = () => path.join(process.env.SENTRY_STATE_DIR || path.join(process.cwd(), ".sentry"), "hack-feed.json");

function readJson(file: string): Feed | null {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Feed) : null;
  } catch {
    return null;
  }
}

/** Fresh feed: memory → disk cache → live API (every 6 h) → committed snapshot. Never throws. */
export async function getFeed(force = false): Promise<Feed> {
  const fresh = (f: Feed | null) => !!f && Date.now() - new Date(f.fetchedAt).getTime() < TTL_MS;
  if (!force && fresh(memory)) return memory!;
  const cached = readJson(cacheFile());
  if (!force && fresh(cached)) return (memory = cached!);
  try {
    const res = await fetch(FEED_URL, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const hacks = normalize((await res.json()) as Raw[]);
    if (hacks.length < 100) throw new Error("feed looks incomplete");
    memory = { hacks, fetchedAt: new Date().toISOString(), live: true };
    try {
      mkdirSync(path.dirname(cacheFile()), { recursive: true });
      writeFileSync(cacheFile(), JSON.stringify(memory));
    } catch {
      // read-only hosts (e.g. Vercel) keep the feed in memory only
    }
    return memory;
  } catch {
    const fallback = cached ?? readJson(SNAPSHOT);
    memory = fallback ? { ...fallback, live: false } : { hacks: [], fetchedAt: new Date(0).toISOString(), live: false };
    return memory;
  }
}

export function feedSummary(f: Feed) {
  return {
    source: FEED_SOURCE,
    page: FEED_PAGE,
    count: f.hacks.length,
    live: f.live,
    fetchedAt: f.fetchedAt,
    latest: f.hacks.slice(0, 6),
  };
}

// ---------------------------------------------------------------- retrieval

/** Which real-world attack techniques each Sentry rule corresponds to. */
export const RULE_TECHNIQUES: Record<string, string[]> = {
  MS_DELEGATECALL: ["Delegatecall Hijack", "Proxy Upgrade Hijack", "Signer Phishing", "Uninitialized Proxy", "Backdoor Contract", "Arbitrary External Call"],
  MS_HASH_MISMATCH: ["Signer Phishing", "Frontend Compromise", "Malware", "Supply Chain Attack", "CDN Compromise", "DNS Hijack"],
  MS_SAFE_ADMIN: ["Ownership Takeover", "Improper Access Control", "Admin Drain", "Signer Phishing"],
  MS_OWNERSHIP_TRANSFER: ["Ownership Takeover", "Proxy Upgrade Hijack", "Admin Drain", "Deployer Key Compromised", "Malicious Proposal"],
  MS_UNLIMITED_APPROVAL: ["Token Approval Abuse", "Phishing"],
  MS_APPROVAL_FOR_ALL: ["Token Approval Abuse", "Phishing"],
  MS_LOOKALIKE_RECIPIENT: ["Phishing", "Impersonation Scam"],
  MS_UNKNOWN_RECIPIENT: ["Phishing", "Impersonation Scam"],
  MS_OVER_LIMIT: ["Hot Wallet Key Compromised", "Admin Drain"],
  MS_DEVICE_UNHEALTHY: ["Malware", "Hot Wallet Key Compromised", "Private Key Compromised", "Key Leaked via Infrastructure", "Supply Chain Attack"],
};

/** Words in an incident's description that strengthen a match for each rule. */
const RULE_WORDS: Record<string, string[]> = {
  MS_DELEGATECALL: ["delegatecall", "multisig", "safe", "blind", "implementation", "upgrade"],
  MS_HASH_MISMATCH: ["blind", "multisig", "safe", "ui", "spoofed", "masked", "signers", "interface"],
  MS_SAFE_ADMIN: ["multisig", "owner", "signer", "threshold"],
  MS_OWNERSHIP_TRANSFER: ["ownership", "owner", "upgrade", "admin"],
  MS_UNLIMITED_APPROVAL: ["approval", "approve", "drainer"],
  MS_APPROVAL_FOR_ALL: ["approval", "nft", "drainer"],
  MS_LOOKALIKE_RECIPIENT: ["poisoning", "lookalike", "address"],
  MS_UNKNOWN_RECIPIENT: ["phishing", "address"],
  MS_DEVICE_UNHEALTHY: ["laptop", "malware", "device", "engineer", "employee", "hot wallet"],
};

export type Similar = Pick<Hack, "id" | "name" | "date" | "amountUsd" | "chains" | "technique" | "description"> & { score: number; why: string };

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);

/** Top real incidents most similar to a decision, from its rule ids (and optional free text). */
export function similarHacks(hacks: Hack[], rules: string[], opts: { text?: string; chain?: string; limit?: number } = {}): Similar[] {
  const techniques = new Map<string, string>();
  for (const r of rules) for (const t of RULE_TECHNIQUES[r] ?? []) if (!techniques.has(t)) techniques.set(t, r);
  const keywords = new Set([...rules.flatMap((r) => RULE_WORDS[r] ?? []), ...words(opts.text ?? "")]);
  if (!techniques.size && !keywords.size) return [];
  const now = Date.now();
  const scored = hacks.map((h) => {
    let score = 0;
    let why = "";
    if (techniques.has(h.technique)) {
      score += 3;
      why = `same technique: ${h.technique}`;
    }
    const desc = h.description.toLowerCase();
    const hits = [...keywords].filter((k) => desc.includes(k));
    score += Math.min(hits.length, 4) * 0.75;
    if (!why && hits.length) why = `mentions ${hits.slice(0, 3).join(", ")}`;
    if (opts.chain && h.chains.some((c) => c.toLowerCase() === opts.chain!.toLowerCase())) score += 0.5;
    const ageYears = (now - new Date(h.date).getTime()) / (365 * 24 * 3600_000);
    score += Math.max(0, 1 - ageYears / 4) * 0.75; // recent incidents first
    if (h.amountUsd && h.amountUsd > 10_000_000) score += 0.5;
    return { h, score, why };
  });
  return scored
    .filter((x) => x.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 3)
    .map(({ h, score, why }) => ({ id: h.id, name: h.name, date: h.date, amountUsd: h.amountUsd, chains: h.chains, technique: h.technique, description: h.description, score: Math.round(score * 10) / 10, why }));
}

/** Free-text search over the feed (for the MCP tool and the dashboard). */
export function searchHacks(hacks: Hack[], query: string, opts: { chain?: string; limit?: number } = {}): Hack[] {
  const q = words(query);
  const results = hacks
    .map((h) => {
      const hay = `${h.name} ${h.classification} ${h.technique} ${h.targetType} ${h.description}`.toLowerCase();
      const score = q.reduce((s, w) => s + (hay.includes(w) ? (h.technique.toLowerCase().includes(w) || h.name.toLowerCase().includes(w) ? 2 : 1) : 0), 0);
      return { h, score };
    })
    .filter((x) => x.score > 0 && (!opts.chain || x.h.chains.some((c) => c.toLowerCase() === opts.chain!.toLowerCase())))
    .sort((a, b) => b.score - a.score || (a.h.date < b.h.date ? 1 : -1));
  return results.slice(0, opts.limit ?? 10).map((x) => x.h);
}

export const usd = (n: number | null) => (n == null ? "unknown" : n >= 1e9 ? `$${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : `$${n}`);
