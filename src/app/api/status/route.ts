import { NextResponse } from "next/server";
import { getStatus } from "@/lib/server/status";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(await getStatus(), { headers: { "Cache-Control": "no-store" } });
}
