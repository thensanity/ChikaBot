import { useCallback, useEffect, useMemo, useState } from "react";
import {
  authFetch,
  clearGatewayToken,
  getGatewayToken,
  setGatewayToken,
} from "./api";

type PermissionMode = "allow" | "deny" | "ask";

type Policy = {
  workspaceRead: PermissionMode;
  workspaceWrite: PermissionMode;
  listFiles: PermissionMode;
  terminal: PermissionMode;
  network: PermissionMode;
  lifeLogRead: PermissionMode;
  lifeLogWrite: PermissionMode;
  knowledgeIndex: PermissionMode;
  knowledgeQuery: PermissionMode;
  browser: PermissionMode;
};

type PendingApproval = {
  id: string;
  toolName: string;
  label: string;
  mode: PermissionMode;
  preview: string;
  arguments: Record<string, unknown>;
};

type ChatBubble = {
  role: "user" | "assistant" | "system";
  text: string;
};

type Tab =
  | "chat"
  | "life"
  | "plugins"
  | "permissions"
  | "profiles"
  | "automation"
  | "channels"
  | "insights"
  | "audit"
  | "settings";

type PluginCatalogRow = {
  id: string;
  name: string;
  description: string;
  categories: string[];
  source: string;
  enabled: boolean;
};

type UsageTotals = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  requests: number;
};

type JobRow = {
  id: string;
  name: string;
  cronExpr: string;
  prompt: string;
  enabled: boolean;
  readOnlyAutomation: boolean;
};

type WorkspaceProfile = {
  name: string;
  workspaceRoot: string;
  policy: Policy;
};

const SESSION_KEY = "chikabot-session-id";
const DEVICE_KEY = "chikabot-device-id";

function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return "browser-anon";
  }
}

function getSessionId(): string {
  try {
    let id = localStorage.getItem(SESSION_KEY);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(SESSION_KEY, id);
    }
    return id;
  } catch {
    return "default-session";
  }
}

const PERMISSION_HELP: Record<keyof Policy, { title: string; hint: string }> = {
  workspaceRead: {
    title: "Read workspace files",
    hint: "Let the model open files under your workspace folder without asking.",
  },
  workspaceWrite: {
    title: "Write / overwrite files",
    hint: "Creating or changing files is high impact—Ask is recommended.",
  },
  listFiles: {
    title: "List folders",
    hint: "Directory listings are usually safe to allow.",
  },
  terminal: {
    title: "Terminal commands",
    hint: "Runs shell commands in your workspace—keep on Ask or Deny unless you trust the task.",
  },
  network: {
    title: "HTTP requests",
    hint: "Outbound web calls; use Ask if you want to see URLs first.",
  },
  lifeLogRead: {
    title: "Read life log",
    hint: "Search/read shared notes under your gateway data folder (all devices using this server see the same files).",
  },
  lifeLogWrite: {
    title: "Write life log",
    hint: "Let the assistant append journaling entries (health/finance/goals style notes you choose—not professional records).",
  },
  knowledgeIndex: {
    title: "Rebuild workspace RAG index",
    hint: "Embedding pass over workspace files (uses your API key / provider billing). Stored locally next to state.",
  },
  knowledgeQuery: {
    title: "Semantic workspace search (RAG)",
    hint: "Vector search over the indexed workspace; calls embeddings for each query.",
  },
  browser: {
    title: "Headless browser",
    hint: "Playwright Chromium for JS-heavy pages—high impact; keep on Ask unless you trust the task.",
  },
};

export default function App() {
  const sessionId = useMemo(() => getSessionId(), []);
  const deviceId = useMemo(() => getDeviceId(), []);
  const [authGate, setAuthGate] = useState<"loading" | "in" | "login">(
    "loading"
  );
  const [authSub, setAuthSub] = useState<"password" | "pair">("password");
  const [gatewayAuthEnabled, setGatewayAuthEnabled] = useState(false);
  const [loginSecret, setLoginSecret] = useState("");
  const [pairIdInput, setPairIdInput] = useState("");
  const [pairCodeInput, setPairCodeInput] = useState("");
  const [pairOut, setPairOut] = useState<{
    pairId: string;
    code: string;
  } | null>(null);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [newGwPass, setNewGwPass] = useState("");
  const [newGwPass2, setNewGwPass2] = useState("");
  const [tab, setTab] = useState<Tab>("chat");
  const [messages, setMessages] = useState<ChatBubble[]>([
    {
      role: "assistant",
      text: "Hi — ChikaBot is a local control plane: **Permissions**, **Plugins**, **audit**, **RAG** (embeddings + MMR diversification), **vision chat** (attach images with a capable model like **gpt-4o**), **web + browser tools**, **automation**, **many chat channels**, **profiles**, and workspace **memory files**. You stay in the loop unless you explicitly allow more.",
    },
  ]);
  const [input, setInput] = useState("");
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingApproval[]>([]);
  const [decisions, setDecisions] = useState<Record<string, boolean>>({});
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [workspaceRoot, setWorkspaceRoot] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("https://api.openai.com/v1");
  const [model, setModel] = useState("gpt-4o-mini");
  const [modelPresetsText, setModelPresetsText] = useState("gpt-4o-mini\ngpt-4o");
  const [fallbackModelsLine, setFallbackModelsLine] = useState("");
  const [ragLlmRerank, setRagLlmRerank] = useState(false);
  const [ragRerankModel, setRagRerankModel] = useState("");
  const [hasLlm, setHasLlm] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [usage, setUsage] = useState<UsageTotals | null>(null);
  const [dataDir, setDataDir] = useState("");
  const [telegramEnabled, setTelegramEnabled] = useState(false);
  const [telegramConfigured, setTelegramConfigured] = useState(false);
  const [telegramToken, setTelegramToken] = useState("");
  const [slackEnabled, setSlackEnabled] = useState(false);
  const [slackConfigured, setSlackConfigured] = useState(false);
  const [slackBotToken, setSlackBotToken] = useState("");
  const [slackSigningSecret, setSlackSigningSecret] = useState("");
  const [discordEnabled, setDiscordEnabled] = useState(false);
  const [discordConfigured, setDiscordConfigured] = useState(false);
  const [discordBotToken, setDiscordBotToken] = useState("");
  const [mattermostEnabled, setMattermostEnabled] = useState(false);
  const [mattermostConfigured, setMattermostConfigured] = useState(false);
  const [mattermostOutgoingSecret, setMattermostOutgoingSecret] = useState("");
  const [lineEnabled, setLineEnabled] = useState(false);
  const [lineConfigured, setLineConfigured] = useState(false);
  const [lineChannelSecret, setLineChannelSecret] = useState("");
  const [lineChannelAccessToken, setLineChannelAccessToken] = useState("");
  const [channelBridgeCount, setChannelBridgeCount] = useState(0);
  const [bridgeMintHint, setBridgeMintHint] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [profiles, setProfiles] = useState<Record<string, WorkspaceProfile>>(
    {}
  );
  const [activeProfileId, setActiveProfileId] = useState("default");
  const [auditEvents, setAuditEvents] = useState<Record<string, unknown>[]>(
    []
  );
  const [insights, setInsights] = useState<Record<string, unknown> | null>(
    null
  );
  const [mlScope, setMlScope] = useState<Record<string, unknown> | null>(
    null
  );
  const [evalRunOut, setEvalRunOut] = useState<Record<string, unknown> | null>(
    null
  );
  const [evalBusy, setEvalBusy] = useState(false);
  const [newJob, setNewJob] = useState({
    name: "Morning brief",
    cronExpr: "0 9 * * *",
    prompt: "Read MEMORY.md and list 3 priorities.",
    readOnlyAutomation: true,
  });
  const [newProfileName, setNewProfileName] = useState("");
  const [webhookHint, setWebhookHint] = useState<string | null>(null);
  const [channelRegistry, setChannelRegistry] = useState<
    Array<{ id: string; name: string; status: string; notes: string }>
  >([]);
  const [devices, setDevices] = useState<
    Array<{
      id: string;
      name: string;
      lastSeen: number;
      lastTab?: string;
      userAgent?: string;
    }>
  >([]);
  const [lifeLogPath, setLifeLogPath] = useState("");
  const [pluginCatalog, setPluginCatalog] = useState<PluginCatalogRow[]>([]);
  const [pluginPacksDir, setPluginPacksDir] = useState("");
  const [pluginSaveMsg, setPluginSaveMsg] = useState<string | null>(null);

  const verifySession = useCallback(async () => {
    const st = await fetch("/api/auth/status");
    if (!st.ok) {
      setAuthGate("in");
      return;
    }
    const j = (await st.json()) as {
      authEnabled: boolean;
      needsBootstrap: boolean;
    };
    setGatewayAuthEnabled(j.authEnabled);
    if (!j.authEnabled) {
      setAuthGate("in");
      return;
    }
    const t = getGatewayToken();
    if (!t) {
      setAuthGate("login");
      return;
    }
    const r = await authFetch("/api/settings");
    if (r.status === 401) {
      clearGatewayToken();
      setAuthGate("login");
      return;
    }
    setAuthGate("in");
  }, []);

  useEffect(() => {
    void verifySession();
  }, [verifySession]);

  const refreshSettings = useCallback(async () => {
    const r = await authFetch("/api/settings");
    if (r.status === 401) {
      clearGatewayToken();
      setAuthGate("login");
      return;
    }
    if (!r.ok) return;
    const s = (await r.json()) as {
      policy?: Policy;
      workspaceRoot?: string;
      hasLlm?: boolean;
      model?: string;
      baseUrl?: string;
      usage?: UsageTotals;
      dataDir?: string;
      telegram?: { enabled: boolean; configured: boolean };
      slack?: { enabled: boolean; configured: boolean };
      discord?: { enabled: boolean; configured: boolean };
      mattermost?: { enabled: boolean; configured: boolean };
      line?: { enabled: boolean; configured: boolean };
      channelBridge?: { tokenCount: number };
      jobs?: JobRow[];
      activeProfileId?: string;
      profiles?: Record<string, WorkspaceProfile>;
      devices?: Array<{
        id: string;
        name: string;
        lastSeen: number;
        lastTab?: string;
        userAgent?: string;
      }>;
      lifeLogPath?: string;
      modelPresets?: string[];
      fallbackModels?: string[];
    };
    if (s.policy) setPolicy(s.policy);
    if (s.workspaceRoot) setWorkspaceRoot(s.workspaceRoot);
    setHasLlm(Boolean(s.hasLlm));
    if (s.model) setModel(s.model);
    if (s.baseUrl) setBaseUrl(s.baseUrl);
    if (Array.isArray(s.modelPresets) && s.modelPresets.length > 0) {
      setModelPresetsText(s.modelPresets.join("\n"));
    }
    if (Array.isArray(s.fallbackModels)) {
      setFallbackModelsLine(s.fallbackModels.join(", "));
    }
    if (typeof s.ragLlmRerank === "boolean") {
      setRagLlmRerank(s.ragLlmRerank);
    }
    if (s.ragRerankModel !== undefined) {
      setRagRerankModel(s.ragRerankModel);
    }
    if (s.usage) setUsage(s.usage);
    if (s.dataDir) setDataDir(s.dataDir);
    if (s.telegram) {
      setTelegramEnabled(s.telegram.enabled);
      setTelegramConfigured(s.telegram.configured);
    }
    if (s.slack) {
      setSlackEnabled(s.slack.enabled);
      setSlackConfigured(s.slack.configured);
    }
    if (s.discord) {
      setDiscordEnabled(s.discord.enabled);
      setDiscordConfigured(s.discord.configured);
    }
    if (s.mattermost) {
      setMattermostEnabled(s.mattermost.enabled);
      setMattermostConfigured(s.mattermost.configured);
    }
    if (s.line) {
      setLineEnabled(s.line.enabled);
      setLineConfigured(s.line.configured);
    }
    if (s.channelBridge) {
      setChannelBridgeCount(s.channelBridge.tokenCount);
    }
    if (s.jobs) setJobs(s.jobs);
    if (s.profiles) setProfiles(s.profiles);
    if (s.activeProfileId) setActiveProfileId(s.activeProfileId);
    if (s.devices) setDevices(s.devices);
    if (s.lifeLogPath) setLifeLogPath(s.lifeLogPath);
  }, []);

  useEffect(() => {
    if (authGate !== "in") return;
    void refreshSettings();
  }, [authGate, refreshSettings]);

  useEffect(() => {
    const mobile =
      typeof navigator !== "undefined" && /Mobile|Android|iPhone/i.test(navigator.userAgent);
    const name = `${typeof navigator !== "undefined" ? navigator.platform : "web"} · ${mobile ? "Mobile" : "Desktop"}`;
    void (async () => {
      if (authGate !== "in") return;
      const r = await authFetch("/api/devices/heartbeat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId,
          name: name.slice(0, 120),
          lastTab: tab,
          userAgent:
            typeof navigator !== "undefined"
              ? navigator.userAgent.slice(0, 500)
              : undefined,
        }),
      });
      if (r.ok) {
        const d = (await r.json()) as {
          devices?: Array<{
            id: string;
            name: string;
            lastSeen: number;
            lastTab?: string;
            userAgent?: string;
          }>;
        };
        if (d.devices) setDevices(d.devices);
      }
    })();
  }, [deviceId, tab, authGate]);

  useEffect(() => {
    if (tab !== "audit") return;
    void (async () => {
      const r = await authFetch("/api/audit?limit=200");
      if (r.ok) {
        const d = (await r.json()) as { events: Record<string, unknown>[] };
        setAuditEvents(d.events ?? []);
      }
    })();
  }, [tab]);

  useEffect(() => {
    if (tab !== "insights") return;
    void (async () => {
      const [rIn, rScope] = await Promise.all([
        authFetch("/api/insights"),
        authFetch("/api/ml-scope"),
      ]);
      if (rIn.ok) {
        const d = (await rIn.json()) as Record<string, unknown> & {
          usage?: UsageTotals;
        };
        setInsights(d);
        if (d.usage) setUsage(d.usage);
      }
      if (rScope.ok) {
        setMlScope((await rScope.json()) as Record<string, unknown>);
      }
    })();
  }, [tab]);

  useEffect(() => {
    if (tab !== "plugins") return;
    void (async () => {
      const r = await authFetch("/api/plugins");
      if (!r.ok) return;
      const d = (await r.json()) as {
        plugins: PluginCatalogRow[];
        userPacksDirectory?: string;
      };
      setPluginCatalog(d.plugins ?? []);
      if (d.userPacksDirectory) setPluginPacksDir(d.userPacksDirectory);
    })();
  }, [tab]);

  useEffect(() => {
    if (tab !== "channels") return;
    void (async () => {
      const r = await authFetch("/api/channels/registry");
      if (r.ok) {
        const d = (await r.json()) as {
          channels: Array<{
            id: string;
            name: string;
            status: string;
            notes: string;
          }>;
        };
        setChannelRegistry([...d.channels]);
      }
    })();
  }, [tab]);

  useEffect(() => {
    if (authGate !== "in") return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const host = window.location.host;
    const tok = getGatewayToken();
    const q = tok ? `?token=${encodeURIComponent(tok)}` : "";
    const ws = new WebSocket(`${proto}//${host}/ws${q}`);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data as string) as {
          type?: string;
          state?: { policy?: Policy };
        };
        if (msg.type === "hello" && msg.state?.policy) {
          setPolicy(msg.state.policy);
        }
      } catch {
        /* ignore */
      }
    };
    return () => ws.close();
  }, [authGate]);

  async function onPickChatImages(files: FileList | null) {
    if (!files?.length) return;
    const maxBytes = 4 * 1024 * 1024;
    const next: string[] = [];
    for (let i = 0; i < files.length && next.length < 8; i++) {
      const f = files[i];
      if (!f.type.startsWith("image/") || f.size > maxBytes) continue;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("read"));
        r.readAsDataURL(f);
      });
      next.push(dataUrl);
    }
    if (next.length) {
      setPendingImages((p) => [...p, ...next].slice(0, 8));
    }
  }

  async function sendChat(text: string, imageUrls: string[]) {
    setBusy(true);
    const userLabel =
      text + (imageUrls.length ? `\n[${imageUrls.length} image(s) attached]` : "");
    setMessages((m) => [...m, { role: "user", text: userLabel }]);
    try {
      const r = await authFetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sessionId,
          message: text,
          ...(imageUrls.length ? { images: imageUrls } : {}),
        }),
      });
      const data = (await r.json()) as {
        assistantText?: string | null;
        pendingApprovals?: PendingApproval[];
        needsResolution?: boolean;
        error?: string;
      };
      if (data.error) {
        setMessages((m) => [
          ...m,
          { role: "system", text: `Error: ${data.error}` },
        ]);
        return;
      }
      const reply =
        typeof data.assistantText === "string" ? data.assistantText : "";
      if (reply !== "" && !data.needsResolution) {
        setMessages((m) => [...m, { role: "assistant", text: reply }]);
      }
      if (data.needsResolution && data.pendingApprovals?.length) {
        setPending(data.pendingApprovals);
        const init: Record<string, boolean> = {};
        for (const p of data.pendingApprovals) init[p.id] = false;
        setDecisions(init);
        if (reply !== "") {
          setMessages((m) => [...m, { role: "assistant", text: reply }]);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function submitResolutions() {
    const list = pending.map((p) => ({
      id: p.id,
      approved: Boolean(decisions[p.id]),
    }));
    setBusy(true);
    try {
      const r = await authFetch("/api/chat/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, decisions: list }),
      });
      const data = (await r.json()) as {
        assistantText?: string | null;
        pendingApprovals?: PendingApproval[];
        needsResolution?: boolean;
        error?: string;
      };
      if (data.error) {
        const err = data.error ?? "Unknown error";
        setMessages((m) => [...m, { role: "system", text: err }]);
        return;
      }
      setPending(data.pendingApprovals ?? []);
      if (data.pendingApprovals?.length) {
        const init: Record<string, boolean> = {};
        for (const p of data.pendingApprovals) init[p.id] = false;
        setDecisions(init);
      }
      const reply =
        typeof data.assistantText === "string" ? data.assistantText : "";
      if (reply !== "" && !data.needsResolution) {
        setMessages((m) => [...m, { role: "assistant", text: reply }]);
      }
    } finally {
      setBusy(false);
    }
  }

  async function saveSettings() {
    setSaveMsg(null);
    const modelPresets = modelPresetsText
      .split(/[\n,]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 16);
    const fallbackModels = fallbackModelsLine
      .split(/[,\n]+/)
      .map((x) => x.trim())
      .filter(Boolean)
      .slice(0, 6);
    const r = await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        apiKey: apiKey || undefined,
        baseUrl: baseUrl || undefined,
        model: model || undefined,
        workspaceRoot: workspaceRoot || undefined,
        modelPresets,
        fallbackModels,
        ragLlmRerank,
        ragRerankModel: ragRerankModel.trim(),
      }),
    });
    if (r.ok) {
      setSaveMsg("Saved.");
      setApiKey("");
      void refreshSettings();
    } else {
      setSaveMsg("Could not save settings.");
    }
  }

  async function savePolicy(next: Policy) {
    setPolicy(next);
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ policy: next }),
    });
  }

  async function saveTelegramSettings() {
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        telegramBotToken: telegramToken || undefined,
        telegramEnabled,
      }),
    });
    setTelegramToken("");
    void refreshSettings();
  }

  async function saveSlackSettings() {
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slackBotToken: slackBotToken || undefined,
        slackSigningSecret: slackSigningSecret || undefined,
        slackEnabled,
      }),
    });
    setSlackBotToken("");
    setSlackSigningSecret("");
    void refreshSettings();
  }

  async function saveDiscordSettings() {
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        discordBotToken: discordBotToken || undefined,
        discordEnabled,
      }),
    });
    setDiscordBotToken("");
    void refreshSettings();
  }

  async function saveMattermostSettings() {
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mattermostEnabled,
        mattermostOutgoingSecret: mattermostOutgoingSecret || undefined,
      }),
    });
    setMattermostOutgoingSecret("");
    void refreshSettings();
  }

  async function saveLineSettings() {
    await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        lineEnabled,
        lineChannelSecret: lineChannelSecret || undefined,
        lineChannelAccessToken: lineChannelAccessToken || undefined,
      }),
    });
    setLineChannelSecret("");
    setLineChannelAccessToken("");
    void refreshSettings();
  }

  async function mintChannelBridge() {
    const r = await authFetch("/api/channels/bridge/tokens", {
      method: "POST",
    });
    if (!r.ok) return;
    const d = (await r.json()) as {
      token: string;
      postUniversal: string;
      postMattermost: string;
      hint?: string;
    };
    setBridgeMintHint(
      `${d.hint ?? ""}\n\n${JSON.stringify(
        {
          token: d.token,
          postUniversal: d.postUniversal,
          postMattermost: d.postMattermost,
        },
        null,
        2
      )}`
    );
    void refreshSettings();
  }

  async function savePluginSelection() {
    setPluginSaveMsg(null);
    const enabledPlugins = pluginCatalog
      .filter((p) => p.enabled)
      .map((p) => p.id);
    const r = await authFetch("/api/settings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabledPlugins }),
    });
    if (r.ok) {
      setPluginSaveMsg("Saved.");
      const pr = await authFetch("/api/plugins");
      if (pr.ok) {
        const d = (await pr.json()) as { plugins: PluginCatalogRow[] };
        setPluginCatalog(d.plugins ?? []);
      }
      void refreshSettings();
    } else {
      setPluginSaveMsg("Could not save plugins.");
    }
  }

  async function mintWebhook() {
    const r = await authFetch("/api/webhooks/tokens", { method: "POST" });
    if (!r.ok) return;
    const d = (await r.json()) as { token: string; hint: string };
    setWebhookHint(`${d.hint}\n\nFull token: ${d.token}`);
    void refreshSettings();
  }

  async function addCronJob() {
    const r = await authFetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: newJob.name,
        cronExpr: newJob.cronExpr,
        prompt: newJob.prompt,
        readOnlyAutomation: newJob.readOnlyAutomation,
        enabled: true,
      }),
    });
    if (r.ok) {
      const d = (await r.json()) as { jobs: JobRow[] };
      setJobs(d.jobs);
    }
  }

  async function removeJob(id: string) {
    const r = await authFetch(`/api/jobs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (r.ok) {
      const d = (await r.json()) as { jobs: JobRow[] };
      setJobs(d.jobs);
    }
  }

  async function activateProfile(profileId: string) {
    await authFetch("/api/profiles/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ profileId }),
    });
    void refreshSettings();
  }

  async function createProfile() {
    const n = newProfileName.trim();
    if (!n) return;
    await authFetch("/api/profiles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: n }),
    });
    setNewProfileName("");
    void refreshSettings();
  }

  const navItem = (id: Tab, label: string) => (
    <button
      key={id}
      type="button"
      className={tab === id ? "nav-btn active" : "nav-btn"}
      onClick={() => setTab(id)}
    >
      {label}
    </button>
  );

  async function submitLogin() {
    setAuthErr(null);
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: loginSecret }),
    });
    const data = (await r.json().catch(() => ({}))) as {
      error?: string;
      token?: string;
    };
    if (!r.ok) {
      setAuthErr(data.error ?? "Login failed");
      return;
    }
    if (data.token) {
      setGatewayToken(data.token);
      setLoginSecret("");
      setAuthGate("in");
      void verifySession();
    }
  }

  async function submitPairConsume() {
    setAuthErr(null);
    const r = await fetch("/api/auth/pair/consume", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pairId: pairIdInput.trim(),
        code: pairCodeInput.trim(),
      }),
    });
    const data = (await r.json().catch(() => ({}))) as {
      error?: string;
      token?: string;
    };
    if (!r.ok) {
      setAuthErr(data.error ?? "Pairing failed");
      return;
    }
    if (data.token) {
      setGatewayToken(data.token);
      setPairIdInput("");
      setPairCodeInput("");
      setAuthGate("in");
      void verifySession();
    }
  }

  async function enableGatewayLock() {
    setSaveMsg(null);
    if (newGwPass.length < 12) {
      setSaveMsg("Gateway password must be at least 12 characters.");
      return;
    }
    if (newGwPass !== newGwPass2) {
      setSaveMsg("Passwords do not match.");
      return;
    }
    const r = await fetch("/api/auth/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: newGwPass }),
    });
    const data = (await r.json().catch(() => ({}))) as {
      error?: string;
      token?: string;
    };
    if (!r.ok) {
      setSaveMsg(data.error ?? "Could not enable lock.");
      return;
    }
    if (data.token) {
      setGatewayToken(data.token);
    }
    setNewGwPass("");
    setNewGwPass2("");
    setSaveMsg("Gateway lock enabled. Keep this password safe.");
    setGatewayAuthEnabled(true);
    void verifySession();
  }

  async function createPairingCode() {
    const r = await authFetch("/api/auth/pair/create", { method: "POST" });
    if (!r.ok) return;
    const d = (await r.json()) as { pairId: string; code: string };
    setPairOut(d);
  }

  function logoutGateway() {
    clearGatewayToken();
    if (gatewayAuthEnabled) {
      setAuthGate("login");
    }
  }

  if (authGate === "loading") {
    return (
      <div className="auth-screen">
        <p className="sub">Connecting to gateway…</p>
        <style>{`
          .auth-screen {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: var(--bg);
            color: var(--text);
          }
        `}</style>
      </div>
    );
  }

  if (authGate === "login") {
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <h1>ChikaBot gateway</h1>
          <p className="sub">
            This server requires a password. Use the same URL only on trusted networks,
            or put HTTPS (Caddy / nginx) in front for remote access.
          </p>
          <div className="auth-tabs">
            <button
              type="button"
              className={authSub === "password" ? "tab-a active" : "tab-a"}
              onClick={() => {
                setAuthSub("password");
                setAuthErr(null);
              }}
            >
              Password
            </button>
            <button
              type="button"
              className={authSub === "pair" ? "tab-a active" : "tab-a"}
              onClick={() => {
                setAuthSub("pair");
                setAuthErr(null);
              }}
            >
              Pair device
            </button>
          </div>
          {authErr && <p className="auth-err">{authErr}</p>}
          {authSub === "password" && (
            <form
              className="auth-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitLogin();
              }}
            >
              <label className="field">
                <span>Gateway password</span>
                <input
                  type="password"
                  value={loginSecret}
                  onChange={(e) => setLoginSecret(e.target.value)}
                  autoComplete="current-password"
                />
              </label>
              <button type="submit" className="primary">
                Unlock
              </button>
            </form>
          )}
          {authSub === "pair" && (
            <form
              className="auth-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submitPairConsume();
              }}
            >
              <label className="field">
                <span>Pair ID (from trusted device)</span>
                <input
                  value={pairIdInput}
                  onChange={(e) => setPairIdInput(e.target.value)}
                  className="mono"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>6-digit code</span>
                <input
                  value={pairCodeInput}
                  onChange={(e) => setPairCodeInput(e.target.value)}
                  maxLength={6}
                  className="mono"
                  autoComplete="off"
                />
              </label>
              <button type="submit" className="primary">
                Complete pairing
              </button>
            </form>
          )}
        </div>
        <style>{`
          .auth-screen {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            background: var(--bg);
            color: var(--text);
            padding: 1rem;
          }
          .auth-card {
            max-width: 420px;
            width: 100%;
            padding: 1.5rem;
            border-radius: 14px;
            border: 1px solid var(--border);
            background: var(--surface);
          }
          .auth-card h1 {
            margin: 0 0 0.5rem;
            font-size: 1.35rem;
          }
          .auth-tabs {
            display: flex;
            gap: 0.5rem;
            margin: 1rem 0;
          }
          .tab-a {
            flex: 1;
            padding: 0.5rem;
            border-radius: 8px;
            border: 1px solid var(--border);
            background: var(--surface2);
            color: var(--text);
            cursor: pointer;
          }
          .tab-a.active {
            border-color: var(--accent-dim);
            background: rgba(52, 211, 153, 0.12);
          }
          .auth-form {
            display: flex;
            flex-direction: column;
            gap: 0.75rem;
          }
          .auth-err {
            color: var(--danger);
            font-size: 0.9rem;
            margin: 0;
          }
        `}</style>
      </div>
    );
  }

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">
          <span className="logo" aria-hidden>
            ◈
          </span>
          <div>
            <div className="brand-name">ChikaBot</div>
            <div className="brand-tag">Human-in-the-loop assistant</div>
          </div>
        </div>
        <nav className="nav">
          {navItem("chat", "Chat")}
          {navItem("life", "Life OS")}
          {navItem("plugins", "Plugins")}
          {navItem("permissions", "Permissions")}
          {navItem("profiles", "Profiles")}
          {navItem("automation", "Automation")}
          {navItem("channels", "Channels")}
          {navItem("insights", "Insights")}
          {navItem("audit", "Audit log")}
          {navItem("settings", "Settings")}
        </nav>
        <div className="sidebar-foot">
          <div className={`pill ${hasLlm ? "ok" : "warn"}`}>
            {hasLlm ? "Model connected" : "Model not configured"}
          </div>
          {dataDir && (
            <p className="fineprint mono">
              Data: {dataDir}
            </p>
          )}
          <p className="fineprint">
            Local-first gateway: channels, cron, webhooks, audit, token usage, and
            workspace memory — with your permission matrix and approval queue.
          </p>
        </div>
      </aside>

      <main className="main">
        {tab === "chat" && (
          <section className="panel chat-panel">
            <header className="panel-head">
              <h1>Conversation</h1>
              <p className="sub">
                Messages run through your rules. Risky tools wait here for a clear
                yes/no.
              </p>
            </header>
            <div className="messages">
              {messages.map((b, i) => (
                <div key={i} className={`bubble ${b.role}`}>
                  {b.text}
                </div>
              ))}
            </div>

            {pending.length > 0 && (
              <div className="approval-card">
                <h2>Pending actions</h2>
                <p className="sub">
                  Toggle what you allow, then confirm. Everything you skip stays
                  blocked for this turn.
                </p>
                <ul className="approval-list">
                  {pending.map((p) => (
                    <li key={p.id} className="approval-item">
                      <div>
                        <div className="approval-title">{p.label}</div>
                        <code className="approval-preview">{p.preview}</code>
                      </div>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={Boolean(decisions[p.id])}
                          onChange={(e) =>
                            setDecisions((d) => ({
                              ...d,
                              [p.id]: e.target.checked,
                            }))
                          }
                        />
                        <span>Allow once</span>
                      </label>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={() => void submitResolutions()}
                >
                  Apply decisions & continue
                </button>
              </div>
            )}

            <form
              className="composer"
              onSubmit={(e) => {
                e.preventDefault();
                const t = input.trim();
                const imgs = [...pendingImages];
                if ((!t && imgs.length === 0) || busy) return;
                setInput("");
                setPendingImages([]);
                void sendChat(
                  t ||
                    (imgs.length
                      ? "Describe the attached image(s) and answer any implied question."
                      : ""),
                  imgs
                );
              }}
            >
              <div style={{ gridColumn: "1 / -1", display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
                <label className="fineprint" style={{ cursor: "pointer" }}>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    style={{ display: "none" }}
                    onChange={(e) => {
                      void onPickChatImages(e.target.files);
                      e.target.value = "";
                    }}
                  />
                  <span className="secondary" style={{ display: "inline-block", padding: "0.35rem 0.65rem" }}>
                    Attach images
                  </span>
                </label>
                {pendingImages.length > 0 && (
                  <>
                    <span className="fineprint">{pendingImages.length} image(s) ready</span>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setPendingImages([])}
                    >
                      Clear images
                    </button>
                  </>
                )}
                <span className="fineprint">
                  Vision: use a multimodal model (e.g. gpt-4o) in Settings.
                </span>
              </div>
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask something… (optional images above)"
                rows={2}
              />
              <button type="submit" className="primary" disabled={busy}>
                {busy ? "Working…" : "Send"}
              </button>
            </form>
          </section>
        )}

        {tab === "life" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Life OS — cross-device hub</h1>
              <p className="sub">
                ChikaBot can help you <strong>organize</strong> goals, habits, notes, and
                routines—but it does <strong>not</strong> replace doctors, therapists,
                lawyers, or financial advisors. It cannot “control” your life; it runs
                tools <strong>you</strong> permit, and it makes mistakes like any AI.
              </p>
            </header>
            <div className="disclaimer-box">
              <strong>What this is good for:</strong> journaling, reminders, summarizing
              what you paste in, tracking voluntary notes (e.g. how you felt, what you
              spent), brainstorming, and coordinating tasks across devices that share{" "}
              <strong>this gateway</strong> (phone browser + PC both open the same server
              URL or tunnel).
              <br />
              <br />
              <strong>What it is not:</strong> medical diagnosis, legal advice, guaranteed
              investment returns, or silent automation of your money/body without approvals.
            </div>
            {lifeLogPath && (
              <p className="sub mono">
                Shared life logs: <strong>{lifeLogPath}</strong> (markdown per day; same
                for every device using this server)
              </p>
            )}
            <h2 className="h2">Connected devices</h2>
            <p className="sub">
              Each browser registers an ID. All tabs ping when you switch screens so you
              can see what’s active. For true multi-device, run one gateway and reach it
              from each device (LAN IP, Tailscale, or a secure tunnel)—never expose raw
              admin APIs to the public internet without auth.
            </p>
            <ul className="simple-list">
              {devices.length === 0 && (
                <li className="fineprint">No devices yet — open this UI from another browser.</li>
              )}
              {[...devices]
                .sort((a, b) => b.lastSeen - a.lastSeen)
                .map((d) => (
                  <li key={d.id} className="perm-card">
                    <div>
                      <h3>{d.name}</h3>
                      <p className="fineprint mono">
                        {d.id.slice(0, 8)}… · last seen{" "}
                        {new Date(d.lastSeen).toLocaleString()}
                        {d.lastTab ? ` · tab: ${d.lastTab}` : ""}
                      </p>
                    </div>
                  </li>
                ))}
            </ul>
            <h2 className="h2">Mobile / install</h2>
            <p className="sub">
              Add to Home Screen (iOS/Android) or install from the browser menu after
              opening this app — <code className="mono">manifest.json</code> enables a
              standalone-style shell when the browser supports it.
            </p>
            <p className="sub">
              For phone + laptop together, use one gateway URL over your LAN or a private
              tunnel; always use <strong>HTTPS</strong> if the URL is not localhost.
            </p>
          </section>
        )}

        {tab === "plugins" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Plugins — life-area context packs</h1>
              <p className="sub">
                Packs add <strong>focused guidance</strong> to the model (tone, boundaries,
                journaling patterns). They are <strong>not</strong> separate apps or
                guaranteed expert advice — combine with <strong>Permissions</strong> and
                your own judgment. Enable finance, health, travel, home, study, and more;
                or drop custom JSON packs on disk.
              </p>
            </header>
            {pluginPacksDir && (
              <p className="sub mono">
                Custom packs: <strong>{pluginPacksDir}</strong>
                {" — "}
                one <code className="mono">.json</code> file per pack (
                <code className="mono">id</code>,{" "}
                <code className="mono">systemAugmentation</code>, optional{" "}
                <code className="mono">name</code> / <code className="mono">categories</code>
                ).
              </p>
            )}
            <pre className="audit-pre" style={{ maxHeight: "140px" }}>
{`{
  "id": "my-garden",
  "name": "Garden log",
  "categories": ["home", "hobby"],
  "systemAugmentation": "Help the user track planting dates, watering notes, and seasonal tasks. No pesticide medical advice."
}`}
            </pre>
            <ul className="simple-list">
              {pluginCatalog.length === 0 && (
                <li className="fineprint">Loading plugin list…</li>
              )}
              {pluginCatalog.map((p) => (
                <li key={p.id} className="perm-card">
                  <div>
                    <h3>
                      {p.name}{" "}
                      <span className="fineprint">
                        ({p.source}) · {p.categories.join(", ")}
                      </span>
                    </h3>
                    <p className="fineprint">{p.description}</p>
                    <p className="fineprint mono">{p.id}</p>
                  </div>
                  <label className="toggle-line">
                    <input
                      type="checkbox"
                      checked={p.enabled}
                      onChange={(e) =>
                        setPluginCatalog((rows) =>
                          rows.map((x) =>
                            x.id === p.id ? { ...x, enabled: e.target.checked } : x
                          )
                        )
                      }
                    />
                    <span>Enabled</span>
                  </label>
                </li>
              ))}
            </ul>
            <div className="form-actions">
              <button
                type="button"
                className="primary"
                onClick={() => void savePluginSelection()}
              >
                Save plugin selection
              </button>
              {pluginSaveMsg && (
                <span className="fineprint">{pluginSaveMsg}</span>
              )}
            </div>
          </section>
        )}

        {tab === "permissions" && !policy && (
          <section className="panel">
            <p className="sub">Loading permissions…</p>
          </section>
        )}

        {tab === "permissions" && policy && (
          <section className="panel">
            <header className="panel-head">
              <h1>Permissions</h1>
              <p className="sub">
                <strong>Allow</strong> — runs automatically when the model asks.
                <strong> Ask</strong> — you approve each time. <strong>Deny</strong>{" "}
                — blocked; the model gets a clear refusal.
              </p>
            </header>
            <div className="perm-grid">
              {(Object.keys(PERMISSION_HELP) as (keyof Policy)[]).map((key) => (
                <div key={key} className="perm-card">
                  <div>
                    <h3>{PERMISSION_HELP[key].title}</h3>
                    <p className="fineprint">{PERMISSION_HELP[key].hint}</p>
                  </div>
                  <select
                    value={policy[key]}
                    onChange={(e) =>
                      void savePolicy({
                        ...policy,
                        [key]: e.target.value as PermissionMode,
                      })
                    }
                  >
                    <option value="allow">Allow automatically</option>
                    <option value="ask">Ask me each time</option>
                    <option value="deny">Deny</option>
                  </select>
                </div>
              ))}
            </div>
          </section>
        )}

        {tab === "profiles" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Profiles</h1>
              <p className="sub">
                Separate <strong>policy + workspace</strong> presets (e.g. work vs
                personal). Activating a profile updates the live sandbox immediately.
                Data is stored under your user <code className="mono">.chikabot</code>{" "}
                folder.
              </p>
            </header>
            <p className="sub">
              Active: <strong>{profiles[activeProfileId]?.name ?? activeProfileId}</strong>
            </p>
            <ul className="simple-list">
              {Object.entries(profiles).map(([id, p]) => (
                <li key={id} className="perm-card">
                  <div>
                    <h3>{p.name}</h3>
                    <p className="fineprint mono">
                      {id}
                      {p.workspaceRoot
                        ? ` · ${p.workspaceRoot}`
                        : " · (uses global workspace)"}
                    </p>
                  </div>
                  <div className="row-actions">
                    {id !== activeProfileId && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => void activateProfile(id)}
                      >
                        Activate
                      </button>
                    )}
                    {id === activeProfileId && (
                      <span className="fineprint">Current</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <div className="form-grid" style={{ marginTop: "1rem" }}>
              <label className="field">
                <span>New profile name</span>
                <input
                  value={newProfileName}
                  onChange={(e) => setNewProfileName(e.target.value)}
                  placeholder="e.g. Client A"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void createProfile()}
              >
                Create profile (copies current policy)
              </button>
            </div>
          </section>
        )}

        {tab === "automation" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Automation</h1>
              <p className="sub">
                <strong>Cron</strong> runs use a <strong>read-only automation</strong>{" "}
                policy slice (no writes, shell, or network) so scheduled jobs cannot
                silently take over your machine. <strong>Webhooks</strong> use the same
                restriction.
              </p>
            </header>
            <h2 className="h2">Scheduled jobs</h2>
            <div className="form-grid">
              <label className="field">
                <span>Name</span>
                <input
                  value={newJob.name}
                  onChange={(e) =>
                    setNewJob((j) => ({ ...j, name: e.target.value }))
                  }
                />
              </label>
              <label className="field">
                <span>Cron (5 fields, server local time)</span>
                <input
                  value={newJob.cronExpr}
                  onChange={(e) =>
                    setNewJob((j) => ({ ...j, cronExpr: e.target.value }))
                  }
                  placeholder="0 9 * * *"
                />
              </label>
              <label className="field">
                <span>Prompt</span>
                <textarea
                  value={newJob.prompt}
                  onChange={(e) =>
                    setNewJob((j) => ({ ...j, prompt: e.target.value }))
                  }
                  rows={3}
                  className="ta"
                />
              </label>
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={newJob.readOnlyAutomation}
                  onChange={(e) =>
                    setNewJob((j) => ({
                      ...j,
                      readOnlyAutomation: e.target.checked,
                    }))
                  }
                />
                <span>Enforce read-only automation (recommended)</span>
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void addCronJob()}
              >
                Add job
              </button>
            </div>
            <ul className="simple-list">
              {jobs.map((j) => (
                <li key={j.id} className="perm-card">
                  <div>
                    <h3>{j.name}</h3>
                    <p className="fineprint mono">
                      {j.cronExpr} · {j.enabled ? "on" : "off"} ·{" "}
                      {j.readOnlyAutomation ? "read-only" : "full policy"}
                    </p>
                    <p className="fineprint">{j.prompt}</p>
                  </div>
                  <button
                    type="button"
                    className="secondary danger"
                    onClick={() => void removeJob(j.id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>

            <h2 className="h2">Inbound webhooks</h2>
            <p className="sub">
              POST JSON <code className="mono">{"{ \"text\": \"...\" }"}</code> to{" "}
              <code className="mono">/api/hooks/inbound/&lt;token&gt;</code> on this
              server (default port 8787). Each call runs in read-only automation mode.
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => void mintWebhook()}
            >
              Mint new webhook token
            </button>
            {webhookHint && (
              <pre className="audit-pre">{webhookHint}</pre>
            )}
          </section>
        )}

        {tab === "channels" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Channels</h1>
              <p className="sub">
                Same chat engine everywhere: Slack/Discord buttons, Telegram text, LINE,
                Mattermost, or a <strong>universal HTTP bridge</strong> for anything that
                can POST JSON. The registry below includes more platforms you can add over
                time.
              </p>
            </header>
            <ul className="simple-list">
              {channelRegistry.length === 0 && (
                <li className="fineprint">Loading channel registry…</li>
              )}
              {channelRegistry.map((c) => (
                <li key={c.id} className="perm-card">
                  <div>
                    <h3>
                      {c.name}{" "}
                      <span className="fineprint">({c.status})</span>
                    </h3>
                    <p className="fineprint">{c.notes}</p>
                  </div>
                </li>
              ))}
            </ul>
            <h2 className="h2">Telegram</h2>
            <div className="form-grid">
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={telegramEnabled}
                  onChange={(e) => setTelegramEnabled(e.target.checked)}
                />
                <span>Enable Telegram bot (long polling)</span>
              </label>
              <p className="fineprint">
                Status:{" "}
                {telegramConfigured ? "token on disk" : "no token saved"} ·{" "}
                {telegramEnabled ? "enabled" : "disabled"}
              </p>
              <label className="field">
                <span>Bot token (from @BotFather)</span>
                <input
                  type="password"
                  value={telegramToken}
                  onChange={(e) => setTelegramToken(e.target.value)}
                  placeholder="Leave blank to keep existing token"
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void saveTelegramSettings()}
              >
                Save Telegram settings
              </button>
            </div>

            <h2 className="h2">Slack</h2>
            <p className="sub">
              Create a Slack app: <strong>Event Subscriptions</strong> →{" "}
              <code className="mono">https://YOUR_HOST/api/slack/events</code>
              . <strong>Interactivity</strong> →{" "}
              <code className="mono">https://YOUR_HOST/api/slack/actions</code>{" "}
              (required for Approve/Deny). Enable <strong>message.channels</strong> (and DMs if you want). Install the app to your workspace.
            </p>
            <div className="form-grid">
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={slackEnabled}
                  onChange={(e) => setSlackEnabled(e.target.checked)}
                />
                <span>Enable Slack Events API</span>
              </label>
              <p className="fineprint">
                Status:{" "}
                {slackConfigured ? "token + signing secret on disk" : "incomplete"}{" "}
                · {slackEnabled ? "enabled" : "disabled"}
              </p>
              <label className="field">
                <span>Bot User OAuth Token (xoxb-…)</span>
                <input
                  type="password"
                  value={slackBotToken}
                  onChange={(e) => setSlackBotToken(e.target.value)}
                  placeholder="Leave blank to keep existing"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>Signing secret</span>
                <input
                  type="password"
                  value={slackSigningSecret}
                  onChange={(e) => setSlackSigningSecret(e.target.value)}
                  placeholder="Leave blank to keep existing"
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void saveSlackSettings()}
              >
                Save Slack settings
              </button>
            </div>

            <h2 className="h2">Discord</h2>
            <p className="sub">
              Create a bot at the Discord Developer Portal. Enable the{" "}
              <strong>Message Content Intent</strong> (privileged) so the bot can read messages.
            </p>
            <div className="form-grid">
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={discordEnabled}
                  onChange={(e) => setDiscordEnabled(e.target.checked)}
                />
                <span>Enable Discord bot</span>
              </label>
              <p className="fineprint">
                Status:{" "}
                {discordConfigured ? "token on disk" : "no token saved"} ·{" "}
                {discordEnabled ? "enabled" : "disabled"}
              </p>
              <label className="field">
                <span>Bot token</span>
                <input
                  type="password"
                  value={discordBotToken}
                  onChange={(e) => setDiscordBotToken(e.target.value)}
                  placeholder="Leave blank to keep existing"
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void saveDiscordSettings()}
              >
                Save Discord settings
              </button>
            </div>

            <h2 className="h2">Universal HTTP bridge + Mattermost</h2>
            <p className="sub">
              Mint a <strong>bridge token</strong>, then use the same token in two URL
              patterns: generic <code className="mono">POST …/api/channels/universal/TOKEN</code>{" "}
              with body <code className="mono">{"{ \"text\": \"…\", \"thread\": \"optional-id\" }"}</code>, or
              Mattermost Outgoing Webhook →{" "}
              <code className="mono">POST …/api/channels/mattermost/TOKEN</code>. In
              Mattermost, set the integration <strong>Token</strong> field to match{" "}
              <strong>Mattermost outgoing secret</strong> below (not the bridge token).
            </p>
            <p className="fineprint">
              Bridge tokens on file: {channelBridgeCount} · Set{" "}
              <code className="mono">CHIKABOT_PUBLIC_GATEWAY</code> on the server so minted
              URLs show your public base (e.g. https://bot.example.com).
            </p>
            <button
              type="button"
              className="secondary"
              onClick={() => void mintChannelBridge()}
            >
              Mint bridge token
            </button>
            {bridgeMintHint && (
              <pre className="audit-pre">{bridgeMintHint}</pre>
            )}
            <div className="form-grid" style={{ marginTop: "1rem" }}>
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={mattermostEnabled}
                  onChange={(e) => setMattermostEnabled(e.target.checked)}
                />
                <span>Enable Mattermost outgoing webhook verification</span>
              </label>
              <p className="fineprint">
                {mattermostConfigured ? "secret + bridge token OK" : "needs outgoing secret + minted bridge URL"} ·{" "}
                {mattermostEnabled ? "on" : "off"}
              </p>
              <label className="field">
                <span>Mattermost outgoing webhook secret (Token field from MM)</span>
                <input
                  type="password"
                  value={mattermostOutgoingSecret}
                  onChange={(e) => setMattermostOutgoingSecret(e.target.value)}
                  placeholder="Leave blank to keep existing"
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void saveMattermostSettings()}
              >
                Save Mattermost settings
              </button>
            </div>

            <h2 className="h2">LINE Messaging API</h2>
            <p className="sub">
              Webhook URL:{" "}
              <code className="mono">https://YOUR_HOST/api/channels/line</code> — use
              HTTPS in production. Channel secret and channel access token from the LINE
              Developers console.
            </p>
            <div className="form-grid">
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={lineEnabled}
                  onChange={(e) => setLineEnabled(e.target.checked)}
                />
                <span>Enable LINE webhook</span>
              </label>
              <p className="fineprint">
                {lineConfigured ? "secret + token on disk" : "incomplete"} ·{" "}
                {lineEnabled ? "enabled" : "disabled"}
              </p>
              <label className="field">
                <span>Channel secret</span>
                <input
                  type="password"
                  value={lineChannelSecret}
                  onChange={(e) => setLineChannelSecret(e.target.value)}
                  placeholder="Leave blank to keep"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>Channel access token</span>
                <input
                  type="password"
                  value={lineChannelAccessToken}
                  onChange={(e) => setLineChannelAccessToken(e.target.value)}
                  placeholder="Leave blank to keep"
                  autoComplete="off"
                />
              </label>
              <button
                type="button"
                className="primary"
                onClick={() => void saveLineSettings()}
              >
                Save LINE settings
              </button>
            </div>
          </section>
        )}

        {tab === "insights" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Insights</h1>
              <p className="sub">
                Aggregated LLM usage from this machine. Provider billing still applies;
                this is for your own visibility and budgeting.
              </p>
            </header>
            {usage && (
              <div className="stat-grid">
                <div className="stat-card">
                  <div className="stat-label">Requests</div>
                  <div className="stat-val">{usage.requests}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Prompt tokens</div>
                  <div className="stat-val">{usage.promptTokens}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Completion tokens</div>
                  <div className="stat-val">{usage.completionTokens}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Total tokens</div>
                  <div className="stat-val">{usage.totalTokens}</div>
                </div>
              </div>
            )}
            <h2 className="h2" style={{ marginTop: "1.5rem" }}>
              ML / platform scope
            </h2>
            <p className="sub">
              What this gateway implements vs what still belongs in external training / MLOps stacks.
            </p>
            {mlScope && (
              <pre className="audit-pre">{JSON.stringify(mlScope, null, 2)}</pre>
            )}
            <h2 className="h2" style={{ marginTop: "1.5rem" }}>
              RAG eval suite
            </h2>
            <p className="sub">
              Golden tests in <code className="mono">eval/cases.json</code> under your data dir.
              Automated runs use <code className="mono">OPENAI_API_KEY</code> on the server (not the UI session key).
            </p>
            <div className="row-actions" style={{ marginBottom: "0.75rem" }}>
              <button
                type="button"
                className="secondary"
                disabled={evalBusy}
                onClick={() => {
                  void (async () => {
                    setEvalBusy(true);
                    setEvalRunOut(null);
                    const r = await authFetch("/api/eval/run", { method: "POST" });
                    const d = (await r.json()) as Record<string, unknown>;
                    setEvalRunOut(d);
                    setEvalBusy(false);
                  })();
                }}
              >
                {evalBusy ? "Running…" : "Run RAG eval suite"}
              </button>
            </div>
            {evalRunOut && (
              <pre className="audit-pre">{JSON.stringify(evalRunOut, null, 2)}</pre>
            )}
            <h2 className="h2" style={{ marginTop: "1.5rem" }}>
              Raw insights payload
            </h2>
            {insights && (
              <pre className="audit-pre">
                {JSON.stringify(insights, null, 2)}
              </pre>
            )}
          </section>
        )}

        {tab === "audit" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Audit log</h1>
              <p className="sub">
                Append-only JSON events: chats, tool runs, denials, settings, and
                automation. Stored next to your <code className="mono">state.json</code>.
              </p>
            </header>
            <div className="audit-scroll">
              {auditEvents.length === 0 && (
                <p className="fineprint">No events yet.</p>
              )}
              {auditEvents.map((ev, i) => (
                <pre key={i} className="audit-line">
                  {JSON.stringify(ev)}
                </pre>
              ))}
            </div>
          </section>
        )}

        {tab === "settings" && (
          <section className="panel">
            <header className="panel-head">
              <h1>Settings</h1>
              <p className="sub">
                Keys stay in server memory unless you use{" "}
                <code className="mono">OPENAI_API_KEY</code> in the environment.
                Workspace and model defaults persist under{" "}
                <code className="mono">~/.chikabot/state.json</code>.
              </p>
            </header>
            <h2 className="h2">Security & remote access</h2>
            <p className="sub">
              Put <strong>HTTPS</strong> in front (Caddy, nginx, Cloudflare Tunnel) before
              exposing this UI on the public internet. Scripts can pass{" "}
              <code className="mono">X-ChikaBot-Gateway-Secret</code> instead of a session
              token. Env <code className="mono">CHIKABOT_GATEWAY_SECRET</code> is hashed into{" "}
              <code className="mono">state.json</code> once on first boot.
            </p>
            {gatewayAuthEnabled ? (
              <div className="form-grid" style={{ marginBottom: "1.25rem" }}>
                <p className="fineprint">
                  Gateway lock is <strong>on</strong>. Your session lives in{" "}
                  <code className="mono">sessionStorage</code> until you log out.
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => logoutGateway()}
                >
                  Log out
                </button>
                <h3 className="h2">Pair another device</h3>
                <p className="sub">
                  Creates a 6-digit code (5 minutes). On the other device, open this app,
                  choose <strong>Pair device</strong>, and enter the Pair ID and code.
                </p>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void createPairingCode()}
                >
                  Generate pairing code
                </button>
                {pairOut && (
                  <pre className="audit-pre">
                    Pair ID: {pairOut.pairId}
                    {"\n"}
                    Code: {pairOut.code}
                  </pre>
                )}
              </div>
            ) : (
              <div className="form-grid" style={{ marginBottom: "1.25rem" }}>
                <p className="fineprint">
                  No gateway password yet — anyone who can reach this server can use the
                  API. Set a password below (or start the server with{" "}
                  <code className="mono">CHIKABOT_GATEWAY_SECRET</code> once).
                </p>
                <label className="field">
                  <span>New gateway password (min 12 characters)</span>
                  <input
                    type="password"
                    value={newGwPass}
                    onChange={(e) => setNewGwPass(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
                <label className="field">
                  <span>Confirm password</span>
                  <input
                    type="password"
                    value={newGwPass2}
                    onChange={(e) => setNewGwPass2(e.target.value)}
                    autoComplete="new-password"
                  />
                </label>
                <button
                  type="button"
                  className="primary"
                  onClick={() => void enableGatewayLock()}
                >
                  Enable gateway lock
                </button>
              </div>
            )}
            <h2 className="h2">Model & workspace</h2>
            <div className="form-grid">
              <label className="field">
                <span>OpenAI-compatible API key</span>
                <input
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-… (stored in memory for this session)"
                  autoComplete="off"
                />
              </label>
              <label className="field">
                <span>Base URL</span>
                <input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </label>
              <label className="field">
                <span>Model</span>
                <input value={model} onChange={(e) => setModel(e.target.value)} />
              </label>
              <label className="field">
                <span>Model presets (one per line — saved for quick switch)</span>
                <textarea
                  className="ta"
                  value={modelPresetsText}
                  onChange={(e) => setModelPresetsText(e.target.value)}
                  rows={3}
                  placeholder={"gpt-4o-mini\ngpt-4o"}
                />
              </label>
              <p className="fineprint" style={{ marginTop: "-0.5rem" }}>
                Quick pick (sets the model field; save to persist presets):
              </p>
              <div className="row-actions" style={{ flexWrap: "wrap", maxWidth: "560px" }}>
                {modelPresetsText
                  .split(/[\n,]+/)
                  .map((x) => x.trim())
                  .filter(Boolean)
                  .slice(0, 12)
                  .map((m) => (
                    <button
                      key={m}
                      type="button"
                      className="secondary"
                      onClick={() => setModel(m)}
                    >
                      {m}
                    </button>
                  ))}
              </div>
              <label className="field">
                <span>
                  Fallback models (comma-separated — retries on 429 / 5xx / network errors)
                </span>
                <input
                  value={fallbackModelsLine}
                  onChange={(e) => setFallbackModelsLine(e.target.value)}
                  placeholder="e.g. gpt-4o-mini, gpt-4o"
                />
              </label>
              <label className="field" style={{ flexDirection: "row", alignItems: "center", gap: "0.5rem" }}>
                <input
                  type="checkbox"
                  checked={ragLlmRerank}
                  onChange={(e) => setRagLlmRerank(e.target.checked)}
                />
                <span>RAG: LLM rerank after embedding retrieval (extra chat completion per query)</span>
              </label>
              <label className="field">
                <span>RAG rerank model (optional — blank uses primary model above)</span>
                <input
                  value={ragRerankModel}
                  onChange={(e) => setRagRerankModel(e.target.value)}
                  placeholder="e.g. gpt-4o-mini"
                />
              </label>
              <p className="fineprint" style={{ marginTop: "-0.35rem" }}>
                Env overrides: <code className="mono">CHIKABOT_RAG_LLM_RERANK=1</code>,{" "}
                <code className="mono">CHIKABOT_RERANK_MODEL</code>.
              </p>
              <label className="field">
                <span>Workspace folder (absolute path)</span>
                <input
                  value={workspaceRoot}
                  onChange={(e) => setWorkspaceRoot(e.target.value)}
                  placeholder="e.g. C:\\Users\\you\\chikabot-workspace"
                />
              </label>
              <div className="form-actions">
                <button type="button" className="primary" onClick={() => void saveSettings()}>
                  Save settings
                </button>
                {saveMsg && <span className="fineprint">{saveMsg}</span>}
              </div>
            </div>
          </section>
        )}
      </main>

      <style>{`
        .layout {
          display: grid;
          grid-template-columns: 280px 1fr;
          min-height: 100vh;
        }
        .sidebar {
          border-right: 1px solid var(--border);
          background: var(--surface);
          padding: 1.25rem;
          display: flex;
          flex-direction: column;
          gap: 1.25rem;
        }
        .brand {
          display: flex;
          gap: 0.75rem;
          align-items: center;
        }
        .logo {
          font-size: 1.75rem;
          color: var(--accent);
        }
        .brand-name {
          font-weight: 700;
          letter-spacing: -0.02em;
        }
        .brand-tag {
          font-size: 0.8rem;
          color: var(--muted);
        }
        .nav {
          display: flex;
          flex-direction: column;
          gap: 0.35rem;
        }
        .nav-btn {
          text-align: left;
          padding: 0.6rem 0.75rem;
          border-radius: 8px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--text);
          cursor: pointer;
          font-size: 0.95rem;
        }
        .nav-btn:hover {
          background: var(--surface2);
        }
        .nav-btn.active {
          border-color: var(--border);
          background: var(--surface2);
        }
        .sidebar-foot {
          margin-top: auto;
          display: flex;
          flex-direction: column;
          gap: 0.75rem;
        }
        .pill {
          font-size: 0.75rem;
          padding: 0.35rem 0.6rem;
          border-radius: 999px;
          width: fit-content;
          border: 1px solid var(--border);
        }
        .pill.ok {
          border-color: #065f46;
          color: var(--accent);
          background: rgba(110, 231, 183, 0.08);
        }
        .pill.warn {
          border-color: #92400e;
          color: var(--warn);
          background: rgba(251, 191, 36, 0.08);
        }
        .fineprint {
          font-size: 0.78rem;
          color: var(--muted);
          line-height: 1.45;
          margin: 0;
        }
        .main {
          padding: 1.75rem 2rem 2.5rem;
          max-width: 920px;
        }
        .panel-head h1 {
          margin: 0 0 0.35rem;
          font-size: 1.5rem;
          letter-spacing: -0.02em;
        }
        .sub {
          margin: 0 0 1rem;
          color: var(--muted);
          font-size: 0.92rem;
          line-height: 1.5;
        }
        .sub strong {
          color: var(--text);
          margin-right: 0.35rem;
        }
        .messages {
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
          margin-bottom: 1rem;
          max-height: 48vh;
          overflow: auto;
          padding-right: 0.25rem;
        }
        .bubble {
          padding: 0.75rem 1rem;
          border-radius: 12px;
          line-height: 1.5;
          font-size: 0.95rem;
          white-space: pre-wrap;
        }
        .bubble.user {
          align-self: flex-end;
          background: var(--surface2);
          border: 1px solid var(--border);
          max-width: 85%;
        }
        .bubble.assistant {
          align-self: flex-start;
          background: #121826;
          border: 1px solid #243044;
          max-width: 92%;
        }
        .bubble.system {
          align-self: stretch;
          border: 1px dashed var(--warn);
          color: var(--warn);
          background: rgba(251, 191, 36, 0.06);
        }
        .approval-card {
          border: 1px solid var(--border);
          background: var(--surface);
          border-radius: 14px;
          padding: 1rem 1.1rem;
          margin-bottom: 1rem;
        }
        .approval-card h2 {
          margin: 0 0 0.35rem;
          font-size: 1.05rem;
        }
        .approval-list {
          list-style: none;
          padding: 0;
          margin: 0.75rem 0 1rem;
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
        }
        .approval-item {
          display: flex;
          justify-content: space-between;
          gap: 1rem;
          align-items: center;
          padding: 0.65rem 0.75rem;
          border-radius: 10px;
          background: var(--surface2);
          border: 1px solid var(--border);
        }
        .approval-title {
          font-weight: 600;
          font-size: 0.9rem;
        }
        .approval-preview {
          display: block;
          margin-top: 0.35rem;
          font-family: var(--mono);
          font-size: 0.78rem;
          color: var(--muted);
          word-break: break-all;
        }
        .toggle {
          display: flex;
          align-items: center;
          gap: 0.45rem;
          font-size: 0.85rem;
          color: var(--muted);
          white-space: nowrap;
        }
        .composer {
          display: grid;
          grid-template-columns: 1fr auto;
          gap: 0.75rem;
          align-items: end;
        }
        .composer textarea {
          width: 100%;
          resize: vertical;
          min-height: 64px;
          padding: 0.75rem 0.85rem;
          border-radius: 12px;
          border: 1px solid var(--border);
          background: var(--surface);
          color: var(--text);
        }
        .primary {
          padding: 0.65rem 1.1rem;
          border-radius: 10px;
          border: none;
          background: linear-gradient(135deg, var(--accent-dim), #059669);
          color: #042f1f;
          font-weight: 600;
          cursor: pointer;
        }
        .primary:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        .perm-grid {
          display: flex;
          flex-direction: column;
          gap: 0.75rem;
        }
        .perm-card {
          display: flex;
          justify-content: space-between;
          gap: 1rem;
          align-items: center;
          padding: 1rem 1.1rem;
          border-radius: 12px;
          border: 1px solid var(--border);
          background: var(--surface);
        }
        .perm-card h3 {
          margin: 0 0 0.35rem;
          font-size: 0.98rem;
        }
        .perm-card select {
          min-width: 200px;
          padding: 0.45rem 0.6rem;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--surface2);
          color: var(--text);
        }
        .form-grid {
          display: flex;
          flex-direction: column;
          gap: 1rem;
          max-width: 560px;
        }
        .field span {
          display: block;
          font-size: 0.85rem;
          color: var(--muted);
          margin-bottom: 0.35rem;
        }
        .field input {
          width: 100%;
          padding: 0.55rem 0.65rem;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--surface);
          color: var(--text);
        }
        .form-actions {
          display: flex;
          align-items: center;
          gap: 0.75rem;
        }
        .mono {
          font-family: var(--mono);
          font-size: 0.8rem;
        }
        .simple-list {
          list-style: none;
          padding: 0;
          margin: 0;
          display: flex;
          flex-direction: column;
          gap: 0.65rem;
        }
        .h2 {
          font-size: 1.05rem;
          margin: 1.25rem 0 0.5rem;
        }
        .stat-grid {
          display: grid;
          grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
          gap: 0.75rem;
          margin-bottom: 1rem;
        }
        .stat-card {
          padding: 0.85rem;
          border-radius: 10px;
          border: 1px solid var(--border);
          background: var(--surface);
        }
        .stat-label {
          font-size: 0.75rem;
          color: var(--muted);
        }
        .stat-val {
          font-size: 1.35rem;
          font-weight: 700;
          margin-top: 0.25rem;
        }
        .secondary {
          padding: 0.5rem 0.85rem;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--surface2);
          color: var(--text);
          cursor: pointer;
          font-size: 0.88rem;
        }
        .secondary.danger {
          border-color: #7f1d1d;
          color: var(--danger);
        }
        .row-actions {
          display: flex;
          align-items: center;
          gap: 0.5rem;
        }
        .toggle-line {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          font-size: 0.9rem;
          color: var(--muted);
        }
        .ta {
          width: 100%;
          min-height: 72px;
          padding: 0.65rem;
          border-radius: 8px;
          border: 1px solid var(--border);
          background: var(--surface);
          color: var(--text);
          font-family: inherit;
        }
        .audit-pre {
          margin-top: 0.75rem;
          padding: 0.75rem;
          border-radius: 10px;
          background: #0a0d12;
          border: 1px solid var(--border);
          font-family: var(--mono);
          font-size: 0.72rem;
          overflow: auto;
          max-height: 320px;
          white-space: pre-wrap;
        }
        .audit-scroll {
          max-height: 70vh;
          overflow: auto;
        }
        .audit-line {
          margin: 0 0 0.35rem;
          padding: 0.45rem 0.5rem;
          border-radius: 6px;
          background: var(--surface2);
          font-family: var(--mono);
          font-size: 0.7rem;
          white-space: pre-wrap;
        }
        .disclaimer-box {
          padding: 1rem 1.1rem;
          border-radius: 12px;
          border: 1px solid #92400e;
          background: rgba(251, 191, 36, 0.08);
          color: var(--text);
          font-size: 0.9rem;
          line-height: 1.55;
          margin-bottom: 1rem;
        }
        @media (max-width: 840px) {
          .layout {
            grid-template-columns: 1fr;
          }
          .sidebar {
            flex-direction: row;
            flex-wrap: wrap;
            align-items: center;
          }
          .nav {
            flex-direction: row;
            flex-wrap: wrap;
            max-height: 180px;
            overflow-y: auto;
          }
          .sidebar-foot {
            width: 100%;
          }
        }
      `}</style>
    </div>
  );
}
