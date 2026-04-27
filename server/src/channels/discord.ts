import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  Client,
  GatewayIntentBits,
  Partials,
} from "discord.js";
import { mintApprovalPair, consumeApprovalToken } from "../approvalTokens.js";
import { getStore } from "../data/store.js";
import {
  resolveApprovals,
  runChatTurn,
  type PendingApproval,
} from "../session.js";

let client: Client | undefined;

const MAX_DISCORD_APPROVAL_ROWS = 5;

function discordApprovalRows(
  sessionId: string,
  pending: PendingApproval[]
): ActionRowBuilder<ButtonBuilder>[] {
  const rows: ActionRowBuilder<ButtonBuilder>[] = [];
  for (const p of pending.slice(0, MAX_DISCORD_APPROVAL_ROWS)) {
    const { approveToken, denyToken } = mintApprovalPair(sessionId, p.id);
    rows.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`chika:a:${approveToken}`)
          .setLabel("Approve")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`chika:d:${denyToken}`)
          .setLabel("Deny")
          .setStyle(ButtonStyle.Danger)
      )
    );
  }
  return rows;
}

export async function stopDiscord(): Promise<void> {
  if (client) {
    try {
      client.removeAllListeners();
      await client.destroy();
    } catch {
      /* */
    }
    client = undefined;
  }
}

export async function startDiscordIfConfigured(): Promise<void> {
  await stopDiscord();
  const st = getStore();
  const token = st.discordBotToken?.trim();
  if (!st.discordEnabled || !token) {
    return;
  }

  const c = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel],
  });

  c.on("interactionCreate", async (interaction) => {
    if (!interaction.isButton()) {
      return;
    }
    const id = interaction.customId;
    let kind: "approve" | "deny";
    let rawToken: string;
    if (id.startsWith("chika:a:")) {
      kind = "approve";
      rawToken = id.slice("chika:a:".length);
    } else if (id.startsWith("chika:d:")) {
      kind = "deny";
      rawToken = id.slice("chika:d:".length);
    } else {
      return;
    }

    const consumed = consumeApprovalToken(
      rawToken,
      kind === "approve" ? "approve" : "deny"
    );
    if (!consumed) {
      await interaction.reply({
        content: "That button expired or was already used.",
        ephemeral: true,
      });
      return;
    }

    await interaction.deferUpdate();
    await interaction.editReply({
      content:
        kind === "approve" ? "✓ Approved — continuing…" : "✗ Denied.",
      components: [],
    });

    const out = await resolveApprovals(
      consumed.sessionId,
      [{ id: consumed.approvalId, approved: consumed.approved }],
      "discord"
    );

    const ch = interaction.channel;
    if (!ch?.isTextBased() || !("send" in ch)) {
      return;
    }

    if (out.needsResolution && out.pendingApprovals.length > 0) {
      const rows = discordApprovalRows(
        consumed.sessionId,
        out.pendingApprovals
      );
      let content = `⚠️ ${out.pendingApprovals.length} action(s) need approval.`;
      if (out.pendingApprovals.length > MAX_DISCORD_APPROVAL_ROWS) {
        content += " Some items are only in the ChikaBot dashboard.";
      }
      await ch.send({ content: content.slice(0, 1900), components: rows });
      return;
    }

    const reply = out.assistantText?.trim();
    if (reply) {
      await ch.send({ content: reply.slice(0, 1900) });
    }
  });

  c.on("messageCreate", async (msg) => {
    if (msg.author.bot) {
      return;
    }
    const text = msg.content?.trim();
    if (!text) {
      return;
    }
    const sid = `discord:${msg.channel.id}`;
    try {
      const out = await runChatTurn(sid, text, { source: "discord" });
      if (out.needsResolution && out.pendingApprovals?.length) {
        const rows = discordApprovalRows(sid, out.pendingApprovals);
        let content = `⚠️ ${out.pendingApprovals.length} action(s) need approval — use the buttons below.`;
        if (out.pendingApprovals.length > MAX_DISCORD_APPROVAL_ROWS) {
          content +=
            " Additional items: open the ChikaBot dashboard.";
        }
        await msg.reply({
          content: content.slice(0, 1900),
          components: rows,
        });
        return;
      }
      const reply = out.assistantText?.trim() || "…";
      await msg.reply(reply.slice(0, 1900));
    } catch (e) {
      await msg.reply(
        `Error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500)
      );
    }
  });

  c.on("error", (e) => console.error("[ChikaBot] Discord:", e));

  await c.login(token);
  client = c;
  console.log("[ChikaBot] Discord bot connected");
}
