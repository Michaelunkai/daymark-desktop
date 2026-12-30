// Where the Daymark server is. In a browser or the PC app it is the page's own
// origin. The Android app is served from its own built-in address and knows the
// server's addresses (Tailscale and home network) from pairing.
type NativeBridge = { getServerAddresses?: () => string; rememberServerAddresses?: (addresses: string) => void };

function bridge(): NativeBridge | undefined {
  return typeof window === "undefined" ? undefined : (window as unknown as { DaymarkAndroid?: NativeBridge }).DaymarkAndroid;
}

let current: string | null = null;

export function serverAddresses(): string[] {
  try {
    const list: unknown = JSON.parse(bridge()?.getServerAddresses?.() ?? "[]");
    if (Array.isArray(list) && list.length) return list.filter((entry): entry is string => typeof entry === "string");
  } catch {
    // Fall back to the page's own origin.
  }
  return [""];
}

/** The address that answered last. Used for the few requests outside the sync engine. */
export function serverAddress(): string {
  const all = serverAddresses();
  return current !== null && all.includes(current) ? current : all[0];
}

export function setWorkingAddress(address: string): void {
  current = address;
}
