/**
 * What the browser keeps (D-105): the public descriptor and two small profile fields. No key material exists here to keep;
 * the private key never leaves the authenticator. IndexedDB holds it; a memory store stands in for tests.
 */
export interface StoredWallet {
  credentialId: string;
  publicKey: string;
  cAddress: string;
  /** False between making the passkey and the relay confirming the account, so a reload can finish the job. */
  deployed: boolean;
  name?: string;
  /** The person was asked for a tag and chose "Not now" or got one. Stops the prompt coming back on every visit. */
  tagPromptDone?: boolean;
}

export interface WalletStore {
  load(): Promise<StoredWallet | null>;
  save(wallet: StoredWallet): Promise<void>;
}

export function memoryWalletStore(initial: StoredWallet | null = null): WalletStore & { current(): StoredWallet | null } {
  let value = initial === null ? null : { ...initial };
  return {
    async load() { return value === null ? null : { ...value }; },
    async save(wallet) { value = { ...wallet }; },
    current: () => (value === null ? null : { ...value }),
  };
}

const DB_NAME = "hiy";
const STORE = "wallet";
const KEY = "wallet";

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("storage failed"));
  });
}

export function indexedDbWalletStore(factory: IDBFactory = indexedDB): WalletStore {
  const open = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const opening = factory.open(DB_NAME, 1);
      opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
      opening.onsuccess = () => resolve(opening.result);
      opening.onerror = () => reject(opening.error ?? new Error("storage failed"));
      opening.onblocked = () => reject(new Error("storage is blocked"));
    });
  return {
    async load() {
      const db = await open();
      try {
        const found = (await request(db.transaction(STORE, "readonly").objectStore(STORE).get(KEY))) as unknown;
        return isStoredWallet(found) ? found : null;
      } finally {
        db.close();
      }
    },
    async save(wallet) {
      const db = await open();
      try {
        const tx = db.transaction(STORE, "readwrite");
        const done = new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error ?? new Error("storage failed"));
          tx.onabort = () => reject(tx.error ?? new Error("storage failed"));
        });
        tx.objectStore(STORE).put(wallet, KEY);
        await done;
      } finally {
        db.close();
      }
    },
  };
}

/** Anything unreadable in storage is treated as nothing there (the passkey can bring the wallet back), never as a wallet. */
export function isStoredWallet(v: unknown): v is StoredWallet {
  if (typeof v !== "object" || v === null) return false;
  const w = v as Record<string, unknown>;
  return typeof w["credentialId"] === "string" && /^[0-9a-f]+$/.test(w["credentialId"])
    && typeof w["publicKey"] === "string" && /^04[0-9a-f]{128}$/.test(w["publicKey"])
    && typeof w["cAddress"] === "string" && w["cAddress"].startsWith("C")
    && typeof w["deployed"] === "boolean"
    && (w["name"] === undefined || typeof w["name"] === "string")
    && (w["tagPromptDone"] === undefined || typeof w["tagPromptDone"] === "boolean");
}
