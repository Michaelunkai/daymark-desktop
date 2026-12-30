import { cloneJson } from "./records";
import { migrate } from "./storage";
import { CURRENT_SCHEMA_VERSION, type AppState, type Task } from "./types";
import {
  canonicalizeReminderTombstones,
  canonicalizeReminders,
  compareMutationTimestamp,
  compareRecordAuthority,
  compareTombstoneAuthority,
  stableSerialize,
} from "./reminder-identity";

const SYNC_KEY = "daymark.sync-key";
const SYNC_ADOPT_REMOTE_KEY = "daymark.sync-adopt-remote";
const SYNC_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const SYNC_COOKIE_MAX_AGE = 60 * 60 * 24 * 365 * 10;
const SYNC_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export type SyncStatus = "starting" | "synced" | "syncing" | "offline" | "conflict";

type SyncMessage = {
  source: string;
  /** Only the records that changed. */
  state: Record<string, unknown>;
};

export type DeferredRemoteState<T> = {
  state: T;
  revision: number;
};

export type SyncPushSkipMarker = Pick<AppState, "clientId" | "revision" | "updatedAt">;

export function createSyncPushSkipMarker(state: AppState): SyncPushSkipMarker {
  return {
    clientId: state.clientId,
    revision: state.revision,
    updatedAt: state.updatedAt,
  };
}

export function shouldSkipSyncPush(
  marker: SyncPushSkipMarker | null,
  state: AppState,
): boolean {
  return Boolean(
    marker &&
    marker.clientId === state.clientId &&
    marker.revision === state.revision &&
    marker.updatedAt === state.updatedAt,
  );
}

export function createInteractionSyncGate<T>() {
  let interactionOpen = false;
  let deferred: DeferredRemoteState<T> | null = null;

  return {
    setInteractionOpen(isOpen: boolean): DeferredRemoteState<T> | null {
      interactionOpen = isOpen;
      if (isOpen || !deferred) return null;
      const next = deferred;
      deferred = null;
      return next;
    },
    defer(state: T, revision: number): boolean {
      if (!interactionOpen) return false;
      if (!deferred || revision >= deferred.revision) {
        deferred = { state, revision };
      }
      return true;
    },
  };
}

export function getSyncKey(storage?: Pick<Storage, "getItem" | "setItem"> | null): string {
  const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
  const fromUrl = params.get("sync") ?? "";
  if (SYNC_PATTERN.test(fromUrl)) {
    persistSyncKey(fromUrl, storage);
    writeSyncCookie(fromUrl);
    return fromUrl;
  }

  const fromCookie = readSyncCookie();
  if (SYNC_PATTERN.test(fromCookie)) {
    persistSyncKey(fromCookie, storage);
    return fromCookie;
  }

  try {
    const stored = storage?.getItem(SYNC_KEY) ?? "";
    if (SYNC_PATTERN.test(stored)) return stored;
  } catch {
    // Fall through to a session-usable key.
  }

  const key = createSyncKey();
  persistSyncKey(key, storage, false);
  writeSyncCookie(key);
  return key;
}

export function pairSyncKey(
  value: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
): string | null {
  const candidate = value.trim();
  const fromLink = (() => {
    try {
      return new URL(candidate).searchParams.get("sync") ?? "";
    } catch {
      return candidate;
    }
  })();
  if (!SYNC_PATTERN.test(fromLink)) return null;
  persistSyncKey(fromLink, storage);
  writeSyncCookie(fromLink);
  return fromLink;
}

function createSyncKey(): string {
  const values = new Uint8Array(22);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(values);
  } else {
    for (let index = 0; index < values.length; index += 1) {
      values[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(values, (value) => SYNC_ALPHABET[value & 63]).join("");
}

function persistSyncKey(
  key: string,
  storage?: Pick<Storage, "getItem" | "setItem"> | null,
  adoptRemote = true,
): void {
  try {
    const previous = storage?.getItem(SYNC_KEY) ?? "";
    if (adoptRemote && previous !== key) storage?.setItem(SYNC_ADOPT_REMOTE_KEY, key);
    storage?.setItem(SYNC_KEY, key);
  } catch {
    // The URL or pairing cookie remains authoritative when storage is unavailable.
  }
}

function readSyncCookie(): string {
  if (typeof document === "undefined") return "";
  const prefix = `${SYNC_KEY}=`;
  const entry = document.cookie
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix));
  if (!entry) return "";
  try {
    return decodeURIComponent(entry.slice(prefix.length));
  } catch {
    return "";
  }
}

function writeSyncCookie(key: string): void {
  if (typeof document === "undefined") return;
  document.cookie = `${SYNC_KEY}=${encodeURIComponent(key)}; Path=/; Max-Age=${SYNC_COOKIE_MAX_AGE}; Secure; SameSite=Strict`;
}

export function consumeRemoteAdoption(
  key: string,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
): boolean {
  try {
    const pendingKey = storage?.getItem(SYNC_ADOPT_REMOTE_KEY) ?? "";
    if (pendingKey !== key) return false;
    storage?.removeItem(SYNC_ADOPT_REMOTE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function getSyncLink(key: string): string {
  const origin = typeof window === "undefined" ? "http://127.0.0.1:18780" : window.location.origin;
  return `${origin}/?sync=${encodeURIComponent(key)}`;
}

export function getAndroidSyncLink(key: string): string {
  return `daymark://sync/${encodeURIComponent(key)}`;
}

function syncHttpError(message: string, status: number): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

async function readSyncPayload(response: Response, operation: string): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    throw syncHttpError(`Sync ${operation} returned malformed JSON.`, response.status);
  }
}

function parseSyncEnvelope(
  payload: unknown,
  operation: string,
  status: number,
): { state: AppState; revision: number } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw syncHttpError(`Sync ${operation} returned a malformed response.`, status);
  }
  const envelope = payload as { state?: unknown; revision?: unknown };
  if (typeof envelope.revision !== "number" || !Number.isInteger(envelope.revision) || envelope.revision < 0) {
    throw syncHttpError(`Sync ${operation} returned an invalid revision.`, status);
  }
  let state: AppState;
  try {
    state = migrate(envelope.state);
  } catch {
    throw syncHttpError(`Sync ${operation} returned an invalid state.`, status);
  }
  if (state.revision !== envelope.revision) {
    throw syncHttpError(`Sync ${operation} returned mismatched state metadata.`, status);
  }
  return { state, revision: envelope.revision };
}

function parseConflictPayload(
  payload: unknown,
  status: number,
): { state: AppState | null; revision: number } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw syncHttpError("Sync conflict returned a malformed response.", status);
  }
  const envelope = payload as { state?: unknown; revision?: unknown };
  if (typeof envelope.revision !== "number" || !Number.isInteger(envelope.revision) || envelope.revision < 0) {
    throw syncHttpError("Sync conflict returned an invalid revision.", status);
  }
  if (envelope.state === null || envelope.state === undefined) {
    return { state: null, revision: envelope.revision };
  }
  let state: AppState;
  try {
    state = migrate(envelope.state);
  } catch {
    throw syncHttpError("Sync conflict returned an invalid state.", status);
  }
  if (state.revision !== envelope.revision) {
    throw syncHttpError("Sync conflict returned mismatched state metadata.", status);
  }
  return { state, revision: envelope.revision };
}

export async function pullSyncState(
  key: string,
  signal?: AbortSignal,
): Promise<{ state: AppState | null; revision: number }> {
  const response = await fetch(`/api/sync/${encodeURIComponent(key)}`, {
    headers: { Accept: "application/json" },
    signal,
  });
  if (response.status === 404) return { state: null, revision: 0 };
  if (!response.ok) throw syncHttpError(`Sync read failed (${response.status}).`, response.status);
  return parseSyncEnvelope(await readSyncPayload(response, "read"), "read", response.status);
}

export async function waitForSyncChange(
  key: string,
  afterRevision: number,
  signal?: AbortSignal,
): Promise<{ state: AppState | null; revision: number }> {
  const response = await fetch(
    `/api/sync/${encodeURIComponent(key)}/changes?after=${encodeURIComponent(afterRevision)}`,
    { headers: { Accept: "application/json" }, signal },
  );
  if (response.status === 204) return { state: null, revision: afterRevision };
  if (!response.ok) throw syncHttpError(`Sync change stream failed (${response.status}).`, response.status);
  return parseSyncEnvelope(await readSyncPayload(response, "change stream"), "change stream", response.status);
}

export async function pushSyncState(
  key: string,
  state: AppState,
  expectedRevision: number,
  signal?: AbortSignal,
): Promise<{ state: AppState; revision: number }> {
  const response = await fetch(`/api/sync/${encodeURIComponent(key)}`, {
    method: "PUT",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevision, state }),
    signal,
  });
  if (response.status === 409) {
    const conflict = parseConflictPayload(await readSyncPayload(response, "conflict"), response.status);
    const error = new Error("Sync conflict.");
    Object.assign(error, {
      code: "conflict",
      status: response.status,
      state: conflict.state,
      revision: conflict.revision,
      missingState: conflict.state === null,
    });
    throw error;
  }
  if (!response.ok) throw syncHttpError(`Sync write failed (${response.status}).`, response.status);
  return parseSyncEnvelope(await readSyncPayload(response, "write"), "write", response.status);
}


// Deletion tombstones are authoritative across sync (round-3 law): a record
// deleted on either side stays deleted unless a LIVE record on the other side
// is newer than the tombstone (an explicit re-create). Without this, completing
// an Order item (which deletes it locally) got resurrected by the other side's
// stale live copy — the user saw the Complete button "do nothing".
function enforceDeletionTombstones(merged, local, remote) {
  const tombs = { ...(local?.syncTombstones ?? {}), ...(remote?.syncTombstones ?? {}) };
  const keys = Object.keys(tombs);
  merged.syncTombstones = { ...(merged?.syncTombstones ?? {}), ...tombs };
  if (!keys.length) return merged;
  for (const key of keys) {
    const sep = key.indexOf(":");
    const collection = key.slice(0, sep);
    const id = key.slice(sep + 1);
    const live = merged?.[collection]?.[id];
    if (!live) continue;
    const tombAt = String(tombs[key]?.updatedAt ?? tombs[key]?.deletedAt ?? "");
    if (tombAt && String(live.updatedAt ?? "") <= tombAt) {
      delete merged[collection][id];
    }
  }
  return merged;
}
export function mergeSyncStates(local: AppState, remote: AppState): AppState {
  const newerRecord = <T extends { updatedAt: string }>(
    left: Record<string, T>,
    right: Record<string, T>,
  ): Record<string, T> => {
    const merged: Record<string, T> = { ...right };
    Object.entries(left).forEach(([id, value]) => {
      const other = right[id];
      if (!other || compareRecordAuthority(value, other) > 0) merged[id] = cloneJson(value);
    });
    return merged;
  };
  // Sticky completion for tasks: the last-write-wins record can be a stale
  // device's copy (the boot-time rollover re-dates a task another device
  // already completed, making its un-completed record win on updatedAt). A
  // completion is only ever undone by an explicit reopen, which stamps
  // reopenedAt; so the merged task carries the newest completion unless a
  // reopen is newer still.
  const mergeTasks = (
    left: Record<string, Task>,
    right: Record<string, Task>,
  ): Record<string, Task> => {
    const merged = newerRecord(left, right);
    Object.entries(merged).forEach(([id, record]) => {
      const a = left[id];
      const b = right[id];
      const lastCompletedAt = latestTimestamp(a?.completedAt, b?.completedAt);
      const lastReopenedAt = latestTimestamp(a?.reopenedAt, b?.reopenedAt);
      if (!lastCompletedAt && !lastReopenedAt) return;
      const completionIsSticky = Boolean(lastCompletedAt)
        && (!lastReopenedAt || compareMutationTimestamp(lastCompletedAt, lastReopenedAt) > 0);
      if (completionIsSticky) {
        if (record.completedAt !== lastCompletedAt) {
          const source = compareMutationTimestamp(a?.completedAt ?? "", b?.completedAt ?? "") >= 0 ? a : b;
          record.completedAt = lastCompletedAt;
          record.completionContext = cloneJson(source?.completionContext ?? record.completionContext ?? null);
        }
      } else if (record.completedAt) {
        record.completedAt = null;
        record.completionContext = null;
      }
      // Whichever copy won, the latest reopening must stay known. Without it, a device that
      // still holds the completed copy would complete the task again.
      if (lastReopenedAt && record.reopenedAt !== lastReopenedAt) record.reopenedAt = lastReopenedAt;
    });
    return merged;
  };
  const localReminders = canonicalizeReminders(local.reminders);
  const remoteReminders = canonicalizeReminders(remote.reminders);
  const mergedReminders = newerRecord(localReminders, remoteReminders);
  const authoritativeState = compareRecordAuthority(local, remote) >= 0 ? local : remote;

  const merged: AppState = {
    ...cloneJson(remote),
    schemaVersion: CURRENT_SCHEMA_VERSION,
    revision: Math.max(local.revision, remote.revision),
    updatedAt: compareMutationTimestamp(local.updatedAt, remote.updatedAt) >= 0 ? local.updatedAt : remote.updatedAt,
    clientId: local.clientId,
    projects: newerRecord(local.projects, remote.projects),
    sections: newerRecord(local.sections, remote.sections),
    filters: newerRecord(local.filters, remote.filters),
    tasks: mergeTasks(local.tasks, remote.tasks),
    orderItems: newerRecord(local.orderItems, remote.orderItems),
    notes: newerRecord(local.notes, remote.notes),
    reminders: canonicalizeReminders(mergedReminders),
    diaryEntries: newerRecord(local.diaryEntries, remote.diaryEntries),
    preferences: cloneJson(authoritativeState.preferences),
    undoStack: cloneJson(authoritativeState.undoStack),
    syncTombstones: canonicalizeReminderTombstones(
      mergeTombstones(
        canonicalizeReminderTombstones(local.syncTombstones, local.reminders),
        canonicalizeReminderTombstones(remote.syncTombstones, remote.reminders),
      ),
      { ...local.reminders, ...remote.reminders, ...mergedReminders },
    ),
  };
  applyTombstones(merged);
  return enforceDeletionTombstones(merged, local, remote);;
}

export function rebaseSyncConflict(
  local: AppState,
  remote: AppState,
  remoteRevision: number,
  now = new Date().toISOString(),
): AppState {
  const merged = mergeSyncStates(local, remote);
  return {
    ...merged,
    revision: Math.max(local.revision, remote.revision, remoteRevision) + 1,
    updatedAt: now,
  };
}

export function syncStatesMatch(left: AppState, right: AppState): boolean {
  return stableSerialize(syncComparableState(left)) === stableSerialize(syncComparableState(right));
}

function latestTimestamp(
  left: string | null | undefined,
  right: string | null | undefined,
): string | null {
  if (!left && !right) return null;
  if (!left) return right ?? null;
  if (!right) return left;
  return compareMutationTimestamp(left, right) >= 0 ? left : right;
}

function syncComparableState(state: AppState): Omit<AppState, "clientId" | "revision" | "updatedAt"> {
  const comparable = cloneJson(state) as AppState & {
    clientId?: string;
    revision?: number;
    updatedAt?: string;
  };
  delete comparable.clientId;
  delete comparable.revision;
  delete comparable.updatedAt;
  // Server-internal fields (__syncKey, __knownKeys, …) must never participate
  // in the comparison: if a server ever echoes one back, the equality would
  // never hold and this client would push the full document in a tight loop.
  for (const key of Object.keys(comparable)) if (key.startsWith("__")) delete comparable[key];
  comparable.reminders = canonicalizeReminders(comparable.reminders);
  comparable.syncTombstones = canonicalizeReminderTombstones(comparable.syncTombstones, comparable.reminders);
  return comparable;
}

function mergeTombstones(
  local: AppState["syncTombstones"],
  remote: AppState["syncTombstones"],
): AppState["syncTombstones"] {
  const merged = { ...(remote ?? {}) };
  Object.entries(local ?? {}).forEach(([key, tombstone]) => {
    const other = merged[key];
    if (!other || compareTombstoneAuthority(tombstone, other) > 0) {
      merged[key] = cloneJson(tombstone);
    }
  });
  return merged;
}

function applyTombstones(state: AppState): void {
  const collections: Record<string, Record<string, { updatedAt: string }>> = {
    projects: state.projects,
    sections: state.sections,
    filters: state.filters,
    tasks: state.tasks,
    orderItems: state.orderItems,
    notes: state.notes,
    reminders: state.reminders,
    diaryEntries: state.diaryEntries,
  };
  Object.entries(state.syncTombstones ?? {}).forEach(([key, tombstone]) => {
    const separator = key.indexOf(":");
    if (separator < 1) return;
    const collection = key.slice(0, separator);
    const id = key.slice(separator + 1);
    const record = collections[collection]?.[id];
    if (!record) return;
    // A stale copy of the deleted record (identical updatedAt) that is merged
    // back from another device must stay deleted even when a skewed clock
    // makes its updatedAt look newer than the deletion. A legitimate restore
    // receives a fresh updatedAt plus a cleared tombstone, so it survives.
    const deletedRecordUpdatedAt = tombstone.deletedRecordUpdatedAt;
    const isStaleDeletedRecord = deletedRecordUpdatedAt !== undefined && deletedRecordUpdatedAt === record.updatedAt;
    if (isStaleDeletedRecord || compareMutationTimestamp(tombstone.deletedAt, record.updatedAt) >= 0) {
      delete collections[collection][id];
    }
  });
}

export function createSyncChannel(
  key: string,
  source: string,
  onState: (state: Record<string, unknown>) => void,
): { publish: (state: Record<string, unknown>) => void; close: () => void } | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(`daymark-sync:${key}`);
  const handleMessage = (event: MessageEvent<SyncMessage>) => {
    if (event.data?.source === source || !event.data?.state) return;
    onState(event.data.state);
  };
  channel.addEventListener("message", handleMessage);
  return {
    publish: (state) => channel.postMessage({ source, state: cloneJson(state) } satisfies SyncMessage),
    close: () => {
      channel.removeEventListener("message", handleMessage);
      channel.close();
    },
  };
}
