import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import * as cheerio from "cheerio";
import { chromium } from "playwright-core";
import {
  queryKnowledge,
  refreshKnowledgeIndex,
  type EmbeddingConfig,
  type QueryKnowledgeRagOptions,
} from "./rag.js";

const execFileAsync = promisify(execFile);

export type ToolName =
  | "read_workspace_file"
  | "write_workspace_file"
  | "list_workspace"
  | "search_workspace"
  | "run_terminal"
  | "http_request"
  | "append_life_log"
  | "read_life_log"
  | "search_life_logs"
  | "refresh_knowledge_index"
  | "query_workspace_knowledge"
  | "fetch_page_text"
  | "browser_snapshot";

export interface ToolCallArg {
  name: ToolName;
  arguments: Record<string, unknown>;
}

export interface ToolContext {
  workspaceRoot: string;
  lifeLogRoot: string;
  /** Same key/base URL as chat; used for embeddings (RAG). */
  embeddingConfig?: EmbeddingConfig | null;
  /** When enabled, RAG runs an LLM listwise rerank on the embedding pool before MMR. */
  ragRerank?: { enabled: boolean; model: string } | null;
}

function resolveSafePath(workspaceRoot: string, relative: string): string {
  const normalized = path.normalize(relative).replace(/^(\.\.(\/|\\|$))+/, "");
  const full = path.resolve(workspaceRoot, normalized);
  const root = path.resolve(workspaceRoot);
  if (!full.startsWith(root)) {
    throw new Error("Path escapes workspace");
  }
  return full;
}

const SKIP_DIR_NAMES = new Set([
  "node_modules",
  ".git",
  ".svn",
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
  ".mjs",
  ".cjs",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".css",
  ".html",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".env",
  ".svg",
]);

async function searchWorkspaceFiles(
  workspaceRoot: string,
  query: string,
  maxResults: number,
  maxFileBytes: number
): Promise<string> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return "Empty query";
  }
  const root = path.resolve(workspaceRoot);
  const hits: string[] = [];
  let filesScanned = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (hits.length >= maxResults || depth > 14) {
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (hits.length >= maxResults) break;
      const name = ent.name;
      if (ent.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name)) continue;
        await walk(path.join(dir, name), depth + 1);
        continue;
      }
      const ext = path.extname(name).toLowerCase();
      if (ext && !TEXT_EXT.has(ext) && !name.endsWith(".gitignore")) {
        continue;
      }
      const full = path.join(dir, name);
      if (!full.startsWith(root)) continue;
      try {
        const st = await fs.stat(full);
        if (!st.isFile() || st.size > maxFileBytes) continue;
        filesScanned++;
        const text = await fs.readFile(full, "utf8");
        const lines = text.split("\n");
        const rel = path.relative(root, full);
        for (let li = 0; li < lines.length && hits.length < maxResults; li++) {
          if (lines[li].toLowerCase().includes(q)) {
            hits.push(`${rel}:${li + 1}: ${lines[li].slice(0, 200).trim()}`);
          }
        }
      } catch {
        /* binary or permission */
      }
    }
  }

  await walk(root, 0);
  if (hits.length === 0) {
    return `No matches for "${query}" (scanned ${filesScanned} small text files).`;
  }
  return hits.join("\n");
}

function todayLocalYmd(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function resolveLifeDayFile(lifeLogRoot: string, dateStr: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error("date must be YYYY-MM-DD");
  }
  const base = path.resolve(lifeLogRoot);
  const full = path.resolve(path.join(base, `${dateStr}.md`));
  if (!full.startsWith(base)) {
    throw new Error("Invalid life log path");
  }
  return full;
}

async function searchLifeLogs(
  lifeLogRoot: string,
  query: string,
  maxResults: number
): Promise<string> {
  const q = query.trim().toLowerCase();
  if (!q) {
    return "Empty query";
  }
  await fs.mkdir(lifeLogRoot, { recursive: true });
  const root = path.resolve(lifeLogRoot);
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return "No life logs yet.";
  }
  const md = names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n));
  md.sort();
  const hits: string[] = [];
  const maxFiles = 62;
  for (const n of md.slice(-maxFiles)) {
    if (hits.length >= maxResults) break;
    const full = path.join(root, n);
    try {
      const text = await fs.readFile(full, "utf8");
      if (text.length > 400_000) continue;
      const lines = text.split("\n");
      for (let li = 0; li < lines.length && hits.length < maxResults; li++) {
        if (lines[li].toLowerCase().includes(q)) {
          hits.push(`${n}:${li + 1}: ${lines[li].slice(0, 200).trim()}`);
        }
      }
    } catch {
      /* skip */
    }
  }
  if (hits.length === 0) {
    return `No matches for "${query}" in life logs.`;
  }
  return hits.join("\n");
}

export async function executeTool(
  ctx: ToolContext,
  call: ToolCallArg
): Promise<string> {
  const { workspaceRoot, lifeLogRoot } = ctx;
  switch (call.name) {
    case "read_workspace_file": {
      const rel = String(call.arguments.path ?? "");
      const full = resolveSafePath(workspaceRoot, rel);
      const buf = await fs.readFile(full, "utf8");
      return buf;
    }
    case "write_workspace_file": {
      const rel = String(call.arguments.path ?? "");
      const content = String(call.arguments.content ?? "");
      const full = resolveSafePath(workspaceRoot, rel);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, content, "utf8");
      return `Wrote ${rel}`;
    }
    case "list_workspace": {
      const rel = String(call.arguments.path ?? ".");
      const full = resolveSafePath(workspaceRoot, rel);
      const entries = await fs.readdir(full, { withFileTypes: true });
      return entries
        .map((e) => `${e.isDirectory() ? "dir " : "file"} ${e.name}`)
        .join("\n");
    }
    case "search_workspace": {
      const query = String(call.arguments.query ?? "");
      const maxResults = Math.min(
        80,
        Math.max(5, Number(call.arguments.maxResults ?? 25))
      );
      return await searchWorkspaceFiles(
        workspaceRoot,
        query,
        maxResults,
        400_000
      );
    }
    case "run_terminal": {
      const command = String(call.arguments.command ?? "");
      const isWin = process.platform === "win32";
      const shell = isWin ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
      const flag = isWin ? "/c" : "-c";
      const { stdout, stderr } = await execFileAsync(shell, [flag, command], {
        cwd: workspaceRoot,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      });
      return [stdout, stderr].filter(Boolean).join("\n") || "(no output)";
    }
    case "http_request": {
      const url = String(call.arguments.url ?? "");
      const method = String(call.arguments.method ?? "GET").toUpperCase();
      const u = new URL(url);
      if (!["http:", "https:"].includes(u.protocol)) {
        throw new Error("Only http(s) URLs allowed");
      }
      const res = await fetch(u, { method });
      const text = await res.text();
      return `Status ${res.status}\n${text.slice(0, 8000)}${text.length > 8000 ? "\n…(truncated)" : ""}`;
    }
    case "append_life_log": {
      await fs.mkdir(lifeLogRoot, { recursive: true });
      const domain = String(call.arguments.domain ?? "journal").slice(0, 40);
      const title = String(call.arguments.title ?? "").slice(0, 200);
      const body = String(call.arguments.body ?? "").slice(0, 20_000);
      const dateRaw = String(call.arguments.date ?? "").trim();
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
        ? dateRaw
        : todayLocalYmd();
      const full = resolveLifeDayFile(lifeLogRoot, dateStr);
      const t = new Date();
      const stamp = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
      const block = `\n## [${stamp}] ${domain} · ${title || "(no title)"}\n${body}\n`;
      let prev = "";
      try {
        prev = await fs.readFile(full, "utf8");
      } catch {
        prev = `# Life log ${dateStr}\n\n_User-owned notes. Not medical or financial advice._\n`;
      }
      await fs.writeFile(full, prev + block, "utf8");
      return `Appended to life/${dateStr}.md`;
    }
    case "read_life_log": {
      await fs.mkdir(lifeLogRoot, { recursive: true });
      const dateRaw = String(call.arguments.date ?? "").trim();
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(dateRaw)
        ? dateRaw
        : todayLocalYmd();
      const full = resolveLifeDayFile(lifeLogRoot, dateStr);
      try {
        return await fs.readFile(full, "utf8");
      } catch {
        return `(no life log for ${dateStr})`;
      }
    }
    case "search_life_logs": {
      const query = String(call.arguments.query ?? "");
      const maxResults = Math.min(
        80,
        Math.max(5, Number(call.arguments.maxResults ?? 25))
      );
      return await searchLifeLogs(lifeLogRoot, query, maxResults);
    }
    case "refresh_knowledge_index": {
      const cfg = ctx.embeddingConfig;
      if (!cfg?.apiKey) {
        throw new Error("No API key — configure the model in Settings or OPENAI_API_KEY.");
      }
      return await refreshKnowledgeIndex(workspaceRoot, cfg);
    }
    case "query_workspace_knowledge": {
      const cfg = ctx.embeddingConfig;
      if (!cfg?.apiKey) {
        throw new Error("No API key — configure the model in Settings or OPENAI_API_KEY.");
      }
      const query = String(call.arguments.query ?? "");
      const topK = Math.min(
        12,
        Math.max(1, Number(call.arguments.topK ?? 6))
      );
      const ragOpts: QueryKnowledgeRagOptions = {
        llmRerank: Boolean(ctx.ragRerank?.enabled),
        rerankModel: ctx.ragRerank?.model ?? "",
      };
      return await queryKnowledge(workspaceRoot, query, cfg, topK, ragOpts);
    }
    case "fetch_page_text": {
      const url = String(call.arguments.url ?? "");
      const u = new URL(url);
      if (!["http:", "https:"].includes(u.protocol)) {
        throw new Error("Only http(s) URLs allowed");
      }
      const res = await fetch(u);
      const html = await res.text();
      const $ = cheerio.load(html);
      $("script, style, noscript").remove();
      const text = $("body").text().replace(/\s+/g, " ").trim();
      const cap = 14_000;
      return `Status ${res.status}\n${text.slice(0, cap)}${text.length > cap ? "\n…(truncated)" : ""}`;
    }
    case "browser_snapshot": {
      const url = String(call.arguments.url ?? "");
      const u = new URL(url);
      if (!["http:", "https:"].includes(u.protocol)) {
        throw new Error("Only http(s) URLs allowed");
      }
      let browser;
      try {
        browser = await chromium.launch({ headless: true });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        throw new Error(
          `Playwright could not launch Chromium (${msg}). Run: npx playwright install chromium`
        );
      }
      try {
        const page = await browser.newPage();
        await page.goto(u.toString(), {
          waitUntil: "domcontentloaded",
          timeout: 45_000,
        });
        const text = await page.evaluate(
          () => document.body?.innerText?.replace(/\s+/g, " ").trim() ?? ""
        );
        const cap = 14_000;
        return `${text.slice(0, cap)}${text.length > cap ? "\n…(truncated)" : ""}`;
      } finally {
        await browser.close();
      }
    }
    default:
      throw new Error(`Unknown tool: ${call.name}`);
  }
}

export const OPENAI_STYLE_TOOLS: Array<{
  type: "function";
  function: {
    name: ToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
}> = [
  {
    type: "function",
    function: {
      name: "read_workspace_file",
      description:
        "Read a UTF-8 text file relative to the workspace root. Use for inspecting project files.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path from workspace root" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_workspace_file",
      description:
        "Create or overwrite a file under the workspace. Prefer small, focused edits.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_workspace",
      description: "List directory contents relative to workspace root.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative directory; default ." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_workspace",
      description:
        "Search for literal text (case-insensitive) inside text-like files under the workspace. Skips large binaries and common vendor folders.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          maxResults: { type: "integer", description: "Cap on match lines (default 25)" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_terminal",
      description:
        "Run one shell command in the workspace directory. High impact; explain why first.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string" },
        },
        required: ["command"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "http_request",
      description: "HTTP GET/POST to a public URL (http or https only).",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string" },
          method: { type: "string", enum: ["GET", "POST", "PUT", "DELETE"] },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "append_life_log",
      description:
        "Append a user-owned journal entry to the shared life log (markdown files under the gateway data directory). Use for goals, habits, spending notes, or wellness journaling the user asked to record. This is NOT a medical record, diagnosis, or regulated investment advice—only what the user wants stored as text.",
      parameters: {
        type: "object",
        properties: {
          domain: {
            type: "string",
            description:
              "Short tag e.g. health, finance, goals, journal, work",
          },
          title: { type: "string" },
          body: { type: "string" },
          date: {
            type: "string",
            description: "YYYY-MM-DD; omit for today (local server time)",
          },
        },
        required: ["body"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_life_log",
      description: "Read one day's life log markdown file.",
      parameters: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description: "YYYY-MM-DD; omit for today",
          },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_life_logs",
      description: "Search across recent life log markdown files.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          maxResults: { type: "integer" },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "refresh_knowledge_index",
      description:
        "Rebuild a semantic (embedding) index over text files in the workspace. Uses the OpenAI embeddings API; results are stored locally for query_workspace_knowledge. Run after large project changes.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "query_workspace_knowledge",
      description:
        "Semantic search over the workspace using the local embedding index (RAG). Retrieved chunks are diversified (MMR) to reduce redundant hits. Call refresh_knowledge_index first if the project changed or you get 'no index'.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Natural-language question or keywords" },
          topK: {
            type: "integer",
            description: "Number of chunks to retrieve (default 6, max 12)",
          },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_page_text",
      description:
        "HTTP GET a public web page and extract visible text from HTML (no JavaScript execution). For JS-heavy sites use browser_snapshot.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "http(s) URL" },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "browser_snapshot",
      description:
        "Open a URL in headless Chromium and return visible text after JS runs. Requires Playwright browsers installed (npx playwright install chromium).",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "http(s) URL" },
        },
        required: ["url"],
      },
    },
  },
];
