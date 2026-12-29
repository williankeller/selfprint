import { type Sealed, decryptJSON, encryptJSON } from "./crypto";
import type {
  Answer,
  Claim,
  Contradiction,
  MirrorResponse,
  TestRun,
} from "@/types/model";
import {
  type EntityStore,
  idbDelete,
  idbGet,
  idbGetAll,
  idbPut,
  idbReplaceStores,
} from "./db";

/** Everything the vault holds, decrypted (the shape of a backup). */
export interface StoreSnapshot {
  answers: Answer[];
  claims: Claim[];
  contradictions: Contradiction[];
  tests: TestRun[];
  mirror: MirrorResponse[];
  settings: Record<string, unknown>;
}

/**
 * Oldest first. IndexedDB returns records by key, and keys are random ids, so
 * without this lists and exports come out shuffled. Records without a
 * `createdAt` keep their relative order.
 */
export function byCreatedAt(a: object, b: object): number {
  const ta = (a as { createdAt?: string }).createdAt ?? "";
  const tb = (b as { createdAt?: string }).createdAt ?? "";
  return ta < tb ? -1 : ta > tb ? 1 : 0;
}

/** CRUD over one encrypted object store, for records that carry an `id`. */
export interface Repo<T extends { id: string }> {
  get(id: string): Promise<T | undefined>;
  all(): Promise<T[]>;
  put(item: T): Promise<void>;
  delete(id: string): Promise<void>;
}

/** Arbitrary keyed encrypted settings (provider config, name list, …). */
export interface SettingsStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

class EncryptedRepo<T extends { id: string }> implements Repo<T> {
  constructor(
    private readonly key: CryptoKey,
    private readonly store: EntityStore,
  ) {}

  async get(id: string): Promise<T | undefined> {
    const sealed = await idbGet<Sealed>(this.store, id);
    return sealed ? decryptJSON<T>(this.key, sealed) : undefined;
  }

  async all(): Promise<T[]> {
    const sealed = await idbGetAll<Sealed>(this.store);
    const items = await Promise.all(
      sealed.map((s) => decryptJSON<T>(this.key, s)),
    );
    return items.sort(byCreatedAt);
  }

  async put(item: T): Promise<void> {
    await idbPut(this.store, item.id, await encryptJSON(this.key, item));
  }

  async delete(id: string): Promise<void> {
    await idbDelete(this.store, id);
  }
}

class EncryptedSettings implements SettingsStore {
  constructor(private readonly key: CryptoKey) {}

  async get<T>(key: string): Promise<T | undefined> {
    const sealed = await idbGet<Sealed>("settings", key);
    return sealed ? decryptJSON<T>(this.key, sealed) : undefined;
  }

  async set(key: string, value: unknown): Promise<void> {
    await idbPut("settings", key, await encryptJSON(this.key, value));
  }

  async delete(key: string): Promise<void> {
    await idbDelete("settings", key);
  }
}

export interface SelfprintStore {
  answers: Repo<Answer>;
  claims: Repo<Claim>;
  contradictions: Repo<Contradiction>;
  tests: Repo<TestRun>;
  mirror: Repo<MirrorResponse>;
  settings: SettingsStore;
  /** Replace every record and setting at once, all-or-nothing (restore). */
  replaceAll(snapshot: StoreSnapshot): Promise<void>;
}

/** Assemble the encrypted store around an unlocked key. */
export function buildStore(key: CryptoKey): SelfprintStore {
  const repo = <T extends { id: string }>(s: EntityStore) =>
    new EncryptedRepo<T>(key, s);
  return {
    answers: repo("answers"),
    claims: repo("claims"),
    contradictions: repo("contradictions"),
    tests: repo("tests"),
    mirror: repo("mirror"),
    settings: new EncryptedSettings(key),
    async replaceAll({ settings, ...records }) {
      // Encrypt everything first: an IndexedDB transaction can't wait on
      // Web Crypto, and a failure here must leave the existing data alone.
      const seal = (entries: [string, unknown][]) =>
        Promise.all(
          entries.map(
            async ([k, v]): Promise<[string, unknown]> => [
              k,
              await encryptJSON(key, v),
            ],
          ),
        );
      const contents: Record<string, [string, unknown][]> = {
        settings: await seal(Object.entries(settings)),
      };
      for (const [name, items] of Object.entries(records)) {
        contents[name] = await seal(items.map((i) => [i.id, i]));
      }
      await idbReplaceStores(contents);
    },
  };
}
