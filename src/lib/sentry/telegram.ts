// Phone alerts through the team's own Telegram bot. The laptop might be the compromised
// device, so alerts must also reach a DIFFERENT device: the owner's phone.
// Setup: create a bot with @BotFather, put TELEGRAM_BOT_TOKEN in .env.local, message the
// bot once, then run `npm run telegram:setup` to save TELEGRAM_CHAT_ID.
import type { Finding } from "./rules";

const api = () => process.env.TELEGRAM_API_BASE || "https://api.telegram.org";

export function telegramConfigured(): boolean {
  return !!process.env.TELEGRAM_BOT_TOKEN && !!process.env.TELEGRAM_CHAT_ID;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const ICON = { critical: "🚨", high: "⚠️", medium: "🔔" } as const;

/** Alert text (Telegram HTML). Only what the dashboard already shows: rule, evidence, explanation. */
export function alertMessage(f: Finding, hostname: string): string {
  const evidence = Object.entries(f.evidence)
    .map(([k, v]) => `${esc(k)}: <code>${esc(v.length > 70 ? `${v.slice(0, 30)}…${v.slice(-30)}` : v)}</code>`)
    .join("\n");
  return [
    `${ICON[f.severity]} <b>${esc(f.severity.toUpperCase())}: ${esc(f.title)}</b>`,
    `Laptop: <code>${esc(hostname)}</code>`,
    "",
    esc(f.explanation),
    "",
    evidence,
    "",
    f.severity === "medium" ? "Warning only: the guard stays open." : "Sentry is freezing the treasury guard now.",
  ].join("\n");
}

export function frozenMessage(f: Finding, secondsAfterDetection: number, explorer: string | null): string {
  return [
    `🔒 <b>Treasury guard FROZEN</b> ${secondsAfterDetection.toFixed(1)} s after detection`,
    `Reason: ${esc(f.title)}`,
    explorer ? `On-chain proof: ${esc(explorer)}` : "",
    "",
    "Only your owner wallet can unfreeze it.",
  ]
    .filter((l, i, a) => l !== "" || a[i - 1] !== "")
    .join("\n");
}

export function healthyMessage(hostname: string): string {
  return `✅ <b>Laptop healthy again</b>\n<code>${esc(hostname)}</code> was reviewed and re-checked. If the guard is still frozen, unfreeze it from your owner wallet.`;
}

export async function sendTelegram(html: string): Promise<{ ok: boolean; error?: string }> {
  if (!telegramConfigured()) return { ok: false, error: "not configured" };
  try {
    const res = await fetch(`${api()}/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: html, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    return body?.ok ? { ok: true } : { ok: false, error: body?.description ?? `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
