# For AI agents: how to use and how to change Daymark

Everything needed is here. Do not search for keys, tokens or passwords: no step below needs you to have one.
Never print, copy or commit a key, a password or the user's tasks. This repository is public.

## Change the user's tasks, notes, Order or diary
On the user's PC, use one of these. Both get access from the running server by themselves.

- **MCP:** start `daymark mcp` (stdio). Example: `claude mcp add --scope user daymark -- cmd /c daymark mcp`
- **Terminal:** `daymark help`, for example `daymark today` or `daymark call add_task title="Buy milk" due_date=tomorrow`

An agent that wants an address and a login uses `http://127.0.0.1:18780/mcp` and the connection password, which the user knows
(details: `docs/CONNECT-AGENTS.md`).

**An agent in the cloud** uses the address that `daymark public status` prints on the PC, ending in `/daymark/mcp`, with the same password.
Without MCP, every tool is `POST <address>/api/agent/v1/tools/<name>`. An agent that has no password asks for a link the user opens
(`POST <address>/oauth/device`); the address itself explains the steps at `/api/agent/v1` and `/llms.txt`.
Never send one to an old address on `chatgpt.site` or behind Cloudflare ("error 1010", "bot"): nothing there is kept up to date, its bot
filter blocks agents, and no setting there has to be changed.

## Change the app
```powershell
git clone https://github.com/Michaelunkai/daymark-desktop.git   # skip if the folder exists
npm ci
# edit, then:
npm run ship -- "What changed, in one sentence"
```
`npm run ship` does all of it: raises the version, runs every test, builds the phone app with the right key, builds the Windows
package, refuses to publish private keys, pushes to `main`, publishes the release, removes older releases, updates this PC with
`gmark` and installs the app on the phone if it is connected. `npm run ship -- --check` only tests and builds.

`node scripts/local-paths.mjs` shows what it found (Daymark folder, signing key, JDK, Android SDK, Gradle, adb). If one is missing, put its
path in `daymark.local.json`; that file is never committed.

While working: `npm test` runs all tests, `npm run dev` shows the screens in a browser.

## Where things are
| Folder | What |
|---|---|
| `src` | The screens (React) for PC and phone. `src/core` holds the data, merge and sync rules, shared with the server |
| `server` | Sync server, MCP and API. `core.mjs` is generated from `src/core` |
| `desktop` | The Windows window and, in `tools`, setup scripts and the `daymark` command |
| `android` | The Android app. It carries the built screens |
| `gmark.ps1`, `gmark.cmd` | Installs, updates or repairs Daymark on any Windows PC |
| `scripts` | Version, builds, release |

On the user's PC the app runs from the folder that `node scripts/local-paths.mjs` prints as "installed". Its `data` folder holds the
tasks, `signing` the phone app's key. Never edit files there by hand and never delete those two folders.

## Rules
- The phone app must always be signed with the same key (`android/signer.sha256`). The build stops if it is not.
- Merges must give the same result on every device. After changing `src/core`, `npm run test:core` must pass; it includes random tests.
- Colors, sizes and touch targets: `DESIGN.md`. The last word in styles is `src/styles/refine.css`.
- Daymark works without any account or cloud service. Keep it that way.
- A tunnel reaches the server from this computer. Decide who is asking only with `callerAddress` and `isRelayed` (`server/auth.mjs`), and add a
  route to `isAgentRoute` only if a stranger with the password may use it.
- Stop programs by process id, never by name.
