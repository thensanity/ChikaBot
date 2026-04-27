import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function getDataDir(): string {
  const override = process.env.CHIKABOT_DATA_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".chikabot");
}

export function ensureDataDir(): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
}

export function stateFilePath(): string {
  return path.join(getDataDir(), "state.json");
}

export function auditLogPath(): string {
  return path.join(getDataDir(), "audit.jsonl");
}

/** Shared across all devices talking to this gateway — life journaling, goals, notes you choose to store. */
export function lifeLogRootPath(): string {
  return path.join(getDataDir(), "life");
}
