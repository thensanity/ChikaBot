/**
 * Channel registry — anything that can call `runChatTurn(sessionId, text, { source })`.
 * Add new adapters under server/src/channels/ and document them here.
 */
export const CHANNELS = [
  {
    id: "telegram",
    name: "Telegram",
    status: "implemented",
    notes: "Long-poll bot (grammy). Approvals: dashboard, Slack-style buttons N/A.",
  },
  {
    id: "slack",
    name: "Slack",
    status: "implemented",
    notes:
      "Events + Interactivity. /api/slack/events · /api/slack/actions. In-channel Approve/Deny.",
  },
  {
    id: "discord",
    name: "Discord",
    status: "implemented",
    notes: "Bot + Message Content intent. Buttons for approvals (up to 5 rows).",
  },
  {
    id: "mattermost",
    name: "Mattermost",
    status: "implemented",
    notes:
      "Outgoing Webhook POST → /api/channels/mattermost/:bridgeToken. Set MM “Token” = ChikaBot mattermostOutgoingSecret. Replies via JSON { text }.",
  },
  {
    id: "line",
    name: "LINE",
    status: "implemented",
    notes:
      "Messaging API webhook POST → /api/channels/line (raw JSON + X-Line-Signature). Configure webhook URL in LINE Developers console.",
  },
  {
    id: "universal-http",
    name: "Universal HTTP bridge",
    status: "implemented",
    notes:
      "POST JSON { text, thread? } to /api/channels/universal/:bridgeToken. Use from n8n, Zapier, self-hosted bots, or any app that can HTTP POST.",
  },
  {
    id: "webhook-automation",
    name: "Automation webhook",
    status: "implemented",
    notes:
      "POST /api/hooks/inbound/:token — read-only automation only (no full tool policy).",
  },
  {
    id: "microsoft-teams",
    name: "Microsoft Teams",
    status: "planned",
    notes:
      "Bot Framework + Azure Bot registration; needs messaging endpoint and app manifest. PRs welcome.",
  },
  {
    id: "google-chat",
    name: "Google Chat",
    status: "planned",
    notes:
      "Chat app HTTP endpoint + verification token; similar pattern to Slack events.",
  },
  {
    id: "whatsapp",
    name: "WhatsApp Business",
    status: "planned",
    notes: "Meta Cloud API or Twilio; webhook verify + message templates policy.",
  },
  {
    id: "matrix",
    name: "Matrix (Element)",
    status: "planned",
    notes: "matrix-bot-sdk or Synapse appservice; long-lived sync loop.",
  },
  {
    id: "signal",
    name: "Signal",
    status: "planned",
    notes: "signal-cli REST or official limited APIs; high operational complexity.",
  },
  {
    id: "irc",
    name: "IRC",
    status: "planned",
    notes: "Simple socket bot; session mapping per channel.",
  },
  {
    id: "email",
    name: "Email (IMAP/SMTP)",
    status: "planned",
    notes: "Polling or inbound parse (SendGrid/Mailgun); abuse and spam considerations.",
  },
] as const;
