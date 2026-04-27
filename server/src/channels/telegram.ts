import { Bot } from "grammy";
import { getStore } from "../data/store.js";
import { runChatTurn } from "../session.js";

let active: Bot | undefined;

export function stopTelegram(): void {
  try {
    void active?.stop();
  } catch {
    /* already stopped */
  }
  active = undefined;
}

export async function startTelegramIfConfigured(
  dashboardBaseUrl?: string
): Promise<void> {
  stopTelegram();
  const s = getStore();
  const token = s.telegramBotToken?.trim();
  if (!s.telegramEnabled || !token) {
    return;
  }
  const bot = new Bot(token);
  bot.on("message:text", async (ctx) => {
    const sid = `telegram:${ctx.chat.id}`;
    try {
      const out = await runChatTurn(sid, ctx.message.text, {
        source: "telegram",
      });
      if (out.needsResolution && out.pendingApprovals?.length) {
        const labels = out.pendingApprovals.map((p) => p.label).join(", ");
        let msg =
          `⚠️ ${out.pendingApprovals.length} action(s) need approval: ${labels}.\n` +
          `Open the ChikaBot **Chat** tab to approve, or set those capabilities to **Allow** in Permissions.`;
        if (dashboardBaseUrl) {
          msg += `\n\n${dashboardBaseUrl}`;
        }
        await ctx.reply(msg);
        return;
      }
      await ctx.reply(out.assistantText?.trim() || "…");
    } catch (e) {
      await ctx.reply(
        `Error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 3500)
      );
    }
  });
  bot.catch((err) => console.error("[ChikaBot] Telegram:", err));
  await bot.start();
  active = bot;
  console.log("[ChikaBot] Telegram long-polling started");
}
