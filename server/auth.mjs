// Who may talk to the Daymark server.
//  - The sync key (22 characters) pairs the user's own devices: full access.
//  - The connection password lets AI agents and scripts use the API and MCP.
//    Only a salted scrypt hash of it is stored, in data/auth.json.
//  - Issued agent keys ("dmk_...") keep working.
import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FAILURES_ALLOWED = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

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
  // scrypt is slow on purpose; remember the digest of a password that already passed.
  let passed = null;
  const digest = (text) => createHash("sha256").update(text).digest("hex");

  const setPassword = (password) => {
    if (typeof password !== "string" || password.length < 8) throw new Error("The password needs at least 8 characters.");
    const salt = randomBytes(16);
    record = { salt: salt.toString("base64"), hash: scryptSync(password, salt, 32).toString("base64"), changedAt: new Date().toISOString() };
    passed = null;
    writeFileSync(file, JSON.stringify(record, null, 2));
  };

  const blocked = (address) => {
    const entry = failures.get(address);
    if (!entry) return false;
    if (Date.now() - entry.since > FAILURE_WINDOW_MS) { failures.delete(address); return false; }
    return entry.count >= FAILURES_ALLOWED;
  };

  const check = async (password, address) => {
    if (!record || typeof password !== "string" || !password || password.length > 200) return false;
    const seen = digest(password);
    if (passed === seen) return true;
    if (blocked(address)) return false;
    const actual = await new Promise((resolve, reject) =>
      scrypt(password, Buffer.from(record.salt, "base64"), 32, (error, key) => (error ? reject(error) : resolve(key))));
    if (timingSafeEqual(actual, Buffer.from(record.hash, "base64"))) { passed = seen; failures.delete(address); return true; }
    const entry = failures.get(address) ?? { count: 0, since: Date.now() };
    entry.count += 1;
    failures.set(address, entry);
    if (failures.size > 1000) failures.delete(failures.keys().next().value);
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
