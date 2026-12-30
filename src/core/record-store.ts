// Durable local copy of the workspace, one row per record. A change writes only
// the rows it touched, in the same transaction that marks them as waiting to be
// sent, so an edit made offline can never be stored without also being queued.
import { migrate } from "./storage";
import type { AppState } from "./types";
import { META_FIELDS, SYNC_COLLECTIONS, allKeys, readKey, splitKey } from "./records";

export type LocalOrigin = "sample" | "legacy" | "synced";
export type Cursor = { key: string; revision: number };
export type LoadedWorkspace = {
  state: AppState;
  origin: LocalOrigin;
  cursor: Cursor | null;
  dirty: string[];
};

export interface RecordStore {
  load(): Promise<LoadedWorkspace | null>;
  /** Store changed rows. `dirty` rows are queued for sending in the same transaction. */
  write(state: AppState, keys: Iterable<string>, change?: { dirty?: Iterable<string>; clean?: Iterable<string>; cursor?: Cursor | null; origin?: LocalOrigin }): void;
  /** Replace everything. */
  reset(state: AppState, origin: LocalOrigin, dirty?: Iterable<string>): void;
  /** Resolves when everything written so far is durable. */
  settled(): Promise<void>;
}

const DATABASE = "daymark";
const HEAD = "meta:head";

function headOf(state: AppState) {
  return {
    schemaVersion: state.schemaVersion,
    revision: state.revision,
    clientId: state.clientId,
    updatedAt: state.updatedAt,
  };
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function openRecordStore(factory: IDBFactory | undefined = globalThis.indexedDB, name = DATABASE): Promise<RecordStore | null> {
  if (!factory) return null;
  let database: IDBDatabase;
  try {
    const request = factory.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("rows");
      request.result.createObjectStore("dirty");
    };
    database = await result(request);
  } catch {
    return null;
  }
  let last: Promise<void> = Promise.resolve();
  const track = (transaction: IDBTransaction) => {
    last = Promise.all([last.catch(() => undefined), done(transaction)]).then(() => undefined);
    last.catch((error) => console.error("[daymark] local save failed", error));
  };

  return {
    async load() {
      const transaction = database.transaction(["rows", "dirty"], "readonly");
      const rows = transaction.objectStore("rows");
      const [keys, values, dirty] = await Promise.all([
        result(rows.getAllKeys()),
        result(rows.getAll()),
        result(transaction.objectStore("dirty").getAllKeys()),
      ]);
      const raw: Record<string, unknown> = Object.fromEntries(SYNC_COLLECTIONS.map((collection) => [collection, {}]));
      let head: ReturnType<typeof headOf> | null = null;
      let cursor: Cursor | null = null;
      let origin: LocalOrigin = "synced";
      keys.forEach((key, index) => {
        const text = String(key);
        const [collection, id] = splitKey(text);
        if (text === HEAD) head = values[index];
        else if (text === "meta:cursor") cursor = values[index];
        else if (text === "meta:origin") origin = values[index];
        else if (collection === "meta") raw[id] = values[index];
        else (raw[collection] as Record<string, unknown>)[id] = values[index];
      });
      if (!head) return null;
      return { state: migrate({ ...raw, ...(head as object) }), origin, cursor, dirty: dirty.map(String) };
    },
    write(state, keys, { dirty = [], clean = [], cursor, origin } = {}) {
      const transaction = database.transaction(["rows", "dirty"], "readwrite");
      const rows = transaction.objectStore("rows");
      const queue = transaction.objectStore("dirty");
      for (const key of keys) {
        const value = readKey(state, key);
        if (value === undefined) rows.delete(key);
        else rows.put(value, key);
      }
      rows.put(headOf(state), HEAD);
      for (const key of clean) queue.delete(key);
      for (const key of dirty) queue.put(1, key);
      if (cursor !== undefined) rows.put(cursor, "meta:cursor");
      if (origin !== undefined) rows.put(origin, "meta:origin");
      track(transaction);
    },
    reset(state, origin, dirty = []) {
      const transaction = database.transaction(["rows", "dirty"], "readwrite");
      const rows = transaction.objectStore("rows");
      const queue = transaction.objectStore("dirty");
      rows.clear();
      queue.clear();
      for (const key of [...allKeys(state), ...META_FIELDS.map((field) => `meta:${field}`)]) {
        const value = readKey(state, key);
        if (value !== undefined) rows.put(value, key);
      }
      rows.put(headOf(state), HEAD);
      rows.put(origin, "meta:origin");
      for (const key of dirty) queue.put(1, key);
      track(transaction);
    },
    settled: () => last,
  };
}

/** Used when IndexedDB is unavailable: the workspace lives in memory and is pulled again on the next start. */
export function createMemoryRecordStore(initial: LoadedWorkspace | null = null): RecordStore {
  let saved = initial;
  return {
    load: async () => saved,
    write(state, _keys, { dirty = [], clean = [], cursor, origin } = {}) {
      const queue = new Set(saved?.dirty ?? []);
      for (const key of clean) queue.delete(key);
      for (const key of dirty) queue.add(key);
      saved = {
        state,
        origin: origin ?? saved?.origin ?? "synced",
        cursor: cursor === undefined ? saved?.cursor ?? null : cursor,
        dirty: [...queue],
      };
    },
    reset(state, origin, dirty = []) {
      saved = { state, origin, cursor: null, dirty: [...dirty] };
    },
    settled: async () => undefined,
  };
}
