import fs from "node:fs";
import { auditLogPath, ensureDataDir } from "./data/paths.js";

export function appendAudit(record: Record<string, unknown>): void {
  ensureDataDir();
  const line = JSON.stringify({ t: Date.now(), ...record });
  fs.appendFileSync(auditLogPath(), line + "\n", "utf8");
}

export function readAudit(limit: number): Array<Record<string, unknown>> {
  ensureDataDir();
  const p = auditLogPath();
  if (!fs.existsSync(p)) {
    return [];
  }
  const text = fs.readFileSync(p, "utf8");
  const lines = text.trim().split("\n").filter(Boolean);
  const slice = lines.slice(-limit);
  return slice.map((ln) => {
    try {
      return JSON.parse(ln) as Record<string, unknown>;
    } catch {
      return { raw: ln };
    }
  });
}
