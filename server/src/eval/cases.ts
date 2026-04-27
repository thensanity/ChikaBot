import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getDataDir } from "../data/paths.js";

const CaseSchema = z.object({
  id: z.string().min(1).max(80),
  query: z.string().min(1).max(4000),
  /** If set, RAG output must include each substring (case-insensitive). */
  expectContains: z.array(z.string().max(500)).max(20).optional(),
});

export type EvalCase = z.infer<typeof CaseSchema>;

const CasesFileSchema = z.object({
  cases: z.array(CaseSchema).max(200),
});

export function evalCasesPath(): string {
  return path.join(getDataDir(), "eval", "cases.json");
}

export function loadEvalCases(): EvalCase[] {
  const fp = evalCasesPath();
  if (!fs.existsSync(fp)) {
    return [];
  }
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as unknown;
    const parsed = CasesFileSchema.safeParse(raw);
    return parsed.success ? parsed.data.cases : [];
  } catch {
    return [];
  }
}

export function saveEvalCases(cases: EvalCase[]): void {
  const fp = evalCasesPath();
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const body = CasesFileSchema.parse({ cases });
  fs.writeFileSync(fp, JSON.stringify(body, null, 2), "utf8");
}
