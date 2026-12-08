import fs from "fs";
import path from "path";
import type { RunbookChunk, Service, DocType, Severity } from "./schema";

function parseMetadataComment(commentBlock: string): {
  id: string;
  service: Service;
  errorCodes: string[];
  docType: DocType;
  severity: Severity;
  referenceUrl: string;
} | null {
  const lines = commentBlock.split("\n").map((l) => l.trim());

  const getId = () => {
    const line = lines.find((l) => l.startsWith("id:"));
    return line ? line.replace(/^id:\s*/, "").trim() : null;
  };

  const getService = (): Service | null => {
    const line = lines.find((l) => l.startsWith("service:"));
    return line ? (line.replace(/^service:\s*/, "").trim() as Service) : null;
  };

  const getErrorCodes = (): string[] => {
    const line = lines.find((l) => l.startsWith("error_codes:"));
    if (!line) return [];
    const match = line.match(/\[([^\]]*)\]/);
    if (!match) return [];
    const inner = match[1].trim();
    if (!inner) return [];
    return inner
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  };

  const getDocType = (): DocType => {
    const line = lines.find((l) => l.startsWith("doc_type:"));
    if (!line) return "runbook";
    return line.replace(/^doc_type:\s*/, "").trim() as DocType;
  };

  const getSeverity = (): Severity | null => {
    const line = lines.find((l) => l.startsWith("severity:"));
    return line ? (line.replace(/^severity:\s*/, "").trim() as Severity) : null;
  };

  const getReferenceUrl = (): string => {
    const line = lines.find((l) => l.startsWith("reference_url:"));
    return line ? line.replace(/^reference_url:\s*/, "").trim() : "";
  };

  const id = getId();
  const service = getService();
  const severity = getSeverity();

  if (!id || !service || !severity) return null;

  return {
    id,
    service,
    errorCodes: getErrorCodes(),
    docType: getDocType(),
    severity,
    referenceUrl: getReferenceUrl(),
  };
}

export function parseRunbookFile(filePath: string): RunbookChunk[] {
  const content = fs.readFileSync(filePath, "utf-8");

  // Split on \n## to get sections (first element may be the file title)
  const rawSections = content.split("\n## ");
  const sections = rawSections.slice(1); // skip the file-level heading

  const chunks: RunbookChunk[] = [];

  for (const section of sections) {
    // The section starts with the heading text (after "## ")
    const newlineIdx = section.indexOf("\n");
    if (newlineIdx === -1) continue;

    const headingLine = section.substring(0, newlineIdx).trim();
    const body = section.substring(newlineIdx + 1);

    // Extract the HTML comment block
    const commentStart = body.indexOf("<!--");
    const commentEnd = body.indexOf("-->");
    if (commentStart === -1 || commentEnd === -1) continue;

    const commentBlock = body.substring(commentStart + 4, commentEnd);
    const metadata = parseMetadataComment(commentBlock);
    if (!metadata) continue;

    // Build text: full section text minus the comment block
    const textWithoutComment =
      "## " +
      headingLine +
      "\n" +
      body.substring(0, commentStart) +
      body.substring(commentEnd + 3);

    const text = textWithoutComment.replace(/^\s+|\s+$/g, "");

    chunks.push({
      id: metadata.id,
      title: headingLine,
      service: metadata.service,
      errorCodes: metadata.errorCodes,
      docType: metadata.docType,
      severity: metadata.severity,
      referenceUrl: metadata.referenceUrl,
      text,
    });
  }

  return chunks;
}

export function parseAllRunbooks(runbooksDir: string): RunbookChunk[] {
  const files = fs
    .readdirSync(runbooksDir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(runbooksDir, f));

  const allChunks: RunbookChunk[] = [];
  for (const file of files) {
    const chunks = parseRunbookFile(file);
    allChunks.push(...chunks);
  }

  return allChunks;
}
