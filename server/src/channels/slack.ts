import type { IRouter } from "express";
import { App, ExpressReceiver } from "@slack/bolt";
import type { KnownBlock } from "@slack/types";
import type { WebClient } from "@slack/web-api";
import { mintApprovalPair, consumeApprovalToken } from "../approvalTokens.js";
import { getStore } from "../data/store.js";
import {
  resolveApprovals,
  runChatTurn,
  type PendingApproval,
} from "../session.js";

let receiver: ExpressReceiver | undefined;
let bolt: App | undefined;

export function stopSlack(): void {
  receiver = undefined;
  bolt = undefined;
}

const MAX_APPROVAL_ROWS = 8;

function slackApprovalBlocks(
  sessionId: string,
  pending: PendingApproval[]
): { text: string; blocks: KnownBlock[] } {
  const text = `⚠️ ${pending.length} action(s) need approval — use the buttons below.`;
  const blocks: KnownBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${pending.length} action(s) need your approval*`,
      },
    },
  ];
  const slice = pending.slice(0, MAX_APPROVAL_ROWS);
  for (const p of slice) {
    const { approveToken, denyToken } = mintApprovalPair(sessionId, p.id);
    const safePrev = p.preview.replace(/`/g, "'").slice(0, 400);
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*${p.label}*\n\`${safePrev}\``,
      },
    });
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "Approve", emoji: true },
          style: "primary",
          action_id: "chika_approve",
          value: approveToken,
        },
        {
          type: "button",
          text: { type: "plain_text", text: "Deny" },
          style: "danger",
          action_id: "chika_deny",
          value: denyToken,
        },
      ],
    });
  }
  if (pending.length > MAX_APPROVAL_ROWS) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `_…and ${pending.length - MAX_APPROVAL_ROWS} more — open the ChikaBot dashboard._`,
      },
    });
  }
  return { text, blocks };
}

async function handleSlackApprovalClick(args: {
  kind: "approve" | "deny";
  token: string;
  client: WebClient;
  channel: string;
  messageTs: string;
  userId: string;
}): Promise<void> {
  const { kind, token, client, channel, messageTs, userId } = args;
  const consumed = consumeApprovalToken(
    token,
    kind === "approve" ? "approve" : "deny"
  );
  if (!consumed) {
    await client.chat.postEphemeral({
      channel,
      user: userId,
      text: "That approval button expired or was already used. Use the dashboard or ask again.",
    });
    return;
  }

  await client.chat.update({
    channel,
    ts: messageTs,
    text:
      kind === "approve"
        ? "✓ Approved — continuing…"
        : "✗ Denied.",
    blocks: [],
  });

  const out = await resolveApprovals(
    consumed.sessionId,
    [{ id: consumed.approvalId, approved: consumed.approved }],
    "slack"
  );

  if (out.needsResolution && out.pendingApprovals.length > 0) {
    const { text, blocks } = slackApprovalBlocks(
      consumed.sessionId,
      out.pendingApprovals
    );
    await client.chat.postMessage({ channel, text, blocks });
    return;
  }

  const reply = out.assistantText?.trim();
  if (reply) {
    await client.chat.postMessage({
      channel,
      text: reply.slice(0, 3500),
    });
  }
}

export function mountSlackIfConfigured(mountPoint: IRouter): void {
  stopSlack();
  const st = getStore();
  const token = st.slackBotToken?.trim();
  const signing = st.slackSigningSecret?.trim();
  if (!st.slackEnabled || !token || !signing) {
    return;
  }

  const rec = new ExpressReceiver({
    signingSecret: signing,
    endpoints: { events: "/events", actions: "/actions" },
    processBeforeResponse: true,
  });

  const app = new App({
    token,
    receiver: rec,
  });

  app.message(async ({ message, say, client }) => {
    if (!("text" in message) || !message.text) {
      return;
    }
    if (message.subtype !== undefined) {
      return;
    }
    const ch = message.channel;
    if (typeof ch !== "string") {
      return;
    }
    const sid = `slack:${ch}`;
    try {
      const out = await runChatTurn(sid, message.text, { source: "slack" });
      if (out.needsResolution && out.pendingApprovals?.length) {
        const { text, blocks } = slackApprovalBlocks(sid, out.pendingApprovals);
        await say({ text, blocks });
        return;
      }
      const text = out.assistantText?.trim() || "…";
      await say(text.slice(0, 3500));
    } catch (e) {
      await say(
        `Error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500)
      );
    }
  });

  const onApproveDeny =
    (kind: "approve" | "deny") =>
    async ({
      ack,
      action,
      client,
      body,
    }: {
      ack: () => Promise<void>;
      action: { type: string; value?: string };
      client: WebClient;
      body: {
        channel?: { id?: string };
        message?: { ts?: string };
        user?: { id?: string };
      };
    }) => {
      await ack();
      if (!("value" in action) || typeof action.value !== "string") {
        return;
      }
      const channel = body.channel?.id;
      const ts = body.message?.ts;
      const userId = body.user?.id;
      if (!channel || !ts || !userId) {
        return;
      }
      await handleSlackApprovalClick({
        kind,
        token: action.value,
        client,
        channel,
        messageTs: ts,
        userId,
      });
    };

  app.action("chika_approve", onApproveDeny("approve"));
  app.action("chika_deny", onApproveDeny("deny"));

  mountPoint.use(rec.router);
  receiver = rec;
  bolt = app;
  void app
    .init()
    .then(() =>
      console.log(
        "[ChikaBot] Slack: events /api/slack/events · interactivity /api/slack/actions"
      )
    )
    .catch((err) => console.error("[ChikaBot] Slack init failed:", err));
}
