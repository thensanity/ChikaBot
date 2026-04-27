import { z } from "zod";

/** How the assistant may use a capability without you in the loop. */
export const PermissionMode = z.enum(["allow", "deny", "ask"]);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const PolicySchema = z.object({
  workspaceRead: PermissionMode.default("allow"),
  workspaceWrite: PermissionMode.default("ask"),
  listFiles: PermissionMode.default("allow"),
  terminal: PermissionMode.default("ask"),
  network: PermissionMode.default("ask"),
  /** Read cross-device life logs under ~/.chikabot/life (your notes, not professional advice). */
  lifeLogRead: PermissionMode.default("allow"),
  /** Append to life logs (health/finance/journal-style entries you explicitly track). */
  lifeLogWrite: PermissionMode.default("ask"),
  /** Rebuild embedding index over the workspace (calls embedding API; writes ~/.chikabot/rag-index.json). */
  knowledgeIndex: PermissionMode.default("ask"),
  /** Semantic search over the embedding index (calls embedding API). */
  knowledgeQuery: PermissionMode.default("ask"),
  /** Headless Chromium: open URL and extract visible text (needs Playwright browser install). */
  browser: PermissionMode.default("ask"),
});

export type Policy = z.infer<typeof PolicySchema>;

export const DEFAULT_POLICY: Policy = PolicySchema.parse({});

/** For cron/webhooks: only safe tools may run without a human in the loop. */
export function mergeAutomationReadOnlyPolicy(base: Policy): Policy {
  return PolicySchema.parse({
    ...base,
    workspaceWrite: "deny",
    terminal: "deny",
    network: "deny",
    knowledgeIndex: "deny",
    knowledgeQuery: "deny",
    browser: "deny",
    workspaceRead: base.workspaceRead === "deny" ? "deny" : "allow",
    listFiles: base.listFiles === "deny" ? "deny" : "allow",
    lifeLogRead: base.lifeLogRead === "deny" ? "deny" : "allow",
    lifeLogWrite: "deny",
  });
}

export function policyForTool(
  toolName: string,
  policy: Policy
): PermissionMode {
  switch (toolName) {
    case "read_workspace_file":
    case "search_workspace":
      return policy.workspaceRead;
    case "write_workspace_file":
      return policy.workspaceWrite;
    case "list_workspace":
      return policy.listFiles;
    case "run_terminal":
      return policy.terminal;
    case "http_request":
      return policy.network;
    case "read_life_log":
    case "search_life_logs":
      return policy.lifeLogRead;
    case "append_life_log":
      return policy.lifeLogWrite;
    case "refresh_knowledge_index":
      return policy.knowledgeIndex;
    case "query_workspace_knowledge":
      return policy.knowledgeQuery;
    case "browser_snapshot":
      return policy.browser;
    case "fetch_page_text":
      return policy.network;
    default:
      return "ask";
  }
}

export function humanLabelForTool(toolName: string): string {
  const labels: Record<string, string> = {
    read_workspace_file: "Read a file in your workspace",
    search_workspace: "Search text inside workspace files",
    write_workspace_file: "Create or overwrite a file",
    list_workspace: "List files and folders",
    run_terminal: "Run a terminal command",
    http_request: "Make an HTTP request",
    append_life_log: "Append to your cross-device life log",
    read_life_log: "Read a day from your life log",
    search_life_logs: "Search your life log files",
    refresh_knowledge_index: "Rebuild RAG embedding index for workspace",
    query_workspace_knowledge: "Semantic search over workspace (RAG)",
    fetch_page_text: "Fetch URL and extract readable text (no JS)",
    browser_snapshot: "Open URL in headless browser and extract text",
  };
  return labels[toolName] ?? toolName;
}
