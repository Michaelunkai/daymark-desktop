# Connect an AI agent to Daymark

| | |
|---|---|
| MCP address from anywhere, also for agents in the cloud | `https://<PC name>.<tailnet>.ts.net/daymark/mcp`, after `daymark public on` |
| MCP address on this PC | `http://127.0.0.1:18780/mcp` |
| MCP address on your other Tailscale devices | `http://<Tailscale address of the PC>:18780/mcp`, shown under Settings → Connect AI agents |
| Transport | Streamable HTTP. Protocol versions 2026-07-28, 2025-11-25, 2025-06-18, 2025-03-26 and 2024-11-05 |
| Login | The connection password, set under Settings → Connect AI agents |

**On the PC itself, without any password:** let the agent start the program `daymark mcp` (stdio). For Claude Code:

```powershell
claude mcp add --scope user daymark -- cmd /c daymark mcp
```

With the address there are two ways to log in. Both use the same password.

1. **In the browser.** Give the agent only the address. It opens a Daymark page, you type the password once, and the agent gets its own
   access, which you can end under Settings → Connect AI agents.
2. **As a header.** `Authorization: Bearer <password>`. For agents without a browser login.

## Commands

**Claude Code**, browser login (then run `/mcp` and choose Daymark):

```powershell
claude mcp add --scope user --transport http daymark http://127.0.0.1:18780/mcp
```

**Claude Code**, with the password:

```powershell
claude mcp add --scope user --transport http daymark http://127.0.0.1:18780/mcp --header "Authorization: Bearer <password>"
```

**Any client with a JSON file** (Cursor, Windsurf, VS Code and others; the outer name can be `mcpServers` or `servers`):

```json
{
  "mcpServers": {
    "daymark": {
      "type": "http",
      "url": "http://127.0.0.1:18780/mcp",
      "headers": { "Authorization": "Bearer <password>" }
    }
  }
}
```

**A client that can only start programs** (stdio):

```json
{
  "mcpServers": {
    "daymark": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:18780/mcp", "--header", "Authorization:${DAYMARK}"],
      "env": { "DAYMARK": "Bearer <password>" }
    }
  }
}
```

## Agents that run in the cloud

An agent in the cloud (ChatGPT, Claude on the web, a WhatsApp or Slack agent) is not on your PC, so `127.0.0.1` and Tailscale
addresses mean nothing to it. It needs the address "from anywhere":

```powershell
daymark public on
```

This uses Tailscale Funnel, which has to be installed and signed in on the PC. No Cloudflare and no other bot filter sits in between.
The command asks the new address for things a stranger must not get, and closes it again if one is given.
`daymark public status` shows the address and checks it, `daymark public off` closes it. Settings → Connect AI agents shows it too.
It stays on after a restart, and `gmark` opens it again on a PC that receives the `data` folder.

- Only MCP, its login and the agent API answer there, always behind the password. Pairing, sync, the screens and key management do not.
- Everyone on the internet can try to guess the password, so use a long one. After 10 wrong attempts an address has to wait 15 minutes, and
  after 60 wrong attempts from all addresses together no new address gets in for the rest of that hour.
- The PC has to be on. The first login can also happen in the browser, after which the agent holds its own access and no password.

**When an agent says it is blocked:**

| It says | Reason |
|---|---|
| Cloudflare, "bot", "challenge" | It uses an old address. Daymark is not behind Cloudflare. Give it the address from `daymark public status` |
| Connection refused, timeout | It uses `127.0.0.1` or a `100.` address from the cloud, or the PC is off |
| 401 | The password is missing or wrong. The header is `Authorization: Bearer <password>` |
| 429 | Too many wrong passwords. Wait, or log in through the browser page later |
| 404 | The address is incomplete. It ends in `/daymark/mcp` |

Every request from outside is one line in `data/requests.log`, with the answer it got.

## Tools

| Tool | Does |
|---|---|
| `get_overview` | Today's work, all projects and sections, the Order lanes. A good first call |
| `list_tasks`, `search`, `get_item` | Find and read |
| `add_task`, `update_task`, `set_completed` | Create, change, move, schedule, complete, reopen |
| `save_project`, `save_section` | Create or change projects and sections |
| `list_notes`, `save_note` | Notes |
| `save_order_item` | The Order lanes: Do now, Later, After |
| `read_diary`, `write_diary` | Diary |
| `list_reminders`, `add_reminder` | Reminders on the phone and PC |
| `delete_item`, `undo` | Delete, and take back any change with its `undo_id` |

Projects and sections can be given by name. Dates can be `2027-01-31`, `today`, `tomorrow` or a weekday.

## Without MCP: plain HTTP

Every tool is also `POST /api/agent/v1/tools/<name>` with a JSON body:

```powershell
$h = @{ Authorization = 'Bearer <password>' }
Invoke-RestMethod http://127.0.0.1:18780/api/agent/v1/tools/add_task -Method Post -Headers $h -ContentType application/json -Body '{"title":"Buy milk","due_date":"tomorrow"}'
```

The OpenAPI description for agents that import one is at `http://127.0.0.1:18780/api/openapi.json`.

## Password

- It is stored only as a salted fingerprint in the Daymark folder, `data/auth.json`.
- After 10 wrong attempts from one address the server refuses that address for 15 minutes.
- Changing it logs every agent out. Without the app: `tools\set-password.ps1`.
