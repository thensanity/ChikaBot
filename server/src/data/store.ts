import fs from "node:fs";
import { randomBytes } from "node:crypto";
import type { Policy } from "../policy.js";
import { DEFAULT_POLICY, PolicySchema } from "../policy.js";
import { ensureDataDir, stateFilePath } from "./paths.js";

export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  requests: number;
}

export interface CronJob {
  id: string;
  name: string;
  /** Cron expression, 5-field standard */
  cronExpr: string;
  prompt: string;
  enabled: boolean;
  /** When true, only read/list/search tools run autonomously (no writes/shell/network). */
  readOnlyAutomation: boolean;
}

export interface Profile {
  name: string;
  workspaceRoot: string;
  policy: Policy;
}

export interface DeviceRecord {
  id: string;
  name: string;
  lastSeen: number;
  lastTab?: string;
  userAgent?: string;
}

export interface PersistedStateV1 {
  version: 1;
  workspaceRoot: string;
  policy: Policy;
  model: string;
  baseUrl: string;
  /** Quick-switch model names (UI); primary `model` is always used unless you pick another. */
  modelPresets: string[];
  /** On 429/5xx/network errors, retry chat completions with these models in order. */
  fallbackModels: string[];
  /** Optional second-stage LLM rerank over embedding-retrieved RAG pool (extra API call). */
  ragLlmRerank: boolean;
  /** Model for RAG rerank; empty = use primary `model`. */
  ragRerankModel: string;
  /** Enabled context-pack plugin ids (builtin + ~/.chikabot/plugins/*.json). */
  enabledPlugins: string[];
  usage: UsageTotals;
  telegramBotToken: string;
  telegramEnabled: boolean;
  slackBotToken: string;
  slackSigningSecret: string;
  slackEnabled: boolean;
  discordBotToken: string;
  discordEnabled: boolean;
  /** Shared pool for HTTP ingress: universal JSON bridge + Mattermost path token. */
  channelBridgeTokens: string[];
  mattermostEnabled: boolean;
  /** Must match Mattermost Outgoing Webhook "Token" field. */
  mattermostOutgoingSecret: string;
  lineChannelSecret: string;
  lineChannelAccessToken: string;
  lineEnabled: boolean;
  webhookInboundTokens: string[];
  jobs: CronJob[];
  activeProfileId: string;
  profiles: Record<string, Profile>;
  /** Browsers / clients that recently talked to this gateway (cross-device awareness). */
  devices: DeviceRecord[];
  /** scrypt hash of gateway password; empty = auth disabled (local dev). */
  gatewaySecretHash: string;
}

let cache: PersistedStateV1;

function defaultState(): PersistedStateV1 {
  const defaultProfileId = "default";
  return {
    version: 1,
    workspaceRoot: "",
    policy: { ...DEFAULT_POLICY },
    model: "gpt-4o-mini",
    baseUrl: "https://api.openai.com/v1",
    modelPresets: ["gpt-4o-mini", "gpt-4o"],
    fallbackModels: [],
    ragLlmRerank: false,
    ragRerankModel: "",
    enabledPlugins: [],
    usage: {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      requests: 0,
    },
    telegramBotToken: "",
    telegramEnabled: false,
    slackBotToken: "",
    slackSigningSecret: "",
    slackEnabled: false,
    discordBotToken: "",
    discordEnabled: false,
    channelBridgeTokens: [],
    mattermostEnabled: false,
    mattermostOutgoingSecret: "",
    lineChannelSecret: "",
    lineChannelAccessToken: "",
    lineEnabled: false,
    webhookInboundTokens: [],
    jobs: [],
    activeProfileId: defaultProfileId,
    profiles: {
      [defaultProfileId]: {
        name: "Default",
        workspaceRoot: "",
        policy: { ...DEFAULT_POLICY },
      },
    },
    devices: [],
    gatewaySecretHash: "",
  };
}

function uniqStrings(arr: unknown[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (!Array.isArray(arr)) {
    return out;
  }
  for (const x of arr) {
    const s = String(x ?? "").trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function normalizeState(raw: unknown): PersistedStateV1 {
  const d = defaultState();
  if (!raw || typeof raw !== "object") {
    return d;
  }
  const o = raw as Record<string, unknown>;
  const policy = PolicySchema.safeParse(o.policy);
  const profiles: Record<string, Profile> = { ...d.profiles };
  if (o.profiles && typeof o.profiles === "object") {
    for (const [k, v] of Object.entries(o.profiles as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const p = v as Record<string, unknown>;
      const pol = PolicySchema.safeParse(p.policy);
      profiles[k] = {
        name: String(p.name ?? k),
        workspaceRoot: String(p.workspaceRoot ?? ""),
        policy: pol.success ? pol.data : { ...DEFAULT_POLICY },
      };
    }
  }
  const jobsRaw = Array.isArray(o.jobs) ? o.jobs : [];
  const jobs: CronJob[] = jobsRaw
    .filter((j): j is Record<string, unknown> => !!j && typeof j === "object")
    .map((j) => ({
      id: String(j.id ?? randomBytes(8).toString("hex")),
      name: String(j.name ?? "Job"),
      cronExpr: String(j.cronExpr ?? "0 9 * * *"),
      prompt: String(j.prompt ?? ""),
      enabled: Boolean(j.enabled),
      readOnlyAutomation: j.readOnlyAutomation !== false,
    }));

  return {
    version: 1,
    workspaceRoot: String(o.workspaceRoot ?? d.workspaceRoot),
    policy: policy.success ? policy.data : { ...DEFAULT_POLICY },
    model: String(o.model ?? d.model),
    baseUrl: String(o.baseUrl ?? d.baseUrl),
    modelPresets: Array.isArray(o.modelPresets)
      ? uniqStrings(o.modelPresets as unknown[], 16)
      : d.modelPresets,
    fallbackModels: Array.isArray(o.fallbackModels)
      ? uniqStrings(o.fallbackModels as unknown[], 6)
      : d.fallbackModels,
    ragLlmRerank: Boolean(o.ragLlmRerank),
    ragRerankModel: String(o.ragRerankModel ?? d.ragRerankModel),
    enabledPlugins: Array.isArray(o.enabledPlugins)
      ? uniqStrings(o.enabledPlugins as unknown[], 48)
      : d.enabledPlugins,
    usage: {
      promptTokens: Number((o.usage as UsageTotals | undefined)?.promptTokens ?? 0),
      completionTokens: Number(
        (o.usage as UsageTotals | undefined)?.completionTokens ?? 0
      ),
      totalTokens: Number((o.usage as UsageTotals | undefined)?.totalTokens ?? 0),
      requests: Number((o.usage as UsageTotals | undefined)?.requests ?? 0),
    },
    telegramBotToken: String(o.telegramBotToken ?? ""),
    telegramEnabled: Boolean(o.telegramEnabled),
    slackBotToken: String(o.slackBotToken ?? ""),
    slackSigningSecret: String(o.slackSigningSecret ?? ""),
    slackEnabled: Boolean(o.slackEnabled),
    discordBotToken: String(o.discordBotToken ?? ""),
    discordEnabled: Boolean(o.discordEnabled),
    channelBridgeTokens: Array.isArray(o.channelBridgeTokens)
      ? (o.channelBridgeTokens as unknown[]).map(String)
      : d.channelBridgeTokens,
    mattermostEnabled: Boolean(o.mattermostEnabled),
    mattermostOutgoingSecret: String(o.mattermostOutgoingSecret ?? ""),
    lineChannelSecret: String(o.lineChannelSecret ?? ""),
    lineChannelAccessToken: String(o.lineChannelAccessToken ?? ""),
    lineEnabled: Boolean(o.lineEnabled),
    webhookInboundTokens: Array.isArray(o.webhookInboundTokens)
      ? (o.webhookInboundTokens as unknown[]).map(String)
      : [],
    jobs,
    activeProfileId: String(o.activeProfileId ?? d.activeProfileId),
    profiles,
    devices: normalizeDevices(o.devices, d.devices),
    gatewaySecretHash: String(o.gatewaySecretHash ?? d.gatewaySecretHash ?? ""),
  };
}

function normalizeDevices(
  raw: unknown,
  fallback: DeviceRecord[]
): DeviceRecord[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  return raw
    .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
    .map((x) => ({
      id: String(x.id ?? ""),
      name: String(x.name ?? "Device"),
      lastSeen: Number(x.lastSeen ?? 0),
      lastTab: x.lastTab !== undefined ? String(x.lastTab) : undefined,
      userAgent: x.userAgent !== undefined ? String(x.userAgent) : undefined,
    }))
    .filter((d) => d.id.length > 0);
}

export function loadStore(): PersistedStateV1 {
  ensureDataDir();
  const fp = stateFilePath();
  if (!fs.existsSync(fp)) {
    cache = defaultState();
    saveStore();
    return cache;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as unknown;
    cache = normalizeState(raw);
  } catch {
    cache = defaultState();
    saveStore();
  }
  return cache;
}

export function getStore(): PersistedStateV1 {
  if (!cache) {
    return loadStore();
  }
  return cache;
}

export function saveStore(): void {
  ensureDataDir();
  fs.writeFileSync(stateFilePath(), JSON.stringify(cache, null, 2), "utf8");
}

export function patchStore(partial: Partial<PersistedStateV1>): void {
  const base = getStore();
  cache = normalizeState({ ...base, ...partial });
  saveStore();
}

export function recordUsage(usage: {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}): void {
  const s = getStore();
  s.usage.promptTokens += usage.prompt_tokens ?? 0;
  s.usage.completionTokens += usage.completion_tokens ?? 0;
  s.usage.totalTokens += usage.total_tokens ?? 0;
  s.usage.requests += 1;
  saveStore();
}

export function newWebhookToken(): string {
  return randomBytes(24).toString("base64url");
}

export function upsertDevice(rec: {
  id: string;
  name: string;
  lastTab?: string;
  userAgent?: string;
}): void {
  const s = getStore();
  const now = Date.now();
  const others = s.devices.filter((d) => d.id !== rec.id);
  const next: DeviceRecord[] = [
    ...others,
    {
      id: rec.id,
      name: rec.name,
      lastSeen: now,
      lastTab: rec.lastTab,
      userAgent: rec.userAgent,
    },
  ].slice(-40);
  patchStore({ devices: next });
}
