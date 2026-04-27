import type { Request, Response } from "express";
import { getStore } from "../data/store.js";
import { runChatTurn } from "../session.js";

const DASHBOARD =
  process.env.CHIKABOT_PUBLIC_URL?.trim() || "http://127.0.0.1:5173";

/**
 * Generic JSON bridge: POST /api/channels/universal/:token
 * Body: { "text": "...", "thread"?: "room-123" } (thread optional for session isolation)
 */
export async function handleUniversalBridge(
  req: Request,
  res: Response
): Promise<void> {
  const token = String(req.params.token ?? "");
  const st = getStore();
  if (!token || !st.channelBridgeTokens.includes(token)) {
    res.status(404).json({ error: "Unknown token" });
    return;
  }

  let text = "";
  let thread = "main";
  if (typeof req.body === "string") {
    text = req.body.trim();
  } else if (req.body && typeof req.body === "object") {
    const b = req.body as { text?: string; message?: string; thread?: string };
    text = String(b.text ?? b.message ?? "").trim();
    if (b.thread !== undefined) {
      thread = String(b.thread).slice(0, 200) || "main";
    }
  }

  if (!text) {
    res.status(400).json({ error: "Provide JSON { text } or { message }" });
    return;
  }

  const sid = `universal:${token.slice(0, 12)}:${thread}`;
  try {
    const out = await runChatTurn(sid, text, { source: "universal" });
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
}

/**
 * Mattermost Outgoing Webhook → POST /api/channels/mattermost/:token
 * Configure the same :token in ChikaBot (channel bridge) + set Outgoing Webhook "Token"
 * in Mattermost to match mattermostOutgoingSecret in Settings.
 */
export async function handleMattermostOutgoing(
  req: Request,
  res: Response
): Promise<void> {
  const token = String(req.params.token ?? "");
  const st = getStore();
  if (!st.mattermostEnabled) {
    res.status(404).json({ text: "" });
    return;
  }
  if (!token || !st.channelBridgeTokens.includes(token)) {
    res.status(404).json({ text: "Unknown ingress token" });
    return;
  }

  const body = req.body as Record<string, unknown>;
  const mmTok = String(body.token ?? "");
  if (!st.mattermostOutgoingSecret?.trim() || mmTok !== st.mattermostOutgoingSecret) {
    res.status(401).json({ text: "Invalid Mattermost webhook token" });
    return;
  }

  const text = String(body.text ?? "").trim();
  if (!text) {
    res.json({ text: "" });
    return;
  }

  const chan = String(body.channel_id ?? body.channel_name ?? "unknown");
  const sid = `mattermost:${chan}`;
  try {
    const out = await runChatTurn(sid, text, { source: "mattermost" });
    if (out.needsResolution && out.pendingApprovals?.length) {
      const labels = out.pendingApprovals.map((p) => p.label).join(", ");
      res.json({
        text:
          `⚠️ ${out.pendingApprovals.length} action(s) need approval: ${labels}. ${DASHBOARD}`.slice(
            0,
            16000
          ),
      });
      return;
    }
    res.json({
      text: (out.assistantText ?? "").trim().slice(0, 16000) || "…",
    });
  } catch (e) {
    res.json({
      text: `Error: ${e instanceof Error ? e.message : String(e)}`.slice(
        0,
        3500
      ),
    });
  }
}
