// The live workspace: an in-memory state with structural sharing, saved record by
// record, plus the queue of records that still have to reach the server.
import { createEmptyState } from "./sample-data";
import { STORAGE_KEY, migrate } from "./storage";
import { reduce, type AppStore } from "./store";
import type { AppState, UserAction } from "./types";
import { allKeys, changedKeys, pickKeys, readKey, shareStructure } from "./records";
import { mergeRemote } from "./partial-merge";
import { createMemoryRecordStore, openRecordStore, type Cursor, type LocalOrigin, type RecordStore } from "./record-store";

type AnyRecord = Record<string, unknown>;

export interface WorkspaceStore extends AppStore {
  cursor(): Cursor | null;
  /** Records waiting to be sent, as a partial document, or null when everything is sent. */
  pending(): { keys: string[]; state: AnyRecord } | null;
  /** The server confirmed these exact records. Anything edited since stays queued. */
  confirm(sent: { keys: string[]; state: AnyRecord }): void;
  applyRemote(payload: AnyRecord, options: { full: boolean; cursor?: Cursor }): boolean;
  /** Merge records sent by another window of this app. */
  applyPeer(payload: AnyRecord): void;
  onLocalChange(listener: () => void): () => void;
  forgetCursor(): void;
  settled(): Promise<void>;
}

export function createWorkspaceStore(
  records: RecordStore,
  loaded: { state: AppState; origin: LocalOrigin; cursor: Cursor | null; dirty: string[] },
  fallback: () => AppState = createEmptyState,
): WorkspaceStore {
  let state = loaded.state;
  let origin = loaded.origin;
  let cursor = loaded.cursor;
  const dirty = new Set(loaded.dirty);
  const listeners = new Set<(next: AppState) => void>();
  const localListeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener(state));

  const commitLocal = (next: AppState) => {
    const shared = shareStructure(state, next);
    const keys = changedKeys(state, shared);
    state = shared;
    for (const key of keys) dirty.add(key);
    records.write(state, keys, { dirty: keys });
    notify();
    if (keys.length) localListeners.forEach((listener) => listener());
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onLocalChange(listener) {
      localListeners.add(listener);
      return () => localListeners.delete(listener);
    },
    dispatch(action: UserAction) {
      const result = reduce(state, action);
      if (!result.ok) return result;
      commitLocal(result.state);
      return { ok: true, state };
    },
    replace(next) {
      commitLocal({ ...next, clientId: state.clientId });
      return state;
    },
    reload: () => state,
    reset() {
      state = fallback();
      origin = "sample";
      cursor = null;
      dirty.clear();
      records.reset(state, origin);
      notify();
      return state;
    },
    cursor: () => cursor,
    forgetCursor() {
      cursor = null;
      records.write(state, [], { cursor });
    },
    pending() {
      if (!dirty.size) return null;
      const keys = [...dirty];
      return { keys, state: pickKeys(state, keys) };
    },
    confirm(sent) {
      const clean = sent.keys.filter((key) => {
        const [collection, ...rest] = key.split(":");
        const id = rest.join(":");
        const was = collection === "meta" ? sent.state[id] : (sent.state[collection] as AnyRecord | undefined)?.[id];
        return readKey(state, key) === was;
      });
      for (const key of clean) dirty.delete(key);
      records.write(state, [], { clean });
    },
    applyRemote(payload, { full, cursor: nextCursor }) {
      const before = state;
      let base = state;
      if (full && origin === "sample") {
        // First connection of a new install: the built-in sample content must never
        // reach the real workspace. Only what the user added before that is kept.
        const mine = pickKeys(state, dirty);
        base = migrate({
          ...Object.fromEntries(allKeysEmpty()),
          ...payload,
          clientId: state.clientId,
        });
        if (dirty.size) base = mergeRemote(base, mine, false).state;
        origin = "synced";
        state = { ...base, clientId: before.clientId };
        cursor = nextCursor ?? cursor;
        records.reset(state, origin, dirty);
        records.write(state, [], { cursor, origin });
        notify();
        return true;
      }
      const merged = mergeRemote(base, payload, full);
      state = merged.state;
      if (nextCursor) cursor = nextCursor;
      const requeue = merged.ahead.filter((key) => !dirty.has(key));
      for (const key of requeue) dirty.add(key);
      origin = "synced";
      records.write(state, merged.changed, { dirty: requeue, cursor, origin });
      if (merged.changed.length) notify();
      if (requeue.length) localListeners.forEach((listener) => listener());
      return merged.changed.length > 0;
    },
    applyPeer(payload) {
      const merged = mergeRemote(state, payload, false);
      if (!merged.changed.length) return;
      state = merged.state;
      records.write(state, merged.changed);
      notify();
    },
    settled: () => records.settled(),
  };
}

function allKeysEmpty(): Array<[string, unknown]> {
  return ["projects", "sections", "filters", "tasks", "orderItems", "notes", "diaryEntries", "reminders", "syncTombstones"]
    .map((collection) => [collection, {}]);
}

/** Open the local workspace, importing the single-document copy older versions kept in localStorage. */
export async function openWorkspaceStore(
  legacy: Pick<Storage, "getItem" | "removeItem"> | null | undefined,
  open: () => Promise<RecordStore | null> = openRecordStore,
): Promise<WorkspaceStore> {
  let records = await open();
  let loaded = null;
  try {
    loaded = (await records?.load()) ?? null;
  } catch (error) {
    console.error("[daymark] local workspace unreadable; starting from the server copy", error);
  }
  const store = records ?? createMemoryRecordStore();
  records = store;
  if (!loaded) {
    const old = readLegacy(legacy);
    // An old document may hold unsent edits, so it is merged with the server copy, not replaced by it.
    const state = old ?? createEmptyState();
    const origin: LocalOrigin = old ? "legacy" : "sample";
    records.reset(state, origin);
    loaded = { state, origin, cursor: null, dirty: [] };
    if (old) {
      void store.settled()
        .then(() => store.load())
        .then((saved) => {
          if (!saved || allKeys(saved.state).length < allKeys(old).length) return;
          legacy?.removeItem(STORAGE_KEY);
        })
        .catch(() => undefined);
    }
  }
  return createWorkspaceStore(records, loaded);
}

function readLegacy(legacy: Pick<Storage, "getItem"> | null | undefined): AppState | null {
  try {
    const raw = legacy?.getItem(STORAGE_KEY);
    return raw ? migrate(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}
