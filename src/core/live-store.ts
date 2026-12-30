import { createMemoryRecordStore } from "./record-store";
import { openWorkspaceStore } from "./workspace-store";

const OPEN_DEADLINE = 4_000;

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

// Loading is awaited before the first render, so the app never flashes empty. If the
// browser database does not answer, the app still opens and fills from the server.
export const appStore = await Promise.race([
  openWorkspaceStore(browserStorage()),
  new Promise<null>((resolve) => setTimeout(resolve, OPEN_DEADLINE, null)),
]).then((store) => store ?? openWorkspaceStore(null, async () => createMemoryRecordStore()));

if (typeof window !== "undefined") {
  // Read-only access for diagnostics and the automated checks.
  Object.defineProperty(window, "__daymark", { value: { getState: () => appStore.getState(), pending: () => appStore.pending()?.keys ?? [] } });
}
