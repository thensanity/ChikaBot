import { loadWorkspaceMemorySnippet } from "../memory.js";
import { composePluginAugmentation } from "./catalog.js";
import { getStore } from "../data/store.js";

export async function buildChatExtraSystem(
  workspaceRoot: string
): Promise<string | undefined> {
  const memory = await loadWorkspaceMemorySnippet(workspaceRoot, 6000);
  const packs = composePluginAugmentation(getStore().enabledPlugins ?? []);
  const parts: string[] = [];
  if (memory?.trim()) {
    parts.push(memory.trim());
  }
  if (packs.trim()) {
    parts.push(packs.trim());
  }
  if (!parts.length) {
    return undefined;
  }
  return parts.join("\n\n---\n\n");
}
