import fs from "node:fs/promises";
import path from "node:path";

const MEMORY_FILES = [
  "MEMORY.md",
  "CHIKA.md",
  "AGENTS.md",
  "SOUL.md",
  "USER.md",
] as const;

export async function loadWorkspaceMemorySnippet(
  workspaceRoot: string,
  maxPerFile: number
): Promise<string | undefined> {
  const parts: string[] = [];
  for (const f of MEMORY_FILES) {
    try {
      const p = path.join(workspaceRoot, f);
      let t = await fs.readFile(p, "utf8");
      if (t.length > maxPerFile) {
        t = t.slice(0, maxPerFile) + "\n…(truncated)";
      }
      parts.push(`### ${f}\n${t}`);
    } catch {
      /* missing */
    }
  }
  if (parts.length === 0) {
    return undefined;
  }
  return parts.join("\n\n");
}
