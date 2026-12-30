// The login an AI agent goes through when it is given only the MCP address: it
// registers itself, the user's browser opens the page below, the user types the
// connection password once, and the agent receives its own revocable token.
// OAuth 2.1 with PKCE, limited to what MCP clients need.
import { createHash, randomBytes } from "node:crypto";

const CODE_TTL = 5 * 60_000;
const ACCESS_TTL = 30 * 24 * 60 * 60_000;
const random = (prefix) => prefix + randomBytes(24).toString("base64url");
const sha = (text) => createHash("sha256").update(text).digest("base64url");
const escape = (text) => String(text).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** `store` keeps { clients, tokens } durable; tokens are stored only as hashes. */
export function createOAuth({ auth, store }) {
  const codes = new Map();
  const isLoopbackUri = (uri) => ["127.0.0.1", "localhost", "[::1]"].includes(uri.hostname);
  const parseUri = (value) => { try { return new URL(value); } catch { return null; } };
  // A redirect may go to https, to this computer, or to an app's own scheme; never to plain http elsewhere.
  const allowedUri = (value) => {
    const uri = parseUri(value);
    if (!uri || uri.hash || ["javascript:", "data:", "file:", "blob:", "vbscript:"].includes(uri.protocol)) return false;
    return uri.protocol !== "http:" || isLoopbackUri(uri);
  };
  const matches = (registered, given) => {
    if (registered === given) return true;
    const a = parseUri(registered);
    const b = parseUri(given);
    // Native apps listen on a random local port (RFC 8252).
    return Boolean(a && b && a.protocol === "http:" && b.protocol === "http:" && isLoopbackUri(a) && isLoopbackUri(b) && a.pathname === b.pathname && a.search === b.search);
  };

  const metadata = (origin) => ({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["daymark"],
    authorization_response_iss_parameter_supported: true,
  });
  const resource = (origin) => ({ resource: `${origin}/mcp`, resource_name: "Daymark", authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["daymark"] });

  // Anyone may register, so strangers get a limited number and never push out an agent that is logged in.
  const recent = new Map();
  const tooMany = (address) => {
    const hour = Math.floor(Date.now() / 3_600_000);
    if (recent.get("hour") !== hour) { recent.clear(); recent.set("hour", hour); }
    recent.set(address, (recent.get(address) ?? 0) + 1);
    return recent.get(address) > 30 || recent.size > 200;
  };

  const register = (body, stranger = null) => {
    if (stranger && tooMany(stranger)) return { status: 429, body: { error: "too_many_registrations" } };
    const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
    if (!uris.length || uris.length > 10 || !uris.every((uri) => uri.length <= 2000 && allowedUri(uri))) return { status: 400, body: { error: "invalid_redirect_uri" } };
    const client = { id: random("dmc_"), name: String(body.client_name ?? "AI agent").slice(0, 80), uris, createdAt: new Date().toISOString() };
    store.update((data) => { 
      const used = new Set((data.tokens ?? []).map((entry) => entry.clientId));
      const all = [...(data.clients ?? []), client];
      const idle = all.filter((entry) => !used.has(entry.id)).slice(-100);
      data.clients = all.filter((entry) => used.has(entry.id) || idle.includes(entry));
    });
    return { status: 201, body: { client_id: client.id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: client.name, redirect_uris: uris, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "daymark" } };
  };

  const readRequest = (params) => {
    const client = (store.read().clients ?? []).find((entry) => entry.id === params.get("client_id"));
    const redirect = params.get("redirect_uri") ?? "";
    if (!client) return { problem: "This agent is not registered here. Remove it and connect it again." };
    if (!client.uris.some((uri) => matches(uri, redirect))) return { problem: "The agent asked to return to an address it did not register." };
    if (params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(params.get("code_challenge") ?? "")) return { problem: "The agent's login request is incomplete." };
    return { client, redirect };
  };

  async function authorize(params, password, origin, address) {
    const { client, redirect, problem } = readRequest(params);
    if (problem) return { status: 400, html: page({ problem }) };
    if (password === null) return { status: 200, html: page({ client, params, redirect, origin }) };
    if (!(await auth.check(password, address))) {
      const message = auth.blocked(address) ? "Too many wrong attempts. Wait 15 minutes, then try again." : "That password is not right. Try again.";
      return { status: auth.blocked(address) ? 429 : 401, html: page({ client, params, redirect, origin, message }) };
    }
    const code = random("dmo_");
    for (const [key, entry] of codes) if (entry.expires < Date.now()) codes.delete(key);
    codes.set(code, { clientId: client.id, name: client.name, redirect, challenge: params.get("code_challenge"), expires: Date.now() + CODE_TTL });
    const target = new URL(redirect);
    target.searchParams.set("code", code);
    if (params.get("state")) target.searchParams.set("state", params.get("state"));
    target.searchParams.set("iss", origin);
    return { status: 302, location: target.toString() };
  }

  const issue = (clientId, name) => {
    const access = random("dma_");
    const refresh = random("dmr_");
    store.update((data) => {
      data.tokens = (data.tokens ?? []).filter((entry) => entry.expires > Date.now() || entry.refreshHash);
      data.tokens.push({ clientId, name, hash: sha(access), refreshHash: sha(refresh), expires: Date.now() + ACCESS_TTL, createdAt: new Date().toISOString() });
      data.tokens = data.tokens.slice(-200);
    });
    return { status: 200, body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: "daymark" } };
  };

  const token = (params) => {
    const grant = params.get("grant_type");
    if (grant === "authorization_code") {
      const code = params.get("code") ?? "";
      const entry = codes.get(code);
      codes.delete(code);
      const good = entry && entry.expires > Date.now() && entry.clientId === params.get("client_id") && entry.redirect === params.get("redirect_uri") && sha(params.get("code_verifier") ?? "") === entry.challenge;
      return good ? issue(entry.clientId, entry.name) : { status: 400, body: { error: "invalid_grant" } };
    }
    if (grant === "refresh_token") {
      const hash = sha(params.get("refresh_token") ?? "");
      const entry = (store.read().tokens ?? []).find((item) => item.refreshHash === hash && item.clientId === params.get("client_id"));
      if (!entry) return { status: 400, body: { error: "invalid_grant" } };
      store.update((data) => { data.tokens = data.tokens.filter((item) => item !== entry && item.refreshHash !== hash); });
      return issue(entry.clientId, entry.name);
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  };

  const identify = (secret) => {
    if (!secret.startsWith("dma_")) return null;
    const hash = sha(secret);
    const entry = (store.read().tokens ?? []).find((item) => item.hash === hash && item.expires > Date.now());
    return entry ? { id: `oauth:${entry.clientId}`, name: entry.name, scopes: ["*"] } : null;
  };

  const agents = () => {
    const seen = new Map();
    for (const entry of store.read().tokens ?? []) if (!seen.has(entry.clientId)) seen.set(entry.clientId, { id: entry.clientId, name: entry.name, connectedAt: entry.createdAt });
    return [...seen.values()];
  };
  const revoke = (clientId) => store.update((data) => { data.tokens = (data.tokens ?? []).filter((entry) => entry.clientId !== clientId); });

  /** Changing the password signs every agent out. */
  const revokeAll = () => { codes.clear(); store.update((data) => { data.tokens = []; }); };

  return { metadata, resource, register, authorize, token, identify, agents, revoke, revokeAll };
}

function page({ client, params, redirect, origin, message, problem }) {
  const fields = params ? [...params].filter(([name]) => name !== "password").map(([name, value]) => `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`).join("") : "";
  const target = redirect ? new URL(redirect) : null;
  const body = problem
    ? `<h1>Cannot connect</h1><p>${escape(problem)}</p>`
    : `<h1>Connect to Daymark</h1><p><strong>${escape(client.name)}</strong> wants to read and change your tasks, notes, diary and reminders.</p>
<form method="post" action="${escape(origin)}/oauth/authorize">${fields}<label for="password">Connection password</label>
<input id="password" name="password" type="password" autocomplete="current-password" autofocus required>
${message ? `<p class="error" role="alert">${escape(message)}</p>` : ""}<button type="submit">Connect</button></form>
<p class="small">After this you return to ${escape(target.protocol.startsWith("http") ? target.host : target.protocol.replace(":", ""))}.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Daymark</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#f2f5f8;font:16px/1.5 "Segoe UI",system-ui,sans-serif;padding:20px}
main{width:100%;max-width:400px;background:#12161d;border:1px solid #2a3038;border-radius:18px;padding:28px}h1{margin:0 0 8px;font-size:24px}p{margin:0 0 18px;color:#b8c2cd}strong{color:#f2f5f8}
label{display:block;margin-bottom:6px;font-weight:600}input{width:100%;height:48px;padding:0 14px;border-radius:10px;border:1px solid #343d49;background:#0a0d12;color:inherit;font:inherit}
input:focus-visible,button:focus-visible{outline:2px solid #2de2c5;outline-offset:2px}button{width:100%;height:48px;margin-top:16px;border:0;border-radius:10px;background:#2de2c5;color:#04110e;font:inherit;font-weight:700;cursor:pointer}
.error{margin:10px 0 0;color:#ff9b8f}.small{margin:18px 0 0;font-size:13px}</style></head><body><main>${body}</main></body></html>`;
}
