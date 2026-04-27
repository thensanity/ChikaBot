import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { appendAudit } from "./audit.js";
import { getDataDir, lifeLogRootPath } from "./data/paths.js";
import { getStore, recordUsage } from "./data/store.js";
import {
  completeChatWithFallbacks,
  parseToolCall,
  type ChatContentPart,
  type ChatMessage,
  type LlmConfig,
} from "./llm.js";
import { buildChatExtraSystem } from "./plugins/extraSystem.js";
import {
  DEFAULT_POLICY,
  humanLabelForTool,
  mergeAutomationReadOnlyPolicy,
  policyForTool,
  type PermissionMode,
  type Policy,
  PolicySchema,
} from "./policy.js";
import { executeTool, type ToolName } from "./tools.js";

export interface PendingApproval {
  id: string;
  toolName: ToolName;
  label: string;
  mode: PermissionMode;
  preview: string;
  arguments: Record<string, unknown>;
}

export interface ChatResponse {
  assistantText: string | null;
  pendingApprovals: PendingApproval[];
  needsResolution: boolean;
  error?: string;
}

const sessions = new Map<
  string,
  {
    messages: ChatMessage[];
    workspaceRoot: string;
    pending: Map<
      string,
      {
        toolCallId: string;
        toolName: ToolName;
        args: Record<string, unknown>;
      }
    >;
  }
>();

let globalPolicy: Policy = { ...DEFAULT_POLICY };
let globalLlm: LlmConfig | null = null;
let globalWorkspace = path.resolve(process.cwd(), "chikabot-workspace");

export function applyStoreToSession(): void {
  const st = getStore();
  const prof = st.profiles[st.activeProfileId];
  const fallback = path.resolve(process.cwd(), "chikabot-workspace");
  const globalWs = st.workspaceRoot.trim()
    ? path.resolve(st.workspaceRoot)
    : fallback;
  const ws = prof?.workspaceRoot?.trim()
    ? path.resolve(prof.workspaceRoot)
    : globalWs;
  setWorkspaceRoot(ws);
  setPolicy(prof?.policy ?? st.policy);
  if (process.env.OPENAI_API_KEY) {
    setLlm({
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: st.baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      model: st.model || process.env.CHIKABOT_MODEL || "gpt-4o-mini",
    });
  }
}

export function getState() {
  const st = getStore();
  return {
    policy: globalPolicy,
    workspaceRoot: globalWorkspace,
    hasLlm: Boolean(globalLlm?.apiKey),
    model: globalLlm?.model ?? st.model,
    baseUrl: globalLlm?.baseUrl ?? st.baseUrl,
    usage: st.usage,
    dataDir: getDataDir(),
    telegram: {
      enabled: st.telegramEnabled,
      configured: Boolean(st.telegramBotToken?.trim()),
    },
    slack: {
      enabled: st.slackEnabled,
      configured: Boolean(
        st.slackBotToken?.trim() && st.slackSigningSecret?.trim()
      ),
    },
    discord: {
      enabled: st.discordEnabled,
      configured: Boolean(st.discordBotToken?.trim()),
    },
    mattermost: {
      enabled: st.mattermostEnabled,
      configured: Boolean(
        st.mattermostOutgoingSecret?.trim() && st.channelBridgeTokens.length > 0
      ),
    },
    line: {
      enabled: st.lineEnabled,
      configured: Boolean(
        st.lineChannelSecret?.trim() && st.lineChannelAccessToken?.trim()
      ),
    },
    channelBridge: {
      tokenCount: st.channelBridgeTokens.length,
    },
    jobs: st.jobs,
    webhookCount: st.webhookInboundTokens.length,
    activeProfileId: st.activeProfileId,
    profiles: st.profiles,
    devices: st.devices,
    lifeLogPath: lifeLogRootPath(),
    modelPresets: st.modelPresets,
    fallbackModels: st.fallbackModels,
    enabledPlugins: st.enabledPlugins,
    ragLlmRerank: st.ragLlmRerank,
    ragRerankModel: st.ragRerankModel,
  };
}

export function setPolicy(p: Partial<Policy>) {
  globalPolicy = PolicySchema.parse({ ...globalPolicy, ...p });
}

export function setLlm(cfg: LlmConfig | null) {
  globalLlm = cfg;
}

export function setWorkspaceRoot(dir: string) {
  globalWorkspace = path.resolve(dir);
}

export async function ensureWorkspace() {
  await fs.mkdir(globalWorkspace, { recursive: true });
}

function assistantPlainText(
  content: ChatMessage["content"]
): string | null {
  if (content === null || content === undefined) {
    return null;
  }
  if (typeof content === "string") {
    return content;
  }
  const texts = content
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text);
  return texts.length ? texts.join("\n") : null;
}

function getOrCreateSession(sessionId: string) {
  let s = sessions.get(sessionId);
  if (!s) {
    s = {
      messages: [],
      workspaceRoot: globalWorkspace,
      pending: new Map(),
    };
    sessions.set(sessionId, s);
  }
  s.workspaceRoot = globalWorkspace;
  return s;
}

function buildPendingList(
  session: NonNullable<ReturnType<typeof getOrCreateSession>>
): PendingApproval[] {
  const out: PendingApproval[] = [];
  for (const [id, p] of session.pending.entries()) {
    out.push({
      id,
      toolName: p.toolName,
      label: humanLabelForTool(p.toolName),
      mode: "ask",
      preview: previewArgs(p.toolName, p.args),
      arguments: p.args,
    });
  }
  return out;
}

function previewArgs(toolName: ToolName, args: Record<string, unknown>): string {
  if (toolName === "read_workspace_file" || toolName === "write_workspace_file") {
    return String(args.path ?? "");
  }
  if (toolName === "list_workspace") {
    return String(args.path ?? ".");
  }
  if (toolName === "search_workspace") {
    return String(args.query ?? "");
  }
  if (toolName === "run_terminal") {
    return String(args.command ?? "");
  }
  if (toolName === "http_request") {
    return `${args.method ?? "GET"} ${args.url ?? ""}`;
  }
  if (toolName === "append_life_log") {
    return `${args.domain ?? ""}: ${String(args.title ?? "").slice(0, 80)}`;
  }
  if (toolName === "read_life_log") {
    return String(args.date ?? "today");
  }
  if (toolName === "search_life_logs") {
    return String(args.query ?? "");
  }
  if (toolName === "query_workspace_knowledge") {
    return String(args.query ?? "");
  }
  if (toolName === "fetch_page_text" || toolName === "browser_snapshot") {
    return String(args.url ?? "");
  }
  return JSON.stringify(args);
}

function toolCtx(session: { workspaceRoot: string }) {
  const st = getStore();
  const emb =
    globalLlm?.apiKey && globalLlm.baseUrl
      ? { apiKey: globalLlm.apiKey, baseUrl: globalLlm.baseUrl }
      : null;
  const rerankModel =
    st.ragRerankModel?.trim() || st.model || "gpt-4o-mini";
  return {
    workspaceRoot: session.workspaceRoot,
    lifeLogRoot: lifeLogRootPath(),
    embeddingConfig: emb,
    ragRerank: emb
      ? { enabled: st.ragLlmRerank, model: rerankModel }
      : null,
  };
}

export interface RunOptions {
  automationReadOnly?: boolean;
  source?: string;
  /** Data URLs (`data:image/...;base64,...`) or http(s) image URLs for vision models. */
  imageUrls?: string[];
}

function buildUserMessage(
  userText: string,
  imageUrls?: string[]
): ChatMessage {
  const urls = (imageUrls ?? []).filter((u) => {
    const s = u.trim();
    return (
      s.startsWith("data:image/") ||
      s.startsWith("https://") ||
      s.startsWith("http://")
    );
  });
  if (urls.length === 0) {
    return { role: "user", content: userText };
  }
  const parts: ChatContentPart[] = [
    { type: "text", text: userText.trim() || "(see attached image(s))" },
  ];
  for (const url of urls.slice(0, 8)) {
    parts.push({
      type: "image_url",
      image_url: { url: url.trim(), detail: "auto" },
    });
  }
  return { role: "user", content: parts };
}

export async function runChatTurn(
  sessionId: string,
  userText: string,
  options?: RunOptions
): Promise<ChatResponse> {
  await ensureWorkspace();
  const session = getOrCreateSession(sessionId);
  session.messages.push(buildUserMessage(userText, options?.imageUrls));

  const source = options?.source ?? "ui";
  const imgN = options?.imageUrls?.length ?? 0;
  appendAudit({
    type: "chat_user",
    source,
    sessionId,
    preview:
      userText.slice(0, 500) + (imgN > 0 ? ` [+${imgN} image(s)]` : ""),
  });

  if (!globalLlm?.apiKey) {
    return {
      assistantText:
        "Add an API key in **Settings** to enable the model. Until then, you can still adjust **Permissions**—nothing runs on your machine without your rules and approvals.",
      pendingApprovals: [],
      needsResolution: false,
    };
  }

  const effectivePolicy = options?.automationReadOnly
    ? mergeAutomationReadOnlyPolicy(globalPolicy)
    : globalPolicy;

  const extraSystem = await buildChatExtraSystem(globalWorkspace);

  return runLlmLoop(
    sessionId,
    session,
    0,
    effectivePolicy,
    extraSystem,
    source
  );
}

async function runLlmLoop(
  sessionId: string,
  session: NonNullable<ReturnType<typeof getOrCreateSession>>,
  depth: number,
  effectivePolicy: Policy,
  extraSystem: string | undefined,
  source: string
): Promise<ChatResponse> {
  if (depth > 12) {
    return {
      assistantText: "Stopped: too many tool steps (safety limit).",
      pendingApprovals: [],
      needsResolution: false,
    };
  }

  const fb = getStore().fallbackModels ?? [];
  const { message: assistant, usage } = await completeChatWithFallbacks(
    globalLlm!,
    session.messages,
    fb,
    extraSystem ? { extraSystem } : undefined
  );

  if (usage) {
    recordUsage(usage);
  }

  appendAudit({
    type: "llm_completion",
    source,
    sessionId,
    tokens: usage?.total_tokens,
  });

  if (!assistant.tool_calls?.length) {
    session.messages.push({
      role: "assistant",
      content: assistant.content,
    });
    const plain = assistantPlainText(assistant.content);
    if (plain) {
      appendAudit({
        type: "chat_assistant",
        source,
        sessionId,
        preview: plain.slice(0, 800),
      });
    }
    return {
      assistantText: plain,
      pendingApprovals: [],
      needsResolution: false,
    };
  }

  session.messages.push({
    role: "assistant",
    content: assistant.content,
    tool_calls: assistant.tool_calls,
  });

  const pendingApprovals: PendingApproval[] = [];
  const toExecute: Array<{
    toolCallId: string;
    parsed: ReturnType<typeof parseToolCall>;
    mode: PermissionMode;
  }> = [];

  for (const tc of assistant.tool_calls) {
    const parsed = parseToolCall(tc.function.name, tc.function.arguments);
    const mode = policyForTool(parsed.name, effectivePolicy);

    if (mode === "deny") {
      appendAudit({
        type: "tool_denied_policy",
        tool: parsed.name,
        source,
        sessionId,
        preview: previewArgs(parsed.name, parsed.arguments),
      });
      session.messages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify({
          error:
            "User policy denies this tool. Do not retry without user changing settings.",
        }),
      });
      continue;
    }

    if (mode === "ask") {
      const id = randomUUID();
      session.pending.set(id, {
        toolCallId: tc.id,
        toolName: parsed.name,
        args: parsed.arguments,
      });
      pendingApprovals.push({
        id,
        toolName: parsed.name,
        label: humanLabelForTool(parsed.name),
        mode,
        preview: previewArgs(parsed.name, parsed.arguments),
        arguments: parsed.arguments,
      });
      continue;
    }

    toExecute.push({ toolCallId: tc.id, parsed, mode });
  }

  for (const item of toExecute) {
    try {
      const out = await executeTool(toolCtx(session), item.parsed);
      appendAudit({
        type: "tool_executed",
        tool: item.parsed.name,
        source,
        sessionId,
        preview: previewArgs(item.parsed.name, item.parsed.arguments),
      });
      session.messages.push({
        role: "tool",
        tool_call_id: item.toolCallId,
        content: out,
      });
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      appendAudit({
        type: "tool_error",
        tool: item.parsed.name,
        source,
        sessionId,
        error: err,
      });
      session.messages.push({
        role: "tool",
        tool_call_id: item.toolCallId,
        content: JSON.stringify({ error: err }),
      });
    }
  }

  if (pendingApprovals.length > 0) {
    return {
      assistantText: assistantPlainText(assistant.content),
      pendingApprovals,
      needsResolution: true,
    };
  }

  return runLlmLoop(
    sessionId,
    session,
    depth + 1,
    effectivePolicy,
    extraSystem,
    source
  );
}

export async function resolveApprovals(
  sessionId: string,
  decisions: Array<{ id: string; approved: boolean }>,
  source = "ui"
): Promise<ChatResponse> {
  const session = getOrCreateSession(sessionId);
  if (!globalLlm?.apiKey) {
    return {
      assistantText: null,
      pendingApprovals: [],
      needsResolution: false,
      error: "No API key configured",
    };
  }

  const extraSystem = await buildChatExtraSystem(globalWorkspace);

  for (const d of decisions) {
    const p = session.pending.get(d.id);
    if (!p) continue;
    session.pending.delete(d.id);

    if (!d.approved) {
      appendAudit({
        type: "tool_denied_user",
        tool: p.toolName,
        source,
        sessionId,
        preview: previewArgs(p.toolName, p.args),
      });
      session.messages.push({
        role: "tool",
        tool_call_id: p.toolCallId,
        content: JSON.stringify({
          error: "User denied this action.",
        }),
      });
      continue;
    }

    try {
      const out = await executeTool(toolCtx(session), {
        name: p.toolName,
        arguments: p.args,
      });
      appendAudit({
        type: "tool_executed",
        tool: p.toolName,
        source,
        sessionId,
        preview: previewArgs(p.toolName, p.args),
      });
      session.messages.push({
        role: "tool",
        tool_call_id: p.toolCallId,
        content: out,
      });
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      appendAudit({
        type: "tool_error",
        tool: p.toolName,
        source,
        sessionId,
        error: err,
      });
      session.messages.push({
        role: "tool",
        tool_call_id: p.toolCallId,
        content: JSON.stringify({ error: err }),
      });
    }
  }

  if (session.pending.size > 0) {
    return {
      assistantText: null,
      pendingApprovals: buildPendingList(session),
      needsResolution: true,
    };
  }

  return runLlmLoop(
    sessionId,
    session,
    0,
    globalPolicy,
    extraSystem,
    source
  );
}
