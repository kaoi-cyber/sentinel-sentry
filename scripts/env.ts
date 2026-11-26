// Loads .env.local into process.env for the Node scripts (Next.js does this itself).
// Values already set in the shell win, so `SENTRY_CHAIN=local npm run agent` works.
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const ROOT = path.join(__dirname, "..");
// SENTRY_ENV_FILE / SENTRY_STATE_DIR let a rehearsal on the local chain use its own files.
export const ENV_FILE = process.env.SENTRY_ENV_FILE || path.join(ROOT, ".env.local");
export const STATE_DIR = process.env.SENTRY_STATE_DIR || path.join(ROOT, ".sentry");
export const STATE_FILE = path.join(STATE_DIR, "state.json");
export const RESOLVE_FILE = path.join(STATE_DIR, "resolve.json");
export const LEARN_FILE = path.join(STATE_DIR, "learning.json");

/** Where the bait "hot wallet backup" is planted. It holds the tripwire wallet's testnet key. */
export const BAIT_FILE = process.env.SENTRY_BAIT_FILE || path.join(os.homedir(), ".sentry-demo", "hot-wallet-backup.env");

export function loadEnv() {
  if (!existsSync(ENV_FILE)) return;
  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, key, raw] = m;
    if (process.env[key] === undefined) process.env[key] = raw.replace(/^["']|["']$/g, "");
  }
}
