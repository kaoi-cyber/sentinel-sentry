// Connects Sentry to your Telegram bot so alerts reach your phone.
// 1. In Telegram, talk to @BotFather → /newbot → copy the token.
// 2. Put it in .env.local as TELEGRAM_BOT_TOKEN=... (never paste it in a chat).
// 3. Open your new bot in Telegram and send it any message (e.g. "hi").
// 4. Run: npm run telegram:setup   → saves TELEGRAM_CHAT_ID and sends a test alert.
import { appendFileSync, readFileSync } from "node:fs";
import { sendTelegram } from "../src/lib/sentry/telegram";
import { ENV_FILE, loadEnv } from "./env";

loadEnv();

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Add TELEGRAM_BOT_TOKEN=... to .env.local first (from @BotFather).");
  const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";

  if (!process.env.TELEGRAM_CHAT_ID) {
    const res = await fetch(`${base}/bot${token}/getUpdates`);
    const data = (await res.json()) as { ok: boolean; description?: string; result?: { message?: { chat: { id: number; first_name?: string; title?: string } } }[] };
    if (!data.ok) throw new Error(`Telegram said: ${data.description ?? res.status}. Check the token.`);
    const chat = [...(data.result ?? [])].reverse().find((u) => u.message)?.message?.chat;
    if (!chat) throw new Error("No messages found. Open your bot in Telegram, send it 'hi', then run this again.");
    const env = readFileSync(ENV_FILE, "utf8");
    appendFileSync(ENV_FILE, `${env.endsWith("\n") ? "" : "\n"}TELEGRAM_CHAT_ID=${chat.id}\n`);
    process.env.TELEGRAM_CHAT_ID = String(chat.id);
    console.log(`Saved TELEGRAM_CHAT_ID for ${chat.first_name ?? chat.title ?? "your chat"} in .env.local.`);
  }

  const r = await sendTelegram("✅ <b>Sentinel Sentry connected</b>\nAlerts from your laptop will arrive here, on a different device.");
  if (!r.ok) throw new Error(`Test message failed: ${r.error}`);
  console.log("Test alert sent — check your phone. Restart `npm run agent` to pick up the change.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
