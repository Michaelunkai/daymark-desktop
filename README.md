# Daymark

Tasks, projects, notes, a short "Order" of next actions, a diary and reminders. For Windows and Android.
Your data stays on your own devices: the PC keeps the workspace, the phone syncs with it directly, and both keep working
without a connection. There is no account and no cloud service.

## Install on Windows 10 or 11

Open PowerShell and run:

```powershell
irm https://raw.githubusercontent.com/Michaelunkai/daymark-desktop/main/gmark.ps1 | iex
```

Or download [`gmark.cmd`](https://raw.githubusercontent.com/Michaelunkai/daymark-desktop/main/gmark.cmd) and double-click it.

Nothing has to be installed first. `gmark` downloads the latest release, checks it, sets up the app, the sync server and
their automatic start, and opens Daymark. Windows asks once for permission, so that the phone can reach the PC.

- If a drive in the PC already holds a Daymark folder, for example after Windows was reinstalled, that folder is used with all
  its tasks and pairings.
- Afterwards `gmark` works in every terminal. Run it again to update or repair. Tasks and settings are never touched, and a copy of
  the tasks is made before each update.
- `gmark -Folder D:\Daymark` chooses the folder.

## Install on Android

1. Install [`Daymark-Android.apk`](https://github.com/Michaelunkai/daymark-desktop/releases/latest/download/Daymark-Android.apk).
2. On the PC open **Settings → Connect a phone** and scan the code with the phone camera.

At home the phone uses the home network. To sync from anywhere, use [Tailscale](https://tailscale.com) on both devices with the same
account; `gmark` installs it on the PC.

Moving to a new PC works the same way: scan the new PC's code, and the phone sends it the whole workspace.

## Connect an AI agent

Daymark is an MCP server. Give the agent this address and log in with the connection password, which you set under
**Settings → Connect AI agents**:

```
http://127.0.0.1:18780/mcp
```

Agents that run on the same PC can also start `daymark mcp`, which needs no password. For agents in the cloud, `daymark public on` gives
Daymark an address on the internet through Tailscale; only the agent part answers there, behind the password.

See [docs/CONNECT-AGENTS.md](docs/CONNECT-AGENTS.md) for ready-made commands, the plain HTTP API and OpenAPI.

## How sync works

- Every record (a task, a note, a diary day) is stored and sent on its own. A change travels in a few kilobytes and reaches the other
  device in well under a second.
- A change is saved on the device first, together with a mark that it still has to be sent. It is never lost by closing the app or
  losing the connection.
- If two devices change the same record, the later change wins. Completions and deletions are never undone by an older copy.
- Both sides compare a fingerprint of the workspace. If they ever differ, they reconcile by themselves.

The PC part is `tools/daymark-local-server.mjs` on port 18780. It answers this PC and your Tailscale devices; the home network needs
the pairing code or the password. Windows Firewall lets nothing else in.

## Development

```powershell
npm ci
npm run ship -- "What changed"    # tests, builds, publishes, and updates this PC and the phone
npm run ship -- --check           # tests and builds only
```

[AGENTS.md](AGENTS.md) explains the folders, the rules and how AI agents use and change Daymark.
