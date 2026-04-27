import { BUILTIN_PLUGINS } from "./builtin.js";
import {
  ensureUserPluginsDir,
  loadUserPluginPacks,
} from "./userPacks.js";
import type { PluginDefinition, PluginListItem } from "./types.js";

export function getAllPluginDefinitions(): PluginDefinition[] {
  ensureUserPluginsDir();
  const builtinIds = new Set(BUILTIN_PLUGINS.map((p) => p.id));
  const user = loadUserPluginPacks(builtinIds);
  return [...BUILTIN_PLUGINS, ...user];
}

export function getPluginCatalogForApi(enabledIds: string[]): PluginListItem[] {
  const set = new Set(enabledIds);
  return getAllPluginDefinitions().map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    categories: p.categories,
    source: p.source,
    enabled: set.has(p.id),
  }));
}

/** Text merged into chat `extraSystem` for enabled packs (order: builtins first, then user packs). */
export function composePluginAugmentation(enabledIds: string[]): string {
  if (!enabledIds.length) {
    return "";
  }
  const want = new Set(enabledIds);
  const defs = getAllPluginDefinitions().filter((p) => want.has(p.id));
  if (!defs.length) {
    return "";
  }
  const header =
    "The following optional context packs are ENABLED by the user. Follow their scope and safety limits.\n";
  const body = defs
    .map(
      (p) =>
        `## Pack: ${p.name} (${p.id})\n${p.systemAugmentation.trim()}`
    )
    .join("\n\n");
  return `${header}\n${body}`;
}
