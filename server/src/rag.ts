import fs from "node:fs/promises";
import path from "node:path";
import { getDataDir } from "./data/paths.js";

const INDEX_FILE = "rag-index.json";
const EMBED_MODEL = "text-embedding-3-small";
const EMBED_DIM = 512;
const MAX_CHUNKS = 120;
const CHUNK_CHARS = 1800;

export interface EmbeddingConfig {
  apiKey: string;
  baseUrl: string;
}

interface RagChunk {
  path: string;
  text: string;
  embedding: number[];
}

interface RagIndexFile {
  version: 1;
  workspaceRoot: string;
  model: string;
  updatedAt: number;
  chunks: RagChunk[];
}

function indexPath(): string {
  return path.join(getDataDir(), INDEX_FILE);
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const d = Math.sqrt(na) * Math.sqrt(nb);
  return d === 0 ? 0 : dot / d;
}

type ScoredChunk = RagChunk & { score: number };

export interface QueryKnowledgeRagOptions {
  llmRerank?: boolean;
  rerankModel?: string;
}

async function llmRerankScoredPool(
  cfg: EmbeddingConfig,
  query: string,
  pool: ScoredChunk[],
  model: string
): Promise<ScoredChunk[]> {
  const MAX = 20;
  const head = pool.slice(0, Math.min(MAX, pool.length));
  if (head.length <= 1) {
    return pool;
  }
  const passages = head.map((c, i) => ({
    i,
    path: c.path,
    text: c.text.slice(0, 420),
  }));
  const base = cfg.baseUrl.replace(/\/$/, "");
  const sys = `Given a user query and numbered passages, output ONLY valid JSON: {"order":[...]} where order lists passage indices (integers) from most to least relevant. Include every index 0..${
    head.length - 1
  } exactly once.`;
  const body: Record<string, unknown> = {
    model,
    temperature: 0,
    max_tokens: 400,
    messages: [
      { role: "system", content: sys },
      {
        role: "user",
        content: JSON.stringify({
          query: query.slice(0, 1500),
          passages,
        }).slice(0, 120_000),
      },
    ],
  };
  if (/gpt-4|gpt-3\.5|gpt-5|o\d|mini/i.test(model)) {
    body.response_format = { type: "json_object" };
  }
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    return pool;
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  const text = data.choices?.[0]?.message?.content?.trim() ?? "";
  let parsed: { order?: unknown };
  try {
    parsed = JSON.parse(text) as { order?: unknown };
  } catch {
    return pool;
  }
  const order = parsed.order;
  if (!Array.isArray(order)) {
    return pool;
  }
  const idxs = order.map((x) => Number(x));
  const n = head.length;
  if (idxs.length !== n) {
    return pool;
  }
  const seen = new Set<number>();
  for (const ix of idxs) {
    if (!Number.isInteger(ix) || ix < 0 || ix >= n || seen.has(ix)) {
      return pool;
    }
    seen.add(ix);
  }
  const reorderedHead = idxs.map((ix) => head[ix]);
  return [...reorderedHead, ...pool.slice(head.length)];
}

/** MMR: diversify retrieved chunks (reduces redundant near-duplicate passages). */
function mmrSelectScored(
  pool: ScoredChunk[],
  k: number,
  lambda: number
): ScoredChunk[] {
  const work = [...pool];
  const selected: ScoredChunk[] = [];
  while (selected.length < k && work.length > 0) {
    let bestI = 0;
    let bestMMR = -Infinity;
    for (let i = 0; i < work.length; i++) {
      const cand = work[i];
      let maxSim = 0;
      for (const s of selected) {
        maxSim = Math.max(maxSim, cosine(cand.embedding, s.embedding));
      }
      const mmr = lambda * cand.score - (1 - lambda) * maxSim;
      if (mmr > bestMMR) {
        bestMMR = mmr;
        bestI = i;
      }
    }
    selected.push(work.splice(bestI, 1)[0]);
  }
  return selected;
}

async function embedTexts(
  cfg: EmbeddingConfig,
  inputs: string[]
): Promise<number[][]> {
  const base = cfg.baseUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/embeddings`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: EMBED_MODEL,
      input: inputs,
      dimensions: EMBED_DIM,
    }),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`Embeddings ${res.status}: ${t.slice(0, 400)}`);
  }
  const data = (await res.json()) as {
    data?: Array<{ embedding: number[] }>;
  };
  const out = data.data?.map((d) => d.embedding) ?? [];
  if (out.length !== inputs.length) {
    throw new Error("Embedding count mismatch");
  }
  return out;
}

const SKIP = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "__pycache__",
  ".venv",
  "venv",
]);

const TEXT_EXT = new Set([
  ".md",
  ".txt",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".yaml",
  ".yml",
  ".py",
  ".html",
  ".css",
]);

async function collectChunks(
  workspaceRoot: string,
  maxChunks: number
): Promise<Array<{ path: string; text: string }>> {
  const root = path.resolve(workspaceRoot);
  const chunks: Array<{ path: string; text: string }> = [];

  async function walk(dir: string, depth: number): Promise<void> {
    if (chunks.length >= maxChunks || depth > 16) return;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (chunks.length >= maxChunks) break;
      const name = ent.name;
      if (ent.isDirectory()) {
        if (SKIP.has(name)) continue;
        await walk(path.join(dir, name), depth + 1);
        continue;
      }
      const ext = path.extname(name).toLowerCase();
      if (ext && !TEXT_EXT.has(ext)) continue;
      const full = path.join(dir, name);
      if (!full.startsWith(root)) continue;
      try {
        const st = await fs.stat(full);
        if (!st.isFile() || st.size > 350_000) continue;
        let text = await fs.readFile(full, "utf8");
        const rel = path.relative(root, full);
        let start = 0;
        while (start < text.length && chunks.length < maxChunks) {
          const slice = text.slice(start, start + CHUNK_CHARS);
          if (slice.trim().length > 40) {
            chunks.push({ path: rel, text: slice.trim() });
          }
          start += CHUNK_CHARS;
        }
      } catch {
        /* */
      }
    }
  }

  await walk(root, 0);
  return chunks;
}

export async function refreshKnowledgeIndex(
  workspaceRoot: string,
  cfg: EmbeddingConfig
): Promise<string> {
  const rawChunks = await collectChunks(workspaceRoot, MAX_CHUNKS);
  if (rawChunks.length === 0) {
    return "No text chunks found to index.";
  }
  const merged: RagChunk[] = [];
  const batchSize = 16;
  for (let i = 0; i < rawChunks.length; i += batchSize) {
    const batch = rawChunks.slice(i, i + batchSize);
    const texts = batch.map((c) => c.text.slice(0, 8000));
    const vectors = await embedTexts(cfg, texts);
    for (let j = 0; j < batch.length; j++) {
      merged.push({
        path: batch[j].path,
        text: batch[j].text,
        embedding: vectors[j],
      });
    }
  }
  const doc: RagIndexFile = {
    version: 1,
    workspaceRoot: path.resolve(workspaceRoot),
    model: EMBED_MODEL,
    updatedAt: Date.now(),
    chunks: merged,
  };
  await fs.mkdir(getDataDir(), { recursive: true });
  await fs.writeFile(indexPath(), JSON.stringify(doc), "utf8");
  return `Indexed ${merged.length} chunks from workspace into ${INDEX_FILE}.`;
}

export async function queryKnowledge(
  workspaceRoot: string,
  query: string,
  cfg: EmbeddingConfig,
  topK: number,
  ragOpts?: QueryKnowledgeRagOptions
): Promise<string> {
  const q = query.trim();
  if (!q) {
    return "Empty query.";
  }
  let raw: string;
  try {
    raw = await fs.readFile(indexPath(), "utf8");
  } catch {
    return "No index yet — run refresh_knowledge_index first.";
  }
  const doc = JSON.parse(raw) as RagIndexFile;
  if (path.resolve(workspaceRoot) !== doc.workspaceRoot) {
    return `Index is for a different workspace (${doc.workspaceRoot}). Re-run refresh_knowledge_index.`;
  }
  if (!doc.chunks?.length) {
    return "Index is empty.";
  }
  const [qVec] = await embedTexts(cfg, [q.slice(0, 8000)]);
  const scored: ScoredChunk[] = doc.chunks.map((c) => ({
    ...c,
    score: cosine(qVec, c.embedding),
  }));
  scored.sort((a, b) => b.score - a.score);
  let pool = scored.slice(0, Math.min(36, scored.length));
  const envRerank = process.env.CHIKABOT_RAG_LLM_RERANK === "1";
  const wantRerank = envRerank || ragOpts?.llmRerank === true;
  const rerankModel = (
    ragOpts?.rerankModel?.trim() ||
    process.env.CHIKABOT_RERANK_MODEL?.trim() ||
    ""
  );
  if (wantRerank && rerankModel) {
    pool = await llmRerankScoredPool(cfg, q, pool, rerankModel);
  }
  const take = Math.min(topK, 12, pool.length);
  const picked = mmrSelectScored(pool, take, 0.72);
  const parts = picked.map(
    (c) =>
      `### ${c.path} (score ${c.score.toFixed(3)})\n${c.text.slice(0, 2500)}${c.text.length > 2500 ? "\n…" : ""}`
  );
  return parts.join("\n\n---\n\n");
}
