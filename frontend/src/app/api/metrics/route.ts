import { NextResponse } from "next/server";

export async function GET() {
  const BACKEND = process.env.API_URL;
  const API_KEY = process.env.API_SECRET;

  if (!BACKEND || !API_KEY) {
    return NextResponse.json({ error: "Server misconfiguration" }, { status: 500 });
  }

  let res: Response;
  try {
    res = await fetch(`${BACKEND}/api/metrics`, {
      headers: { "X-Api-Key": API_KEY },
      next: { revalidate: 60 },
    });
  } catch {
    return NextResponse.json({ error: "Backend unreachable" }, { status: 502 });
  }

  try {
    const data = await res.json();
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json({ error: "Invalid response from backend" }, { status: 502 });
  }
}
