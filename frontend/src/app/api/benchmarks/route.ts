import { NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";

export async function GET(): Promise<NextResponse> {
  const filePath = path.join(
    process.cwd(),
    "..",
    "data",
    "eval",
    "benchmark_results.json"
  );
  const raw = await fs.readFile(filePath, "utf-8");
  const data: unknown = JSON.parse(raw);
  return NextResponse.json(data);
}
