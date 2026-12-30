// Record-level view of the workspace. Everything that syncs is addressed as
// "<collection>:<id>", so a change can be stored and sent as only the records
// it touched instead of the whole (multi-megabyte) document.
import type { AppState } from "./types";

export const RECORD_COLLECTIONS = [
  "projects",
  "sections",
  "filters",
  "tasks",
  "orderItems",
  "notes",
  "diaryEntries",
  "reminders",
] as const;
export const SYNC_COLLECTIONS = [...RECORD_COLLECTIONS, "syncTombstones"] as const;
export const META_FIELDS = ["preferences", "undoStack"] as const;

type AnyRecord = Record<string, unknown>;
type Bag = Record<string, unknown>;

/** Deep copy of JSON data. Strings are shared, so this is far cheaper than structuredClone. */
export function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneJson) as unknown as T;
  if (value && typeof value === "object") {
    const copy: AnyRecord = {};
    for (const key of Object.keys(value)) copy[key] = cloneJson((value as AnyRecord)[key]);
    return copy as T;
  }
  return value;
}

/** Deep equality for JSON data. Key order and undefined-valued keys do not matter. */
export function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  if (Array.isArray(left)) {
    const other = right as unknown[];
    return left.length === other.length && left.every((entry, index) => deepEqual(entry, other[index]));
  }
  const a = left as AnyRecord;
  const b = right as AnyRecord;
  for (const key of Object.keys(a)) if (a[key] !== undefined && !deepEqual(a[key], b[key])) return false;
  for (const key of Object.keys(b)) if (b[key] !== undefined && a[key] === undefined) return false;
  return true;
}

/** Give back `previous` wherever `next` is unchanged, so object identity marks exactly what changed. */
export function shareStructure<T extends object>(previous: T, next: T): T {
  const result = { ...next } as AnyRecord;
  const before = previous as AnyRecord;
  for (const field of Object.keys(result)) {
    const oldValue = before[field];
    const newValue = result[field];
    if (oldValue === newValue) continue;
    if ((SYNC_COLLECTIONS as readonly string[]).includes(field) && isBag(oldValue) && isBag(newValue)) {
      const merged: Bag = {};
      let changed = Object.keys(oldValue).length !== Object.keys(newValue).length;
      for (const id of Object.keys(newValue)) {
        if (deepEqual(oldValue[id], newValue[id]) && id in oldValue) merged[id] = oldValue[id];
        else {
          merged[id] = newValue[id];
          changed = true;
        }
      }
      result[field] = changed ? merged : oldValue;
    } else if (deepEqual(oldValue, newValue)) {
      result[field] = oldValue;
    }
  }
  return result as T;
}

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function bag(state: unknown, collection: string): Bag {
  const value = (state as AnyRecord | null | undefined)?.[collection];
  return isBag(value) ? value : {};
}

/** Keys whose object identity differs. Use on states that went through shareStructure. */
export function changedKeys(previous: AppState, next: AppState): string[] {
  const keys: string[] = [];
  for (const collection of SYNC_COLLECTIONS) {
    const before = bag(previous, collection);
    const after = bag(next, collection);
    if (before === after) continue;
    for (const id of Object.keys(after)) if (before[id] !== after[id]) keys.push(`${collection}:${id}`);
    for (const id of Object.keys(before)) if (!(id in after)) keys.push(`${collection}:${id}`);
  }
  for (const field of META_FIELDS) if (previous[field] !== next[field]) keys.push(`meta:${field}`);
  return keys;
}

export function splitKey(key: string): [string, string] {
  const at = key.indexOf(":");
  return [key.slice(0, at), key.slice(at + 1)];
}

export function readKey(state: AppState, key: string): unknown {
  const [collection, id] = splitKey(key);
  return collection === "meta" ? (state as unknown as AnyRecord)[id] : bag(state, collection)[id];
}

export function allKeys(state: unknown): string[] {
  return SYNC_COLLECTIONS.flatMap((collection) =>
    Object.keys(bag(state, collection)).map((id) => `${collection}:${id}`),
  );
}

/** A document holding only the given keys. Missing records are simply left out. */
export function pickKeys(state: AppState, keys: Iterable<string>): AnyRecord {
  const partial: AnyRecord = {
    schemaVersion: state.schemaVersion,
    revision: state.revision,
    clientId: state.clientId,
    updatedAt: state.updatedAt,
  };
  for (const key of keys) {
    const value = readKey(state, key);
    if (value === undefined) continue;
    const [collection, id] = splitKey(key);
    if (collection === "meta") partial[id] = value;
    else ((partial[collection] ??= {}) as Bag)[id] = value;
  }
  return partial;
}

/**
 * Order-independent fingerprint of every record version in the workspace. Client
 * and server compute it the same way; a difference while nothing is waiting to be
 * sent proves that an update was missed, and triggers a full reconciliation.
 */
export function stateDigest(state: unknown): string {
  let sum = 0;
  let count = 0;
  for (const collection of RECORD_COLLECTIONS) {
    const records = bag(state, collection);
    for (const id of Object.keys(records)) {
      const record = records[id] as { updatedAt?: string; completedAt?: string | null } | null;
      const text = `${collection}:${id}:${record?.updatedAt ?? ""}:${record?.completedAt ?? ""}`;
      let hash = 0x811c9dc5;
      for (let index = 0; index < text.length; index += 1) {
        hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
      }
      sum = (sum + (hash >>> 0)) >>> 0;
      count += 1;
    }
  }
  return `${count}.${sum.toString(16)}`;
}
