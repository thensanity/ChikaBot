import http from "node:http";
import cors from "cors";
import express from "express";
import rateLimit from "express-rate-limit";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { appendAudit } from "./audit.js";
import { readAudit } from "./audit.js";
import { CHANNELS } from "./channels/registry.js";
import { getPluginCatalogForApi } from "./plugins/catalog.js";
import {
  startDiscordIfConfigured,
  stopDiscord,
} from "./channels/discord.js";
import { mountSlackIfConfigured, stopSlack } from "./channels/slack.js";
import {
  handleMattermostOutgoing,
  handleUniversalBridge,
} from "./channels/httpIngress.js";
import { handleLineWebhook } from "./channels/line.js";
import {
  startTelegramIfConfigured,
  stopTelegram,
} from "./channels/telegram.js";
import {
  getStore,
  loadStore,
  newWebhookToken,
  patchStore,
  upsertDevice,
  type CronJob,
} from "./data/store.js";
import { loadEvalCases, saveEvalCases, type EvalCase } from "./eval/cases.js";
import { runRagEvalSuite } from "./eval/run.js";
import { ML_SCOPE } from "./ml/scope.js";
import { PolicySchema } from "./policy.js";
import { reloadCronJobs } from "./scheduler.js";
import {
  applyStoreToSession,
  getState,
  resolveApprovals,
  runChatTurn,
  setLlm,
  setPolicy,
  setWorkspaceRoot,
} from "./session.js";
import {
  consumePairingCode,
  createPairingChallenge,
  createSession,
  gatewayAuthMiddleware,
  hashGatewaySecret,
  isAuthEnabled,
  migrateEnvGatewaySecret,
  SESSION_TTL_SEC,
  validateSession,
  verifyGatewaySecret,
} from "./auth.js";
import { parse as parseUrl } from "node:url";

const PORT = Number(process.env.CHIKABOT_PORT ?? 8787);
const PUBLIC_DASHBOARD =
  process.env.CHIKABOT_PUBLIC_URL?.trim() || `http://127.0.0.1:5173`;

loadStore();
migrateEnvGatewaySecret();
applyStoreToSession();
reloadCronJobs();
void startTelegramIfConfigured(PUBLIC_DASHBOARD).catch((e) =>
  console.error("[ChikaBot] Telegram failed to start:", e)
);
void startDiscordIfConfigured().catch((e) =>
  console.error("[ChikaBot] Discord failed to start:", e)
);

const app = express();
app.use(cors({ origin: true }));

const slackMount = express.Router();
app.use("/api/slack", slackMount);
mountSlackIfConfigured(slackMount);

app.post(
  "/api/channels/line",
  express.raw({ type: "*/*" }),
  (req, res, next) => {
    void handleLineWebhook(req, res).catch(next);
  }
);

app.use(express.json({ limit: "2mb" }));

app.post("/api/channels/universal/:token", (req, res, next) => {
  void handleUniversalBridge(req, res).catch(next);
});
app.post("/api/channels/mattermost/:token", (req, res, next) => {
  void handleMattermostOutgoing(req, res).catch(next);
});

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const url = req.originalUrl ?? "";
    return (
      url.includes("/api/slack") ||
      url.includes("/api/hooks/inbound") ||
      url.includes("/api/auth/") ||
      /\/api\/channels\/(universal|mattermost)\//.test(url) ||
      url.includes("/api/channels/line")
    );
  },
});
app.use(apiLimiter);

app.get("/api/ping", (_req, res) => {
  res.json({ ok: true, authEnabled: isAuthEnabled() });
});

app.get("/api/auth/status", (_req, res) => {
  res.json({
    authEnabled: isAuthEnabled(),
    needsBootstrap: !isAuthEnabled(),
    sessionTtlSec: SESSION_TTL_SEC,
  });
});

app.post("/api/auth/bootstrap", (req, res) => {
  if (isAuthEnabled()) {
    res.status(400).json({ error: "Gateway password is already set" });
    return;
  }
  const parsed = z
    .object({ secret: z.string().min(12).max(256) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: "Choose a password of at least 12 characters",
    });
    return;
  }
  patchStore({ gatewaySecretHash: hashGatewaySecret(parsed.data.secret) });
  appendAudit({ type: "auth_bootstrap" });
  const token = createSession();
  res.json({
    ok: true,
    token,
    expiresInSec: SESSION_TTL_SEC,
  });
});

app.post("/api/auth/login", (req, res) => {
  if (!isAuthEnabled()) {
    res.status(400).json({
      error: "Gateway not configured — open this URL from the machine running ChikaBot to set a password first",
    });
    return;
  }
  const parsed = z
    .object({ secret: z.string().min(1).max(256) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const hash = getStore().gatewaySecretHash;
  if (!hash || !verifyGatewaySecret(parsed.data.secret, hash)) {
    appendAudit({ type: "auth_login_failed" });
    res.status(401).json({ error: "Invalid password" });
    return;
  }
  appendAudit({ type: "auth_login_ok" });
  res.json({
    ok: true,
    token: createSession(),
    expiresInSec: SESSION_TTL_SEC,
  });
});

app.post("/api/auth/pair/consume", (req, res) => {
  const parsed = z
    .object({
      pairId: z.string().min(1),
      code: z.string().min(6).max(6),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  if (!consumePairingCode(parsed.data.pairId, parsed.data.code)) {
    res.status(401).json({ error: "Invalid or expired pairing code" });
    return;
  }
  appendAudit({ type: "auth_pair_ok" });
  res.json({
    ok: true,
    token: createSession(),
    expiresInSec: SESSION_TTL_SEC,
  });
});

app.use(gatewayAuthMiddleware);

app.post("/api/auth/pair/create", (_req, res) => {
  const { pairId, code } = createPairingChallenge();
  appendAudit({ type: "pairing_created", pairIdTail: pairId.slice(-6) });
  res.json({ pairId, code, expiresInSec: 300 });
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, ...getState(), authEnabled: isAuthEnabled() });
});

app.get("/api/settings", (_req, res) => {
  res.json(getState());
});

app.get("/api/insights", (_req, res) => {
  const st = getStore();
  res.json({
    usage: st.usage,
    dataDir: getState().dataDir,
    jobsEnabled: st.jobs.filter((j) => j.enabled).length,
    channels: CHANNELS,
  });
});

app.get("/api/ml-scope", (_req, res) => {
  res.json(ML_SCOPE);
});

const EvalCasesPut = z.object({
  cases: z
    .array(
      z.object({
        id: z.string().min(1).max(80),
        query: z.string().min(1).max(4000),
        expectContains: z.array(z.string().max(500)).max(20).optional(),
      })
    )
    .max(200),
});

app.get("/api/eval/cases", (_req, res) => {
  res.json({ cases: loadEvalCases() });
});

app.put("/api/eval/cases", (req, res) => {
  const p = EvalCasesPut.safeParse(req.body);
  if (!p.success) {
    res.status(400).json({ error: p.error.flatten() });
    return;
  }
  saveEvalCases(p.data.cases as EvalCase[]);
  res.json({ ok: true, cases: loadEvalCases() });
});

app.post("/api/eval/run", async (_req, res) => {
  try {
    const out = await runRagEvalSuite();
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

app.get("/api/audit", (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  res.json({ events: readAudit(limit) });
});

app.get("/api/channels/registry", (_req, res) => {
  res.json({ channels: CHANNELS });
});

app.get("/api/plugins", (_req, res) => {
  const st = getStore();
  const dataDir = getState().dataDir;
  res.json({
    plugins: getPluginCatalogForApi(st.enabledPlugins ?? []),
    userPacksDirectory: `${dataDir}/plugins`,
  });
});

const DeviceHeartbeat = z.object({
  deviceId: z.string().min(8),
  name: z.string().min(1).max(120),
  lastTab: z.string().max(48).optional(),
  userAgent: z.string().max(500).optional(),
});

app.post("/api/devices/heartbeat", (req, res) => {
  const parsed = DeviceHeartbeat.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  upsertDevice({
    id: parsed.data.deviceId,
    name: parsed.data.name,
    lastTab: parsed.data.lastTab,
    userAgent: parsed.data.userAgent,
  });
  res.json({ ok: true, devices: getStore().devices });
});

app.get("/api/devices", (_req, res) => {
  res.json({ devices: getStore().devices });
});

const UpdateSettings = z.object({
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
  model: z.string().optional(),
  workspaceRoot: z.string().optional(),
  policy: PolicySchema.partial().optional(),
  telegramBotToken: z.string().optional(),
  telegramEnabled: z.boolean().optional(),
  slackBotToken: z.string().optional(),
  slackSigningSecret: z.string().optional(),
  slackEnabled: z.boolean().optional(),
  discordBotToken: z.string().optional(),
  discordEnabled: z.boolean().optional(),
  modelPresets: z.array(z.string().min(1).max(160)).max(16).optional(),
  fallbackModels: z.array(z.string().min(1).max(160)).max(6).optional(),
  enabledPlugins: z.array(z.string().min(1).max(64)).max(48).optional(),
  mattermostEnabled: z.boolean().optional(),
  mattermostOutgoingSecret: z.string().optional(),
  lineChannelSecret: z.string().optional(),
  lineChannelAccessToken: z.string().optional(),
  lineEnabled: z.boolean().optional(),
  ragLlmRerank: z.boolean().optional(),
  ragRerankModel: z.string().max(160).optional(),
});

app.post("/api/settings", (req, res) => {
  const parsed = UpdateSettings.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const b = parsed.data;
  const st = getStore();

  if (b.workspaceRoot !== undefined) {
    const resolved = b.workspaceRoot.trim()
      ? b.workspaceRoot
      : st.workspaceRoot;
    patchStore({ workspaceRoot: resolved });
    setWorkspaceRoot(resolved);
  }

  if (b.policy) {
    const nextPolicy = PolicySchema.parse({ ...st.policy, ...b.policy });
    const profs = { ...st.profiles };
    const pid = st.activeProfileId;
    if (profs[pid]) {
      profs[pid] = {
        ...profs[pid],
        policy: PolicySchema.parse({ ...profs[pid].policy, ...b.policy }),
      };
    }
    patchStore({ policy: nextPolicy, profiles: profs });
    setPolicy(b.policy);
  }

  if (b.model !== undefined || b.baseUrl !== undefined) {
    patchStore({
      model: b.model ?? st.model,
      baseUrl: b.baseUrl ?? st.baseUrl,
    });
  }

  if (b.telegramBotToken !== undefined || b.telegramEnabled !== undefined) {
    patchStore({
      telegramBotToken:
        b.telegramBotToken !== undefined
          ? b.telegramBotToken
          : st.telegramBotToken,
      telegramEnabled:
        b.telegramEnabled !== undefined
          ? b.telegramEnabled
          : st.telegramEnabled,
    });
  }

  if (
    b.slackBotToken !== undefined ||
    b.slackSigningSecret !== undefined ||
    b.slackEnabled !== undefined
  ) {
    patchStore({
      slackBotToken:
        b.slackBotToken !== undefined ? b.slackBotToken : st.slackBotToken,
      slackSigningSecret:
        b.slackSigningSecret !== undefined
          ? b.slackSigningSecret
          : st.slackSigningSecret,
      slackEnabled:
        b.slackEnabled !== undefined ? b.slackEnabled : st.slackEnabled,
    });
  }

  if (b.discordBotToken !== undefined || b.discordEnabled !== undefined) {
    patchStore({
      discordBotToken:
        b.discordBotToken !== undefined
          ? b.discordBotToken
          : st.discordBotToken,
      discordEnabled:
        b.discordEnabled !== undefined
          ? b.discordEnabled
          : st.discordEnabled,
    });
  }

  if (b.modelPresets !== undefined) {
    patchStore({ modelPresets: b.modelPresets });
  }
  if (b.fallbackModels !== undefined) {
    patchStore({ fallbackModels: b.fallbackModels });
  }

  if (b.ragLlmRerank !== undefined || b.ragRerankModel !== undefined) {
    patchStore({
      ragLlmRerank:
        b.ragLlmRerank !== undefined ? b.ragLlmRerank : st.ragLlmRerank,
      ragRerankModel:
        b.ragRerankModel !== undefined
          ? b.ragRerankModel
          : st.ragRerankModel,
    });
  }

  if (b.enabledPlugins !== undefined) {
    patchStore({ enabledPlugins: b.enabledPlugins });
  }

  if (
    b.mattermostEnabled !== undefined ||
    b.mattermostOutgoingSecret !== undefined
  ) {
    patchStore({
      mattermostEnabled:
        b.mattermostEnabled !== undefined
          ? b.mattermostEnabled
          : st.mattermostEnabled,
      mattermostOutgoingSecret:
        b.mattermostOutgoingSecret !== undefined
          ? b.mattermostOutgoingSecret
          : st.mattermostOutgoingSecret,
    });
  }

  if (
    b.lineChannelSecret !== undefined ||
    b.lineChannelAccessToken !== undefined ||
    b.lineEnabled !== undefined
  ) {
    patchStore({
      lineChannelSecret:
        b.lineChannelSecret !== undefined
          ? b.lineChannelSecret
          : st.lineChannelSecret,
      lineChannelAccessToken:
        b.lineChannelAccessToken !== undefined
          ? b.lineChannelAccessToken
          : st.lineChannelAccessToken,
      lineEnabled:
        b.lineEnabled !== undefined ? b.lineEnabled : st.lineEnabled,
    });
  }

  applyStoreToSession();

  const state = getState();
  if (
    b.apiKey !== undefined ||
    b.baseUrl !== undefined ||
    b.model !== undefined
  ) {
    const st2 = getStore();
    const key = b.apiKey ?? process.env.OPENAI_API_KEY ?? "";
    const baseUrl =
      b.baseUrl ??
      st2.baseUrl ??
      process.env.OPENAI_BASE_URL ??
      "https://api.openai.com/v1";
    const model = b.model ?? state.model ?? "gpt-4o-mini";
    if (key) {
      setLlm({ apiKey: key, baseUrl, model });
    } else if (b.apiKey !== undefined && !b.apiKey) {
      setLlm(null);
    }
  }

  stopTelegram();
  stopSlack();
  slackMount.stack.splice(0);
  mountSlackIfConfigured(slackMount);
  void startTelegramIfConfigured(PUBLIC_DASHBOARD).catch((e) =>
    console.error("[ChikaBot] Telegram:", e)
  );
  void stopDiscord()
    .then(() => startDiscordIfConfigured())
    .catch((e) => console.error("[ChikaBot] Discord:", e));
  reloadCronJobs();

  appendAudit({ type: "settings_updated", keys: Object.keys(b) });
  res.json(getState());
});

const ActivateProfile = z.object({ profileId: z.string().min(1) });

app.post("/api/profiles/activate", (req, res) => {
  const parsed = ActivateProfile.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const st = getStore();
  if (!st.profiles[parsed.data.profileId]) {
    res.status(404).json({ error: "Unknown profile" });
    return;
  }
  patchStore({ activeProfileId: parsed.data.profileId });
  applyStoreToSession();
  appendAudit({ type: "profile_activated", profileId: parsed.data.profileId });
  res.json(getState());
});

const NewProfile = z.object({
  name: z.string().min(1),
  workspaceRoot: z.string().optional(),
});

app.post("/api/profiles", (req, res) => {
  const parsed = NewProfile.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const st = getStore();
  const id = `p_${Date.now().toString(36)}`;
  const profs = {
    ...st.profiles,
    [id]: {
      name: parsed.data.name,
      workspaceRoot: parsed.data.workspaceRoot?.trim() ?? "",
      policy: { ...st.policy },
    },
  };
  patchStore({ profiles: profs, activeProfileId: id });
  applyStoreToSession();
  res.json(getState());
});

const PatchProfile = z.object({
  name: z.string().optional(),
  workspaceRoot: z.string().optional(),
  policy: PolicySchema.partial().optional(),
});

app.patch("/api/profiles/:id", (req, res) => {
  const parsed = PatchProfile.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const st = getStore();
  const id = req.params.id;
  const p = st.profiles[id];
  if (!p) {
    res.status(404).json({ error: "Unknown profile" });
    return;
  }
  const next = {
    ...p,
    ...parsed.data,
    policy: parsed.data.policy
      ? PolicySchema.parse({ ...p.policy, ...parsed.data.policy })
      : p.policy,
  };
  patchStore({ profiles: { ...st.profiles, [id]: next } });
  if (id === st.activeProfileId) {
    applyStoreToSession();
  }
  res.json(getState());
});

app.delete("/api/profiles/:id", (req, res) => {
  const st = getStore();
  const id = req.params.id;
  if (id === "default") {
    res.status(400).json({ error: "Cannot delete default profile" });
    return;
  }
  if (!st.profiles[id]) {
    res.status(404).json({ error: "Unknown profile" });
    return;
  }
  const { [id]: _, ...rest } = st.profiles;
  const nextActive =
    st.activeProfileId === id ? "default" : st.activeProfileId;
  patchStore({ profiles: rest, activeProfileId: nextActive });
  applyStoreToSession();
  res.json(getState());
});

app.get("/api/jobs", (_req, res) => {
  res.json({ jobs: getStore().jobs });
});

const JobBody = z.object({
  name: z.string().min(1),
  cronExpr: z.string().min(1),
  prompt: z.string().min(1),
  enabled: z.boolean().optional(),
  readOnlyAutomation: z.boolean().optional(),
});

app.post("/api/jobs", (req, res) => {
  const parsed = JobBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const st = getStore();
  const job: CronJob = {
    id: `job_${Date.now().toString(36)}`,
    name: parsed.data.name,
    cronExpr: parsed.data.cronExpr,
    prompt: parsed.data.prompt,
    enabled: parsed.data.enabled !== false,
    readOnlyAutomation: parsed.data.readOnlyAutomation !== false,
  };
  patchStore({ jobs: [...st.jobs, job] });
  reloadCronJobs();
  appendAudit({ type: "job_created", jobId: job.id });
  res.json({ jobs: getStore().jobs });
});

app.delete("/api/jobs/:id", (req, res) => {
  const st = getStore();
  const jobs = st.jobs.filter((j) => j.id !== req.params.id);
  patchStore({ jobs });
  reloadCronJobs();
  res.json({ jobs });
});

const PatchJob = JobBody.partial();

app.patch("/api/jobs/:id", (req, res) => {
  const parsed = PatchJob.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  const st = getStore();
  const jobs = st.jobs.map((j) =>
    j.id === req.params.id ? { ...j, ...parsed.data } : j
  );
  patchStore({ jobs: jobs as CronJob[] });
  reloadCronJobs();
  res.json({ jobs: getStore().jobs });
});

app.post("/api/webhooks/tokens", (_req, res) => {
  const tok = newWebhookToken();
  const st = getStore();
  patchStore({ webhookInboundTokens: [...st.webhookInboundTokens, tok] });
  appendAudit({ type: "webhook_token_created" });
  res.json({ token: tok, hint: `POST /api/hooks/inbound/${tok}` });
});

app.get("/api/webhooks/tokens", (_req, res) => {
  const st = getStore();
  res.json({
    count: st.webhookInboundTokens.length,
    tokens: st.webhookInboundTokens.map(
      (t) => `${t.slice(0, 6)}…${t.slice(-4)}`
    ),
  });
});

app.post("/api/channels/bridge/tokens", (_req, res) => {
  const tok = newWebhookToken();
  const st = getStore();
  patchStore({ channelBridgeTokens: [...st.channelBridgeTokens, tok] });
  appendAudit({ type: "channel_bridge_token_created" });
  const host = process.env.CHIKABOT_PUBLIC_GATEWAY?.trim() || "";
  const base =
    host.replace(/\/$/, "") ||
    `http://127.0.0.1:${Number(process.env.CHIKABOT_PORT ?? 8787)}`;
  res.json({
    token: tok,
    postUniversal: `${base}/api/channels/universal/${tok}`,
    postMattermost: `${base}/api/channels/mattermost/${tok}`,
    hint: "Use the same token in both URLs. For Mattermost, set the integration Token field to match mattermostOutgoingSecret in Settings.",
  });
});

app.get("/api/channels/bridge/tokens", (_req, res) => {
  const st = getStore();
  res.json({
    count: st.channelBridgeTokens.length,
    tokens: st.channelBridgeTokens.map(
      (t) => `${t.slice(0, 6)}…${t.slice(-4)}`
    ),
  });
});

app.post("/api/hooks/inbound/:token", async (req, res) => {
  const st = getStore();
  const token = req.params.token;
  if (!st.webhookInboundTokens.includes(token)) {
    res.status(404).json({ error: "Unknown token" });
    return;
  }
  let text = "";
  if (typeof req.body === "string") {
    text = req.body;
  } else if (req.body && typeof req.body === "object") {
    text = String(
      (req.body as { text?: string; message?: string }).text ??
        (req.body as { message?: string }).message ??
        JSON.stringify(req.body)
    );
  }
  text = text.trim();
  if (!text) {
    res.status(400).json({ error: "Provide text or JSON { text }" });
    return;
  }
  try {
    const out = await runChatTurn(`hook:${token.slice(0, 8)}`, text, {
      automationReadOnly: true,
      source: "webhook",
    });
    appendAudit({ type: "webhook_inbound", tokenTail: token.slice(-6) });
    res.json({
      assistantText: out.assistantText,
      needsResolution: out.needsResolution,
      pendingCount: out.pendingApprovals?.length ?? 0,
    });
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : String(e),
    });
  }
});

const ChatBody = z
  .object({
    sessionId: z.string(),
    message: z.string().max(100_000).optional().default(""),
    images: z.array(z.string().max(15_000_000)).max(8).optional(),
  })
  .refine(
    (d) => d.message.trim().length > 0 || (d.images?.length ?? 0) > 0,
    { message: "Provide non-empty message and/or images" }
  );

app.post("/api/chat", async (req, res) => {
  const parsed = ChatBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const msg =
      parsed.data.message.trim() ||
      (parsed.data.images?.length
        ? "Describe the attached image(s) and answer any implied question."
        : "");
    const out = await runChatTurn(parsed.data.sessionId, msg, {
      source: "ui",
      imageUrls: parsed.data.images,
    });
    broadcast({ type: "chat", sessionId: parsed.data.sessionId, ...out });
    res.json(out);
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : String(e),
    });
  }
});

const ResolveBody = z.object({
  sessionId: z.string(),
  decisions: z.array(
    z.object({ id: z.string(), approved: z.boolean() })
  ),
});

app.post("/api/chat/resolve", async (req, res) => {
  const parsed = ResolveBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.flatten() });
    return;
  }
  try {
    const out = await resolveApprovals(
      parsed.data.sessionId,
      parsed.data.decisions,
      "ui"
    );
    broadcast({ type: "chat", sessionId: parsed.data.sessionId, ...out });
    res.json(out);
  } catch (e) {
    res.status(500).json({
      error: e instanceof Error ? e.message : String(e),
    });
  }
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const clients = new Set<import("ws").WebSocket>();

function broadcast(msg: object) {
  const raw = JSON.stringify(msg);
  for (const c of clients) {
    if (c.readyState === 1) c.send(raw);
  }
}

wss.on("connection", (ws, req) => {
  if (isAuthEnabled()) {
    const parsed = parseUrl(req.url ?? "", true);
    const q = parsed.query;
    const qt = typeof q.token === "string" ? q.token : undefined;
    const authHdr = req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : undefined;
    const tok = qt || authHdr;
    if (!validateSession(tok)) {
      ws.close(4401, "Unauthorized");
      return;
    }
  }
  clients.add(ws);
  ws.send(JSON.stringify({ type: "hello", state: getState() }));
  ws.on("close", () => clients.delete(ws));
});

server.listen(PORT, () => {
  console.log(`ChikaBot server http://localhost:${PORT}`);
  console.log(`Data directory: ${getState().dataDir}`);
});
