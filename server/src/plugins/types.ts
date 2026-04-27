export interface PluginDefinition {
  id: string;
  name: string;
  description: string;
  categories: string[];
  /** Merged into the model system context when this pack is enabled */
  systemAugmentation: string;
  source: "builtin" | "user";
}

export interface PluginListItem {
  id: string;
  name: string;
  description: string;
  categories: string[];
  source: "builtin" | "user";
  enabled: boolean;
}
