import { NextResponse } from "next/server";

const BACKEND = process.env.API_URL!;
const API_KEY = process.env.API_SECRET!;

export async function GET() {
  let res: Response;
  try {
    res = await fetch(`${BACKEND}/api/metrics`, {
      headers: { "X-Api-Key": API_KEY },
      next: { revalidate: 60 },
    });
  } catch {
    return NextResponse.json({ error: "Backend unreachable" }, { status: 502 });
  }

  const data = await res.json();
  return NextResponse.json(data, { status: res.status });
}
