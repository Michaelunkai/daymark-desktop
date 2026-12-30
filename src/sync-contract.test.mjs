import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);

test("the client keeps the sync contract", async () => {
  const [sync, app, main] = await Promise.all([
    readFile(new URL("./core/sync.ts", new URL("./src/", root)), "utf8"),
    readFile(new URL("./App.jsx", new URL("./src/", root)), "utf8"),
    readFile(new URL("./main.jsx", new URL("./src/", root)), "utf8"),
  ]);
  assert.match(sync, /\/api\/sync\//);
  assert.match(sync, /expectedRevision/);
  assert.match(sync, /mergeSyncStates/);
  assert.match(sync, /rebaseSyncConflict/);
  assert.match(sync, /readSyncCookie/);
  assert.match(sync, /writeSyncCookie/);
  assert.match(sync, /BroadcastChannel/);
  assert.match(sync, /createInteractionSyncGate/);
  assert.match(sync, /createSyncPushSkipMarker/);
  assert.match(sync, /shouldSkipSyncPush/);
  assert.match(sync, /waitForSyncChange/);
  assert.match(sync, /const mergedReminders = newerRecord\(localReminders, remoteReminders\)/);
  assert.match(sync, /canonicalizeReminderTombstones/);
  assert.match(sync, /compareRecordAuthority/);
  assert.match(sync, /compareTombstoneAuthority/);
  assert.match(sync, /parseSyncEnvelope/);
  assert.match(sync, /mismatched state metadata/);
  // The app itself syncs through the engine; its behaviour is proven in core/sync-engine.test.ts.
  assert.match(app, /new SyncEngine\(\{/);
  assert.match(app, /isHeld: \(\) => taskEditorOpenRef\.current/);
  assert.match(app, /engine\.stop\(\)/);
  assert.match(app, /addEventListener\('online', reconnect\)/);
  assert.match(main, /daymark\.canonical-workspace=1/);
  assert.match(main, /pairCanonicalWorkspace\(\)/);
  assert.doesNotMatch(main, /await pairCanonicalWorkspace\(\)/);
  assert.match(main, /method:\s*'POST'/);
});
