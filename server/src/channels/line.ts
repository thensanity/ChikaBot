import { createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { getStore } from "../data/store.js";
import { runChatTurn } from "../session.js";

function verifyLineSignature(
  channelSecret: string,
  body: Buffer,
  signature: string | undefined
): boolean {
  if (!signature || !channelSecret) {
    return false;
  }
  const hash = createHmac("sha256", channelSecret)
    .update(body)
    .digest("base64");
  return hash === signature;
}

interface LineEvent {
  type: string;
  replyToken?: string;
  source?: { userId?: string; type?: string };
  message?: { type: string; text?: string };
}

/** LINE Messaging API webhook — mount with express.raw() before express.json(). */
export async function handleLineWebhook(req: Request, res: Response): Promise<void> {
  const st = getStore();
  if (
    !st.lineEnabled ||
    !st.lineChannelSecret?.trim() ||
    !st.lineChannelAccessToken?.trim()
  ) {
    res.status(503).end("LINE not configured");
    return;
  }

  const raw = req.body;
  if (!Buffer.isBuffer(raw)) {
    res.status(400).end("Expected raw body");
    return;
  }

  const sig = req.headers["x-line-signature"];
  const sigStr = typeof sig === "string" ? sig : undefined;
  if (!verifyLineSignature(st.lineChannelSecret, raw, sigStr)) {
    res.status(401).end("Bad signature");
    return;
  }

  let data: { events?: LineEvent[] };
  try {
    data = JSON.parse(raw.toString("utf8")) as { events?: LineEvent[] };
  } catch {
    res.status(400).end("Invalid JSON");
    return;
  }

  res.status(200).end();

  const accessToken = st.lineChannelAccessToken.trim();
  const events = data.events ?? [];

  for (const ev of events) {
    if (ev.type !== "message" || ev.message?.type !== "text") {
      continue;
    }
    const text = ev.message.text?.trim();
    const replyToken = ev.replyToken;
    const uid = ev.source?.userId ?? "unknown";
    if (!text || !replyToken) {
      continue;
    }
    const sid = `line:${uid}`;
    try {
      const out = await runChatTurn(sid, text, { source: "line" });
      let msg = out.assistantText?.trim() || "…";
      if (out.needsResolution && out.pendingApprovals?.length) {
        const labels = out.pendingApprovals.map((p) => p.label).join(", ");
        msg =
          `⚠️ ${out.pendingApprovals.length} action(s) need approval: ${labels}. Open ChikaBot or relax Permissions.`.slice(
            0,
            4900
          );
      }
      const r = await fetch("https://api.line.me/v2/bot/message/reply", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          replyToken,
          messages: [{ type: "text", text: msg.slice(0, 5000) }],
        }),
      });
      if (!r.ok) {
        const t = await r.text();
        console.error("[ChikaBot] LINE reply failed:", r.status, t.slice(0, 200));
      }
    } catch (e) {
      console.error("[ChikaBot] LINE:", e);
    }
  }
}
