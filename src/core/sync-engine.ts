// Keeps one workspace store and the server in step, sending and receiving only
// the records that changed.
//
//  - The cursor is the server revision this device fully holds. Every answer
//    covers everything after the cursor it was asked for, so moving the cursor
//    forward can never skip another device's change.
//  - Local edits are queued durably by the store and leave the queue only when
//    the server confirmed that exact version of the record.
//  - Each answer carries a fingerprint of the server's workspace. If it differs
//    while nothing is queued, something was missed: the full document is pulled
//    and merged.
import type { WorkspaceStore } from "./workspace-store";
import type { SyncStatus } from "./sync";
import { stateDigest } from "./records";

type AnyRecord = Record<string, unknown>;
type Envelope = { revision: number; delta?: boolean; digest?: string; state: AnyRecord };

export type SyncEngineOptions = {
  store: WorkspaceStore;
  key: string;
  fetch?: typeof globalThis.fetch;
  /** Candidate server addresses, best first. An empty string means "same origin". */
  origins?: () => string[];
  onStatus?: (status: SyncStatus) => void;
  /** The server does not know this key (any more): the device has to be paired again. */
  onUnpaired?: () => void;
  /** The address that just answered. */
  onAddress?: (origin: string) => void;
  /** True while remote changes must wait, for example while an editor is open. */
  isHeld?: () => boolean;
  now?: () => number;
};

const POLL_SECONDS = 25;
const POLL_DEADLINE = 35_000;
const FULL_DEADLINE = 60_000;
const SMALL_DEADLINE = 12_000;
const STALE_PUSH = 2_000;
const MIN_POLL = 2_000;
const PROBE_DEADLINE = 4_000;
const FULL_CHECK_INTERVAL = 10 * 60_000;
const MAX_RETRY = 30_000;

export class SyncEngine {
  private readonly store: WorkspaceStore;
  private readonly key: string;
  private readonly options: SyncEngineOptions;
  private readonly request: typeof globalThis.fetch;
  private stopController = new AbortController();
  private pollController: AbortController | null = null;
  private pushController: AbortController | null = null;
  private pushStartedAt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private pushing = false;
  private paused = false;
  private failures = 0;
  private wake: (() => void) | null = null;
  private held: Array<{ envelope: Envelope; full: boolean }> = [];
  private lastFullCheck = 0;
  private origin = "";
  private unsubscribe: (() => void) | null = null;
  private status: SyncStatus = "starting";

  constructor(options: SyncEngineOptions) {
    this.options = options;
    this.store = options.store;
    this.key = options.key;
    this.request = options.fetch ?? ((...input) => globalThis.fetch(...input));
  }

  start(): void {
    this.unsubscribe = this.store.onLocalChange(() => void this.push());
    void this.run();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.unsubscribe?.();
    this.stopController.abort();
    this.pollController?.abort();
    this.wake?.();
  }

  /** The app is hidden: hold no connection open. */
  pause(): void {
    this.paused = true;
    this.pollController?.abort();
  }

  /** The app is visible again, or the network came back: check now, on fresh connections. */
  resume(): void {
    this.paused = false;
    this.failures = 0;
    this.pollController?.abort();
    // A push stuck on a connection that died with the old network must not block the queue.
    if (this.pushController && this.now() - this.pushStartedAt > STALE_PUSH) this.pushController.abort();
    this.wake?.();
    void this.push();
  }

  /** Call when isHeld() turned false. */
  release(): void {
    const waiting = this.held;
    this.held = [];
    for (const { envelope, full } of waiting) this.apply(envelope, full);
  }

  private setStatus(status: SyncStatus): void {
    if (this.status === status || this.stopped) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  private async run(): Promise<void> {
    let immediate = true;
    while (!this.stopped) {
      if (this.paused) {
        await this.sleep(null);
        immediate = true;
        continue;
      }
      try {
        // Held answers count as seen, or the same change would be delivered in a tight loop.
        const seen = this.held.at(-1)?.envelope.revision ?? this.cursorRevision();
        if (seen === null) await this.pullFull();
        else {
          const began = this.now();
          const news = await this.poll(seen, immediate ? 0 : POLL_SECONDS);
          // A server that cannot wait must not turn this into a request storm.
          if (!news && !immediate && this.now() - began < MIN_POLL) await this.sleep(MIN_POLL);
        }
        immediate = false;
        this.failures = 0;
        if (this.store.pending()) void this.push();
        else this.setStatus("synced");
      } catch (error) {
        if (this.stopped) return;
        if (this.paused || isAbort(error)) {
          immediate = true;
          continue;
        }
        this.fail();
        immediate = true;
        await this.sleep(this.retryDelay());
      }
    }
  }

  private cursorRevision(): number | null {
    const cursor = this.store.cursor();
    return cursor && cursor.key === this.key ? cursor.revision : null;
  }

  private async pullFull(): Promise<void> {
    this.lastFullCheck = this.now();
    const envelope = await this.call("GET", "", undefined, FULL_DEADLINE);
    if (!envelope) throw new Error("Sync returned nothing.");
    this.receive(envelope, true);
  }

  /** @returns whether anything new arrived. */
  private async poll(after: number, wait: number): Promise<boolean> {
    const controller = new AbortController();
    this.pollController = controller;
    try {
      const envelope = await this.call(
        "GET",
        `/changes?after=${after}&delta=1&wait=${wait}`,
        undefined,
        wait ? POLL_DEADLINE : SMALL_DEADLINE,
        controller.signal,
      );
      if (envelope) this.receive(envelope, !envelope.delta);
      return envelope !== null;
    } finally {
      if (this.pollController === controller) this.pollController = null;
    }
  }

  /** Send everything queued. One request at a time; edits made meanwhile go in the next one. */
  async push(): Promise<void> {
    if (this.pushing || this.stopped) return;
    if (this.cursorRevision() === null) return; // The first pull decides what has to be sent.
    this.pushing = true;
    try {
      for (let pending = this.store.pending(); pending && !this.stopped; pending = this.store.pending()) {
        this.setStatus("syncing");
        this.pushController = new AbortController();
        this.pushStartedAt = this.now();
        const envelope = await this.call(
          "PUT",
          "",
          { expectedRevision: this.cursorRevision() ?? 0, delta: true, state: pending.state },
          pending.keys.length > 50 ? FULL_DEADLINE : SMALL_DEADLINE,
          this.pushController.signal,
        );
        if (!envelope) throw new Error("Sync write failed.");
        this.store.confirm(pending);
        this.receive(envelope, !envelope.delta);
        this.failures = 0;
      }
      this.setStatus("synced");
    } catch (error) {
      if (this.stopped) return;
      this.fail();
      const delay = this.retryDelay();
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => {
        if (!this.stopped && this.store.pending()) void this.push();
      }, delay);
      if (!isAbort(error)) console.warn(`[daymark] sync push failed, retrying in ${delay}ms`);
    } finally {
      this.pushController = null;
      this.pushing = false;
    }
  }

  private receive(envelope: Envelope, full: boolean): void {
    if (this.stopped) return;
    if (this.options.isHeld?.()) {
      this.held.push({ envelope, full });
      // Not applied yet, so the durable cursor stays; the server resends after a restart.
      return;
    }
    this.apply(envelope, full);
  }

  private apply(envelope: Envelope, full: boolean): void {
    const current = this.cursorRevision() ?? 0;
    this.store.applyRemote({ ...envelope.state, revision: envelope.revision }, {
      full,
      cursor: { key: this.key, revision: Math.max(current, envelope.revision) },
    });
    if (envelope.digest && envelope.revision >= current) this.verify(envelope.digest);
  }

  private verify(digest: string): void {
    if (this.store.pending() || this.held.length || this.pushing) return;
    if (stateDigest(this.store.getState()) === digest) return;
    if (this.now() - this.lastFullCheck < FULL_CHECK_INTERVAL) return;
    console.warn("[daymark] local copy differs from the server; reconciling");
    this.store.forgetCursor();
    this.pollController?.abort();
  }

  private async call(
    method: "GET" | "PUT",
    path: string,
    body: unknown,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<Envelope | null> {
    const origins = this.options.origins?.() ?? [""];
    // The address that worked last goes first; the others are tried when it stops answering.
    const ordered = [this.origin, ...origins].filter((origin, index, list) => origins.includes(origin) && list.indexOf(origin) === index);
    let failure: unknown = new Error("No server address.");
    for (const origin of ordered) {
      if (ordered.length > 1 && !(await this.reachable(origin))) {
        failure = new Error(`Daymark server not reachable at ${origin}`);
        continue;
      }
      const response = await this.request(`${origin}/api/sync/${encodeURIComponent(this.key)}${path}`, {
        method,
        headers: body === undefined ? { Accept: "application/json" } : { Accept: "application/json", "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([this.stopController.signal, AbortSignal.timeout(deadline), ...(signal ? [signal] : [])]),
      });
      this.origin = origin;
      this.options.onAddress?.(origin);
      if (response.status === 204) {
        const digest = response.headers.get("X-Daymark-Digest");
        if (digest) this.verify(digest);
        return null;
      }
      if (response.status === 404) this.options.onUnpaired?.();
      if (!response.ok) throw Object.assign(new Error(`Sync request failed (${response.status}).`), { status: response.status });
      const envelope = (await response.json()) as Envelope;
      if (!Number.isInteger(envelope?.revision) || !envelope.state || typeof envelope.state !== "object") {
        throw new Error("Sync returned a malformed response.");
      }
      return envelope;
    }
    throw failure;
  }

  private async reachable(origin: string): Promise<boolean> {
    if (origin === this.origin && this.failures === 0) return true;
    try {
      const response = await this.request(`${origin}/api/health`, {
        signal: AbortSignal.any([this.stopController.signal, AbortSignal.timeout(PROBE_DEADLINE)]),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private fail(): void {
    this.failures += 1;
    this.setStatus("offline");
  }

  private retryDelay(): number {
    const base = Math.min(MAX_RETRY, 500 * 2 ** Math.min(this.failures - 1, 6));
    return Math.round(base * (0.8 + Math.random() * 0.4));
  }

  /** Sleep until the delay passes, or resume()/stop() wakes it. Null waits for the wake-up only. */
  private sleep(delay: number | null): Promise<void> {
    return new Promise((resolve) => {
      const finish = () => {
        if (timer !== undefined) clearTimeout(timer);
        this.wake = null;
        resolve();
      };
      const timer = delay === null ? undefined : setTimeout(finish, delay);
      this.wake = finish;
    });
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === "AbortError";
}
