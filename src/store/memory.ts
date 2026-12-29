import { type Repo, type SelfprintStore, byCreatedAt } from "./store";

/**
 * A store that lives only in memory. The demo persona runs on one of these, so
 * browsing it can never read, change, or delete anything in the user's vault.
 *
 * `sharedKeys` are settings that still go to the real store (the model setup:
 * a key entered while browsing the demo should not be lost on leaving it).
 */
export function buildMemoryStore(
  real: SelfprintStore,
  sharedKeys: readonly string[],
): SelfprintStore {
  const repo = <T extends { id: string }>(): Repo<T> => {
    const items = new Map<string, T>();
    return {
      get: async (id) => items.get(id),
      all: async () => [...items.values()].sort(byCreatedAt),
      put: async (item) => void items.set(item.id, item),
      delete: async (id) => void items.delete(id),
    };
  };
  const settings = new Map<string, unknown>();
  const shared = (key: string) => sharedKeys.includes(key);

  return {
    answers: repo(),
    claims: repo(),
    contradictions: repo(),
    tests: repo(),
    mirror: repo(),
    settings: {
      get: async <T>(key: string) =>
        shared(key)
          ? real.settings.get<T>(key)
          : (settings.get(key) as T | undefined),
      set: async (key, value) =>
        shared(key) ? real.settings.set(key, value) : void settings.set(key, value),
      delete: async (key) =>
        shared(key) ? real.settings.delete(key) : void settings.delete(key),
    },
    replaceAll: async () => {
      throw new Error("Leave the demo before restoring a backup.");
    },
  };
}
