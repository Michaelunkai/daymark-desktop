// Who may talk to the Daymark server.
//  - The sync key (22 characters) pairs the user's own devices: full access.
//  - The connection password lets AI agents and scripts use the API and MCP.
//    Only a salted scrypt hash of it is stored, in data/auth.json.
//  - Issued agent keys ("dmk_...") keep working.
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FAILURES_ALLOWED = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;
// All strangers on the internet together, so guessing from many addresses is as slow as from one.
const PUBLIC_FAILURES_ALLOWED = 60;
const PUBLIC_WINDOW_MS = 60 * 60_000;

/** Headers a proxy or tunnel adds. Such a request arrives from this computer but was sent by someone else. */
const RELAY_HEADERS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "forwarded", "x-real-ip", "cf-connecting-ip", "tailscale-funnel-request", "via"];
export function isRelayed(req) {
  return RELAY_HEADERS.some((name) => req?.headers?.[name] !== undefined);
}

/** Who is asking. Relayed requests never count as this computer or the Tailscale network. */
export function callerAddress(req) {
  const direct = String(req?.socket?.remoteAddress ?? "");
  if (!isRelayed(req)) return direct;
  // The nearest relay writes the last entry; the ones before it can be made up by the sender.
  const ip = String(req.headers["x-forwarded-for"] ?? direct).split(",").pop().trim().replace(/^::ffff:/, "").slice(0, 45);
  if (!ip.includes(":")) return `public:${ip}`;
  // One IPv6 customer owns a whole /64 network.
  const [head, tail] = ip.split("::");
  const groups = head.split(":").filter(Boolean);
  if (tail !== undefined) while (groups.length < 4) groups.push("0");
  return `public:${groups.slice(0, 4).join(":")}`;
}

/** Loopback or the user's own Tailscale network (100.64.0.0/10, fd7a:115c:a1e0::/48). */
export function isTrustedAddress(address) {
  const ip = String(address ?? "").replace(/^::ffff:/, "");
  if (ip === "::1" || ip.startsWith("127.")) return true;
  if (ip.toLowerCase().startsWith("fd7a:115c:a1e0:")) return true;
  const [a, b] = ip.split(".").map(Number);
  return a === 100 && b >= 64 && b <= 127;
}

/** Refuse DNS-rebinding: a web page may only reach this server through a name that is really ours. */
export function isOwnHost(host) {
  const name = String(host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return name === "localhost" || name.endsWith(".localhost") || name.endsWith(".ts.net") || name.endsWith(".local")
    || /^[\d.]+$/.test(name) || name.includes(":") || (name !== "" && !name.includes("."));
}

export function createAuth(file) {
  let record = null;
  try { if (existsSync(file)) record = JSON.parse(readFileSync(file, "utf8")); } catch {}
  const failures = new Map();
  let strangers = { count: 0, since: 0 };
  const proven = new Set();
  // scrypt is slow on purpose; remember the digest of a password that already passed.
  let passed = null;
  const digest = (text) => createHash("sha256").update(text).digest("hex");

  const setPassword = (password) => {
    if (typeof password !== "string" || password.length < 8) throw new Error("The password needs at least 8 characters.");
    const salt = randomBytes(16);
    record = { salt: salt.toString("base64"), hash: scryptSync(password, salt, 32).toString("base64"), changedAt: new Date().toISOString() };
    passed = null;
    proven.clear();
    writeFileSync(file, JSON.stringify(record, null, 2));
  };

  const isPublic = (address) => String(address).startsWith("public:");
  const blocked = (address) => {
    if (isPublic(address) && !proven.has(address) && strangers.count >= PUBLIC_FAILURES_ALLOWED && Date.now() - strangers.since < PUBLIC_WINDOW_MS) return true;
    const entry = failures.get(address);
    if (!entry) return false;
    if (Date.now() - entry.since > FAILURE_WINDOW_MS) { failures.delete(address); return false; }
    return entry.count >= FAILURES_ALLOWED;
  };

  const check = async (password, address) => {
    if (!record || typeof password !== "string" || !password || password.length > 200) return false;
    // A blocked stranger gets no answer at all, not even to the right password; otherwise it could go on guessing.
    if (!isTrustedAddress(address) && blocked(address)) return false;
    const accept = () => {
      if (isPublic(address)) { proven.add(address); if (proven.size > 500) proven.delete(proven.values().next().value); }
      return true;
    };
    const seen = digest(password);
    if (passed === seen) return accept();
    if (blocked(address)) return false;
    const actual = await new Promise((resolve, reject) =>
      scrypt(password, Buffer.from(record.salt, "base64"), 32, (error, key) => (error ? reject(error) : resolve(key))));
    if (timingSafeEqual(actual, Buffer.from(record.hash, "base64"))) { passed = seen; failures.delete(address); return accept(); }
    const entry = failures.get(address) ?? { count: 0, since: Date.now() };
    entry.count += 1;
    failures.set(address, entry);
    if (failures.size > 1000) failures.delete(failures.keys().next().value);
    if (isPublic(address)) {
      if (Date.now() - strangers.since >= PUBLIC_WINDOW_MS) strangers = { count: 0, since: Date.now() };
      strangers.count += 1;
    }
    return false;
  };

  return { check, blocked, setPassword, hasPassword: () => Boolean(record) };
}

/** The secret a request carries: Bearer, Basic (any user name), X-Daymark-Password or X-API-Key. */
export function credentialOf(req) {
  const header = String(req.headers.authorization ?? "");
  if (/^Bearer /i.test(header)) return header.slice(7).trim();
  if (/^Basic /i.test(header)) {
    const text = Buffer.from(header.slice(6), "base64").toString("utf8");
    return text.slice(text.indexOf(":") + 1);
  }
  return String(req.headers["x-daymark-password"] ?? req.headers["x-api-key"] ?? "").trim();
}
