# FlatCode

A Windows desktop coding agent that runs on [Groq](https://groq.com). Open a folder, describe a task,
and watch it read the code, edit files, run commands and fix its own errors. You see every diff and
command, and by default nothing changes until you approve it.

![FlatCode after finishing a task, with the changes open for review](docs/changes.png)

*The screenshots come from the automated tests, where a script stands in for the model.*

## Set up

1. Get FlatCode from the repository's **Releases** page, or from the latest **Build** run under **Actions**:
   - `FlatCode-Setup-<version>.exe` installs it.
   - `FlatCode-Portable-<version>.exe` runs without installing.
2. The files are not code-signed, so Windows SmartScreen may warn you. Choose **More info**, then **Run anyway**.
3. If FlatCode asks for a key, create one at [console.groq.com/keys](https://console.groq.com/keys) and paste it in.
   Builds that come with a key skip this. Everyone using such a build shares that key's limits, and you can add your
   own in Settings.
4. Open a project folder.

If [Git for Windows](https://git-scm.com/download/win) is installed, the agent uses its Bash. Otherwise it uses
PowerShell. You can choose the shell in Settings.

## Use

Type a task and press Enter. While the agent works you can send more messages, which it reads before its
next step, or press **Stop**. It pauses after 50 steps (you can change this) and lets you continue.

**Models.** The list comes from your Groq account. FlatCode starts with the strongest one for coding and
tools. You can switch at any point in a chat.

**Permissions.** Change them next to the message box or with Shift+Tab.

| Mode | File edits | Commands, web, connectors | Outside the project folder |
| --- | --- | --- | --- |
| Ask every time (default) | Ask | Ask | Ask |
| Auto-accept edits | Run | Ask | Ask |
| Full auto | Run | Run | Ask |

Reading files inside the project never asks. Editing anything in `.git` always does.

![The agent asking before it runs a command](docs/approval.png)

**Reviewing changes.** The Changes tab shows everything the agent edited in this chat. Accept keeps a file as it
is. Reject puts back what was there before the agent first touched it. Files changed by commands, rather than by
the agent's edit tools, are not tracked there, so use Git as well.

**Project instructions.** Put a `FLATCODE.md` in the project folder to tell the agent about your conventions,
how to run the tests, and what to leave alone.

**Terminal.** The Terminal tab has your own shells, plus the output of servers the agent started in the
background, which you can stop there.

**Web.** Search uses DuckDuckGo and falls back to Groq's own browser search, which uses tokens from your account.
You can pick one in Settings. Results always show their links.

**GitHub.** Click **Connect GitHub** on the start screen or in Settings → Connectors. It opens GitHub's token page
with the permissions filled in; choose which repositories to allow and paste the token back. The agent can then work
with issues, pull requests, files and Actions there.

**Roblox Studio.** In Studio, open Assistant, then its ... menu and **Manage MCP Servers**, and turn on **Enable
Studio as MCP server**. Then click **Connect Roblox Studio**. The agent can read and edit scripts and objects, run
Luau and playtest in the places you open. This uses the server that comes with Studio, so keep Studio up to date.
Pictures and videos that Studio returns are not shown to the model.

**Other connectors.** Settings → Connectors adds [MCP](https://modelcontextprotocol.io) servers, either local commands
(stdio) or Streamable HTTP addresses. Up to 10 can be on at once. Test a connection before saving it, and see each
server's status, errors and tools in the list. When connectors offer more tools than fit your Groq plan, the agent
sees their names and loads the ones it needs. HTTP servers can use fixed headers such as an API token. Signing in
through a browser (OAuth) is not supported.

![The connectors list, with one connected server and several that cannot be reached](docs/connectors.png)

**Shortcuts.** Ctrl+K opens the command palette. Settings → Shortcuts lists the rest.

## Safety

- A Groq key you add, and connector secrets, are encrypted for your Windows account through Electron's `safeStorage`.
  The Groq key goes only to `api.groq.com` and is removed from logs.
- A key that comes built into the app is **not** protected: anyone who has the `.exe` can extract it.
- Your messages, and the files and output the agent reads, are sent to Groq. That is how it works, so do not
  open folders you may not share with Groq.
- File tools stay inside the project folder, and links that lead out of it count as outside. **Commands are
  different:** once you allow one, it can do whatever your Windows account can. Use Full auto only on work you can
  restore.
- Web pages and connector output are marked as untrusted for the model. This lowers the risk that a page steers the
  agent, but does not remove it. Approvals are the real protection.
- Chats and settings are plain files in `%APPDATA%\FlatCode`.

## Limits worth knowing

- Groq's free plan allows few tokens per minute. FlatCode learns your limit, sends less at a time, and waits when
  it has to, but larger tasks will be slow. A paid plan helps a lot.
- When a chat outgrows the model's context, older messages are summarized for the model. You can still read them all.
- DuckDuckGo sometimes blocks automated searches. FlatCode then uses Groq's search or shows the error.
- The agent reads text files that are UTF-8 and up to 10 MB.

## Build

You need Node.js 22.12 or newer.

```sh
npm ci
npm run dev        # run with live reload
npm run lint
npm run typecheck
npm test           # agent loop, tools, permissions, web, MCP
npm run build
npm run test:e2e   # drives the built app
npm run dist       # on Windows: both .exe files, in dist/
```

The tests use a local stand-in for Groq and need no key.

`.github/workflows/build.yml` runs on pushes to `main`, on version tags and by hand. On Windows it lints,
typechecks, tests and builds, then runs the end-to-end tests on the packaged app and starts both `.exe` files.

To ship builds with a Groq key inside, add it as a repository secret named `GROQ_API_KEY`. Everyone who can download
the app can extract that key, so use one made only for this, on an account with a spending limit. Without the secret,
FlatCode asks each person for their own key.

To publish a release with both `.exe` files attached:

```sh
git tag v0.1.0
git push origin v0.1.0
```

## Code layout

```
src/shared/      Types and the validated IPC contract
src/main/        Electron main process
  agent/         The loop, context, permissions, prompt
  groq/          API client, models, retries
  tools/         Built-in tools
  terminal/      Commands, background processes, your terminals
  web/           Search and fetch
  mcp/           Connectors
src/preload/     The bridge to the interface
src/renderer/    React interface
tests/           Unit and end-to-end tests
```

## License

[MIT](LICENSE)
