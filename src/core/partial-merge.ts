import { mergeSyncStates } from "./sync";
import { migrate } from "./storage";
import type { AppState } from "./types";
import { META_FIELDS, SYNC_COLLECTIONS, allKeys, changedKeys, deepEqual, pickKeys, readKey, shareStructure, splitKey } from "./records";

type AnyRecord = Record<string, unknown>;
type Bag = Record<string, unknown>;

export type RemoteMerge = {
  state: AppState;
  /** Keys whose local value changed. */
  changed: string[];
  /** Keys where this device holds something newer than the server sent. */
  ahead: string[];
};

/**
 * Merge a server payload into the local state. The payload may be the whole
 * document or only the records changed since a revision. The merge rules are the
 * ones in mergeSyncStates; this only narrows them to the records concerned.
 */
export function mergeRemote(local: AppState, payload: AnyRecord, full: boolean): RemoteMerge {
  const keys = new Set<string>(allKeys(payload));
  if (full) for (const key of allKeys(local)) keys.add(key);
  // A tombstone concerns its record, and a record concerns its tombstone.
  for (const key of [...keys]) {
    const [collection, id] = splitKey(key);
    if (collection === "syncTombstones") keys.add(id);
    else keys.add(`syncTombstones:${key}`);
  }
  // Reminders can match each other by meaning, not only by id: always consider all of them.
  if ([...keys].some((key) => key.includes("reminders:"))) {
    for (const id of Object.keys(local.reminders)) keys.add(`reminders:${id}`);
    for (const id of Object.keys(local.syncTombstones ?? {})) if (id.startsWith("reminders:")) keys.add(`syncTombstones:${id}`);
  }

  const empty = Object.fromEntries(SYNC_COLLECTIONS.map((collection) => [collection, {}]));
  const metaDefaults = Object.fromEntries(META_FIELDS.map((field) => [field, local[field]]));
  const remote = migrate({
    ...empty,
    ...metaDefaults,
    ...payload,
    clientId: payload.clientId ?? local.clientId,
    updatedAt: payload.updatedAt ?? local.updatedAt,
    revision: payload.revision ?? local.revision,
  });
  const mine = { ...empty, ...metaDefaults, ...pickKeys(local, keys) } as unknown as AppState;
  const merged = mergeSyncStates(mine, remote) as unknown as AnyRecord;

  for (const collection of SYNC_COLLECTIONS) for (const id of Object.keys((merged[collection] ?? {}) as Bag)) keys.add(`${collection}:${id}`);

  const next = { ...local } as unknown as AnyRecord;
  const touched = new Set([...keys].map((key) => splitKey(key)[0]));
  for (const collection of touched) next[collection] = { ...((next[collection] ?? {}) as Bag) };
  for (const key of keys) {
    const [collection, id] = splitKey(key);
    const value = ((merged[collection] ?? {}) as Bag)[id];
    if (value === undefined) delete (next[collection] as Bag)[id];
    else (next[collection] as Bag)[id] = value;
  }
  for (const field of META_FIELDS) next[field] = merged[field];
  next.updatedAt = merged.updatedAt;
  next.revision = Math.max(local.revision, Number(payload.revision ?? 0));

  const state = shareStructure(local, next as unknown as AppState);
  const ahead = [...keys].filter((key) => {
    const value = readKey(state, key);
    const theirs = readKey(remote, key);
    // Nothing to send for a record that is gone: its tombstone carries the deletion.
    if (value === undefined) return false;
    // Tombstone metadata may legitimately differ between devices; only the deletion time decides.
    if (key.startsWith("syncTombstones:")) return deletedAt(value) !== deletedAt(theirs);
    return !deepEqual(value, theirs);
  });
  if (payload.preferences !== undefined && !deepEqual(state.preferences, payload.preferences)) ahead.push("meta:preferences");
  return { state, changed: changedKeys(local, state), ahead };
}

function deletedAt(value: unknown): string {
  return String((value as { deletedAt?: string } | undefined)?.deletedAt ?? "");
}
