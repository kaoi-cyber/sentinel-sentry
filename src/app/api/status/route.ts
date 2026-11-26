import { NextResponse } from "next/server";
import { getStatus } from "@/lib/server/status";

export const dynamic = "force-dynamic";

export async function GET() {
  if (process.env.PUBLIC_DEMO === "1") return NextResponse.json({ ready: false, publicDemo: true }, { headers: { "Cache-Control": "no-store" } });
  return NextResponse.json(await getStatus(), { headers: { "Cache-Control": "no-store" } });
}
