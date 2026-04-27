import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getDataDir } from "../data/paths.js";
import type { PluginDefinition } from "./types.js";

const UserPackSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-z0-9][a-z0-9_-]*$/i),
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  categories: z.array(z.string().max(40)).max(12).optional(),
  systemAugmentation: z.string().min(10).max(12_000),
});

export function userPluginsDir(): string {
  return path.join(getDataDir(), "plugins");
}

export function ensureUserPluginsDir(): void {
  try {
    fs.mkdirSync(userPluginsDir(), { recursive: true });
  } catch {
    /* */
  }
}

/** Optional JSON packs: ~/.chikabot/plugins/*.json */
export function loadUserPluginPacks(builtinIds: Set<string>): PluginDefinition[] {
  const dir = userPluginsDir();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith(".json"));
  } catch {
    return [];
  }

  const out: PluginDefinition[] = [];
  for (const n of names) {
    const fp = path.join(dir, n);
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(fp, "utf8")) as unknown;
    } catch {
      continue;
    }
    const parsed = UserPackSchema.safeParse(raw);
    if (!parsed.success) {
      continue;
    }
    const d = parsed.data;
    if (builtinIds.has(d.id)) {
      continue;
    }
    out.push({
      id: d.id,
      name: d.name ?? d.id,
      description: d.description ?? "User plugin pack",
      categories: d.categories?.length ? d.categories : ["custom"],
      systemAugmentation: d.systemAugmentation,
      source: "user",
    });
  }
  return out;
}
