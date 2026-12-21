// Only modules with a compatible in-memory state layout belong to this set.
// Changing this list or the updater changes the core fingerprint automatically.
export const updateModules = [
  "hub", "app-server-codex", "connector", "models", "activity", "turn-changes", "usage",
] as const;
export interface UpdateTrust { publicKey: string; core: string; origin: string }
export interface ClientUpdate {
  version: string;
  core: string;
  origin: string;
  modules: Record<string, string>;
}
export const maxUpdateSize = 2 * 1024 * 1024;
