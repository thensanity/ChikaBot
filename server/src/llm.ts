import { OPENAI_STYLE_TOOLS, type ToolName } from "./tools.js";

/** OpenAI-compatible multimodal user content (vision models: gpt-4o, etc.). */
export type ChatContentPart =
  | { type: "text"; text: string }
  | {
      type: "image_url";
      image_url: { url: string; detail?: "low" | "high" | "auto" };
    };

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null | ChatContentPart[];
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface LlmConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export interface LlmUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

const SYSTEM_PREAMBLE = `You are ChikaBot, a careful assistant running on the user's machine.
You MUST respect the permission model: some tools run only after explicit user approval in the UI.
When a tool is denied, acknowledge it and suggest a safer alternative.
Never assume a command ran if the user did not approve it.
Keep answers concise unless the user asks for detail.

Boundaries: You are not a doctor, therapist, lawyer, or financial advisor. Do not diagnose, prescribe,
or promise investment outcomes. For health, legal, or money decisions, encourage consulting qualified
professionals. Life-log tools only store what the user chooses—they are journals/notes, not clinical or
regulatory records. Prefer practical planning, reflection, and organizing information the user provides.

Role in work: You augment a human's judgment—you do not replace whole professions, guarantee outcomes,
or claim you can substitute for every job. When asked to "replace" workers or automate everything,
explain limits honestly: many roles need physical presence, accountability, ethics, relationships, and
domain expertise; offer ways to assist (drafting, checklists, research summaries) instead of overpromising.

When the user sends images, you can see them via the vision parts of their message — describe and reason about them when asked.`;

function toApiMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === "assistant" && m.tool_calls?.length) {
    return {
      role: "assistant",
      content: typeof m.content === "string" ? m.content : null,
      tool_calls: m.tool_calls,
    };
  }
  if (m.role === "tool" && m.tool_call_id) {
    return {
      role: "tool",
      tool_call_id: m.tool_call_id,
      content:
        typeof m.content === "string"
          ? m.content
          : JSON.stringify(m.content ?? ""),
    };
  }
  if (m.role === "user" && Array.isArray(m.content)) {
    return { role: "user", content: m.content };
  }
  return {
    role: m.role,
    content: typeof m.content === "string" ? m.content ?? "" : "",
  };
}

export async function completeChat(
  cfg: LlmConfig,
  messages: ChatMessage[],
  opts?: { extraSystem?: string }
): Promise<{ message: ChatMessage; usage?: LlmUsage }> {
  const systemContent = [SYSTEM_PREAMBLE, opts?.extraSystem]
    .filter(Boolean)
    .join("\n\n");

  const body: Record<string, unknown> = {
    model: cfg.model,
    messages: [
      { role: "system", content: systemContent },
      ...messages.map(toApiMessage),
    ],
    tools: OPENAI_STYLE_TOOLS,
    tool_choice: "auto",
  };

  if (process.env.CHIKABOT_DISABLE_PARALLEL_TOOLS !== "1") {
    body.parallel_tool_calls = true;
  }

  const res = await fetch(`${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`LLM error ${res.status}: ${errText.slice(0, 500)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: Record<string, unknown> }>;
    usage?: LlmUsage;
  };
  const msg = data.choices?.[0]?.message;
  if (!msg) {
    throw new Error("Empty LLM response");
  }

  const role = msg.role as string;
  const content = (msg.content as string | null) ?? null;
  const rawCalls = msg.tool_calls as
    | Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: string };
      }>
    | undefined;

  const tool_calls = rawCalls?.length
    ? rawCalls.map((c) => ({
        id: String(c.id ?? ""),
        type: "function" as const,
        function: {
          name: String(c.function?.name ?? ""),
          arguments: String(c.function?.arguments ?? "{}"),
        },
      }))
    : undefined;

  return {
    message: {
      role: role === "assistant" ? "assistant" : "assistant",
      content,
      tool_calls,
    },
    usage: data.usage,
  };
}

function shouldRetryLlmError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /\b429\b/.test(msg) ||
    /\b502\b/.test(msg) ||
    /\b503\b/.test(msg) ||
    /\b504\b/.test(msg) ||
    /timeout/i.test(msg) ||
    /ECONNRESET/i.test(msg) ||
    /ETIMEDOUT/i.test(msg) ||
    /fetch failed/i.test(msg)
  );
}

/** Try primary model, then each fallback (same API key / base URL) on transient errors. */
export async function completeChatWithFallbacks(
  cfg: LlmConfig,
  messages: ChatMessage[],
  fallbackModels: string[],
  opts?: { extraSystem?: string }
): Promise<{ message: ChatMessage; usage?: LlmUsage }> {
  const extras = fallbackModels
    .map((m) => m.trim())
    .filter((m) => m.length > 0 && m !== cfg.model);
  const models = [cfg.model, ...extras];
  let lastErr: Error | null = null;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    try {
      return await completeChat({ ...cfg, model }, messages, opts);
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
      const last = i === models.length - 1;
      if (last || !shouldRetryLlmError(e)) {
        throw lastErr;
      }
    }
  }
  throw lastErr ?? new Error("LLM request failed");
}

export function parseToolCall(
  name: string,
  argsJson: string
): { name: ToolName; arguments: Record<string, unknown> } {
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(argsJson) as Record<string, unknown>;
  } catch {
    args = {};
  }
  return { name: name as ToolName, arguments: args };
}
