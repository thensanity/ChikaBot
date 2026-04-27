import { getStore } from "../data/store.js";
import { queryKnowledge } from "../rag.js";
import { getState } from "../session.js";
import { loadEvalCases } from "./cases.js";

export interface EvalResultRow {
  id: string;
  ok: boolean;
  detail?: string;
  ragChars?: number;
}

/**
 * Runs persisted RAG eval cases (substring checks). Requires OPENAI_API_KEY for embeddings + optional rerank.
 */
export async function runRagEvalSuite(): Promise<{
  results: EvalResultRow[];
  passed: number;
  failed: number;
  skipped: number;
  error?: string;
}> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) {
    return {
      results: [],
      passed: 0,
      failed: 0,
      skipped: 0,
      error:
        "Set OPENAI_API_KEY in the server environment for automated RAG eval (UI session key is not used here).",
    };
  }

  const cases = loadEvalCases();
  if (cases.length === 0) {
    return {
      results: [],
      passed: 0,
      failed: 0,
      skipped: 0,
      error: "No cases — PUT /api/eval/cases with { cases: [...] } or edit ~/.chikabot/eval/cases.json",
    };
  }

  const st = getStore();
  const { workspaceRoot } = getState();
  const cfg = {
    apiKey: key,
    baseUrl: st.baseUrl || "https://api.openai.com/v1",
  };
  const ragOpts = {
    llmRerank: st.ragLlmRerank,
    rerankModel: st.ragRerankModel?.trim() || st.model || "gpt-4o-mini",
  };

  const results: EvalResultRow[] = [];
  let passed = 0;
  let failed = 0;
  let skipped = 0;

  for (const c of cases) {
    try {
      const out = await queryKnowledge(workspaceRoot, c.query, cfg, 8, ragOpts);
      const ragChars = out.length;
      const expects = c.expectContains ?? [];
      if (expects.length === 0) {
        skipped++;
        results.push({
          id: c.id,
          ok: true,
          detail: "no expectContains — smoke only",
          ragChars,
        });
        continue;
      }
      const lower = out.toLowerCase();
      const missing = expects.filter((s) => !lower.includes(s.toLowerCase()));
      if (missing.length === 0) {
        passed++;
        results.push({ id: c.id, ok: true, ragChars });
      } else {
        failed++;
        results.push({
          id: c.id,
          ok: false,
          detail: `missing: ${missing.map((m) => JSON.stringify(m)).join(", ")}`,
          ragChars,
        });
      }
    } catch (e) {
      failed++;
      results.push({
        id: c.id,
        ok: false,
        detail: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return { results, passed, failed, skipped };
}
