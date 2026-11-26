// Text → speech with ElevenLabs (optional). Without ELEVENLABS_API_KEY the dashboard uses
// the browser's built-in voice instead. Audio is cached on disk so repeats cost nothing.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { loadServerEnv } from "@/lib/server/status";

const API = "https://api.elevenlabs.io/v1";
const CACHE = path.join(process.cwd(), ".voice-cache");
let fallbackVoice: string | null = null;

export async function POST(req: Request) {
  if (process.env.PUBLIC_DEMO === "1") return NextResponse.json({ error: "Laptop features run on the signer's own machine, not in the public demo." }, { status: 403 });
  loadServerEnv();
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ error: "no key" }, { status: 503 });
  const body = await req.json().catch(() => null);
  const text = typeof body?.text === "string" ? body.text.trim().slice(0, 600) : "";
  if (!text) return NextResponse.json({ error: "no text" }, { status: 400 });

  const model = process.env.ELEVENLABS_TTS_MODEL || "eleven_flash_v2_5";
  const voice = fallbackVoice ?? process.env.ELEVENLABS_VOICE_ID ?? "JBFqnCBsd6RMkjVDRZzb";
  const file = path.join(CACHE, createHash("sha256").update(`${voice}|${model}|${text}`).digest("hex") + ".mp3");
  const cached = await readFile(file).catch(() => null);
  if (cached) return new Response(new Uint8Array(cached), { headers: { "Content-Type": "audio/mpeg" } });

  const tts = (v: string) =>
    fetch(`${API}/text-to-speech/${encodeURIComponent(v)}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: model }),
    });
  let res = await tts(voice);
  if (res.status === 404 && !fallbackVoice) {
    const voices = await fetch(`${API}/voices`, { headers: { "xi-api-key": key } }).then((r) => r.json()).catch(() => null);
    fallbackVoice = voices?.voices?.[0]?.voice_id ?? null;
    if (fallbackVoice) res = await tts(fallbackVoice);
  }
  if (!res.ok) return NextResponse.json({ error: `ElevenLabs ${res.status}` }, { status: 502 });
  const audio = new Uint8Array(await res.arrayBuffer());
  await mkdir(CACHE, { recursive: true }).then(() => writeFile(file, audio)).catch(() => undefined);
  return new Response(audio, { headers: { "Content-Type": "audio/mpeg" } });
}
