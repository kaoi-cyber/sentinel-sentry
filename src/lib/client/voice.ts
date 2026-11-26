"use client";

// Speaks alerts: ElevenLabs through /api/speak when a key is set, the browser's own voice otherwise.
let current: HTMLAudioElement | null = null;
const queue: string[] = [];
let busy = false;

export type VoiceSource = "elevenlabs" | "browser" | null;
let lastSource: VoiceSource = null;
export const voiceSource = () => lastSource;

async function playOne(text: string) {
  try {
    const res = await fetch("/api/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
    if (res.ok) {
      const url = URL.createObjectURL(await res.blob());
      current = new Audio(url);
      lastSource = "elevenlabs";
      await new Promise<void>((resolve) => {
        current!.onended = () => resolve();
        current!.onerror = () => resolve();
        current!.play().catch(() => resolve());
      });
      URL.revokeObjectURL(url);
      return;
    }
  } catch {
    // fall through to the browser voice
  }
  if ("speechSynthesis" in window) {
    lastSource = "browser";
    await new Promise<void>((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 1.02;
      u.onend = () => resolve();
      u.onerror = () => resolve();
      speechSynthesis.speak(u);
    });
  }
}

export function speak(text: string) {
  queue.push(text);
  if (busy) return;
  busy = true;
  (async () => {
    while (queue.length) await playOne(queue.shift()!);
    busy = false;
  })();
}
