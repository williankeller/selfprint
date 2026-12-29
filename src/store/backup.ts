import {
  deriveKey,
  encryptJSON,
  fromBase64,
  newSalt,
  decryptJSON,
  type Sealed,
  toBase64,
} from "./crypto";
import type { SelfprintStore, StoreSnapshot } from "./store";
import { SETTINGS_KEYS } from "./index";

/**
 * Encrypted backup (spec §8) - everything in one file, locked with a passphrase
 * the user supplies at export time. Independent of the device key: we decrypt
 * via the open store, then re-encrypt the plaintext under a fresh passphrase so
 * the file is portable. Deterministic code, no model involvement.
 */
interface BackupData extends StoreSnapshot {
  version: 1;
}

interface BackupFile {
  app: "selfprint";
  v: 1;
  salt: string; // base64
  iv: string; // base64
  ct: string; // base64
}

async function gather(store: SelfprintStore): Promise<BackupData> {
  const settings: Record<string, unknown> = {};
  for (const key of Object.values(SETTINGS_KEYS)) {
    const v = await store.settings.get(key);
    if (v !== undefined) settings[key] = v;
  }
  return {
    version: 1,
    answers: await store.answers.all(),
    claims: await store.claims.all(),
    contradictions: await store.contradictions.all(),
    tests: await store.tests.all(),
    mirror: await store.mirror.all(),
    settings,
  };
}

/** Produce the encrypted backup file contents (JSON string) to download. */
export async function exportBackup(
  store: SelfprintStore,
  passphrase: string,
): Promise<string> {
  const data = await gather(store);
  const salt = newSalt();
  const key = await deriveKey(passphrase, salt);
  const sealed = await encryptJSON(key, data);
  const file: BackupFile = {
    app: "selfprint",
    v: 1,
    salt: toBase64(salt),
    iv: toBase64(sealed.iv),
    ct: toBase64(sealed.ct),
  };
  return JSON.stringify(file, null, 2);
}

/** A backup that can't be used, with a message fit to show the user. */
export class BackupError extends Error {}

const RECORD_KEYS = [
  "answers",
  "claims",
  "contradictions",
  "tests",
  "mirror",
] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Decrypt and check a backup file. Throws BackupError; never writes. */
export async function readBackup(
  fileContents: string,
  passphrase: string,
): Promise<BackupData> {
  let salt: Uint8Array;
  let sealed: Sealed;
  try {
    const file = JSON.parse(fileContents) as BackupFile;
    if (file.app !== "selfprint") throw new Error("not a Selfprint file");
    if (file.v !== 1) {
      throw new BackupError(
        "This backup was made by a different version of Selfprint and can't be read here.",
      );
    }
    salt = fromBase64(file.salt);
    sealed = { iv: fromBase64(file.iv), ct: fromBase64(file.ct) };
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError("That file isn't a Selfprint backup.");
  }

  let data: unknown;
  try {
    data = await decryptJSON(await deriveKey(passphrase, salt), sealed);
  } catch {
    // AES-GCM can't tell a wrong key from altered bytes.
    throw new BackupError(
      "Couldn't open the backup. The passphrase is wrong, or the file is damaged.",
    );
  }

  const valid =
    isObject(data) &&
    data.version === 1 &&
    isObject(data.settings) &&
    RECORD_KEYS.every((k) => {
      const items = data[k];
      return (
        Array.isArray(items) &&
        items.every((i) => isObject(i) && typeof i.id === "string")
      );
    });
  if (!valid) throw new BackupError("The backup opened, but its contents are damaged.");
  return data as unknown as BackupData;
}

/**
 * Replace everything on this device with a backup's contents. The file is fully
 * decrypted and checked first, and the write is a single transaction, so a bad
 * file or passphrase leaves the existing data untouched.
 */
export async function restoreBackup(
  store: SelfprintStore,
  fileContents: string,
  passphrase: string,
): Promise<void> {
  const { version: _version, ...snapshot } = await readBackup(
    fileContents,
    passphrase,
  );
  await store.replaceAll(snapshot);
}
