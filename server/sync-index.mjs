// Knows at which revision every record last changed, so a client can be sent only
// what changed since the revision it already holds.
import { SYNC_COLLECTIONS, deepEqual, stateDigest } from "./core.mjs";

const COLLECTIONS = [...SYNC_COLLECTIONS, "labels"];
const META = ["preferences", "undoStack", "usage"];

export function createSyncIndex() {
  let texts = new Map(); // key -> serialized record
  let revisions = new Map(); // key -> revision of its last change
  let floor = 0; // history before this revision is unknown
  let digest = "";

  return {
    /** Serialize the state and note what changed. Returns the JSON document. */
    commit(state, revision, { reset = false } = {}) {
      const nextTexts = new Map();
      const nextRevisions = new Map();
      const known = !reset && texts.size > 0;
      if (!known) floor = revision;
      const parts = [];
      for (const [field, value] of Object.entries(state)) {
        if (value === undefined) continue;
        if (COLLECTIONS.includes(field) && value && typeof value === "object") {
          const rows = [];
          for (const [id, record] of Object.entries(value)) {
            const text = JSON.stringify(record);
            if (text === undefined) continue;
            const key = `${field}:${id}`;
            nextTexts.set(key, text);
            nextRevisions.set(key, known && texts.get(key) === text ? revisions.get(key) : revision);
            rows.push(`${JSON.stringify(id)}:${text}`);
          }
          parts.push(`${JSON.stringify(field)}:{${rows.join(",")}}`);
          continue;
        }
        const text = JSON.stringify(value);
        if (text === undefined) continue;
        if (META.includes(field)) {
          const key = `meta:${field}`;
          nextTexts.set(key, text);
          nextRevisions.set(key, known && texts.get(key) === text ? revisions.get(key) : revision);
        }
        parts.push(`${JSON.stringify(field)}:${text}`);
      }
      texts = nextTexts;
      revisions = nextRevisions;
      digest = stateDigest(state);
      return `{${parts.join(",")}}`;
    },
    digest: () => digest,
    covers: (after) => after >= floor,
    /** Records changed after `after`. Records the client just sent unchanged are left out. */
    since(state, after, sent = null) {
      const partial = { schemaVersion: state.schemaVersion, clientId: state.clientId, updatedAt: state.updatedAt };
      for (const [key, revision] of revisions) {
        if (revision <= after) continue;
        const at = key.indexOf(":");
        const collection = key.slice(0, at);
        const id = key.slice(at + 1);
        const value = collection === "meta" ? state[id] : state[collection]?.[id];
        if (value === undefined) continue;
        if (sent && deepEqual(collection === "meta" ? sent[id] : sent[collection]?.[id], value)) continue;
        if (collection === "meta") partial[id] = value;
        else (partial[collection] ??= {})[id] = value;
      }
      return partial;
    },
  };
}
