# raiden

A personal coding agent that runs locally or on your own Cloudflare account. Each chat is a Durable Object
that holds the agent and its files. Choose a GitHub repository when you need a checkout.
On Cloudflare, Access restricts browser access to your email.

## Try the Rune desktop prototype on macOS

Web and desktop share the sessions on each Raiden server. Desktop runs from this checkout with
Node 24, pnpm, Xcode command line tools, Rust 1.99.1 via rustup and cloudflared.

```sh
pnpm install --frozen-lockfile
rustup toolchain install 1.99.1
pnpm desktop
```

Choose a saved server or enter its HTTPS address and click **Sign in with Cloudflare**.
Finish in your browser. The CLI configuration or `RAIDEN_URL` supplies a suggested address.
Rune waits for your selection each time it opens. Each server uses its own Cloudflare Access
session through cloudflared. Use **… → Sign in to Cloudflare** to sign in again.

Click the server name under **New session** to switch, add another server or disconnect.
Unsent drafts and attachments stay with their server until you quit. Rune saves only addresses
in `~/.config/raiden/servers.json` (under `XDG_CONFIG_HOME` when set). The × beside an inactive
server removes its shortcut. Disconnecting or forgetting a server leaves Cloudflare credentials
intact. The sliders open **Settings → Model providers** on the selected server.

Rune renders the session list, open Desk questions, recent chat, model selection and composer.
Attach an image or video with the paperclip or drag it in. You can also paste a screenshot.
The native view shows the latest 200 entries with Markdown replies, tool summaries and attachment
names. Copy a code block on its own or use the copy icon under the reply for the original Markdown.
Use **… → Open full web app** to continue the same conversation with full history, rendered
attachments, diffs, previews and PR review. Settings and New Box also open this view.
It runs Raiden’s web UI in WebKit with its own Cloudflare Access session. Sign in there if prompted.
**Back to native** closes the web view. Save any edits there before switching.
`pnpm desktop:web` opens this view after you connect.

For development only, run `pnpm local` and point the same client at the printed loopback URL,
for example `RAIDEN_URL=http://127.0.0.1:5173 pnpm desktop`. Click **Connect** for separate local data.
The desktop app starts no server. To test native interactions without credentials, run
`rustup run 1.99.1 cargo test --manifest-path desktop/Cargo.toml --locked`.
Capture a fixture with `pnpm desktop --scene image --theme dark --snap /tmp/raiden.png`.

Run `pnpm desktop:install` to build a release app in `/Applications`. It bundles Node,
cloudflared, the client and avatars so Finder can launch it without a shell. The app
is signed locally for this Mac. Quit Raiden before replacing an earlier build.

## Connect from iPhone or iPad

Open [Raiden.xcodeproj](ios/Raiden.xcodeproj) in Xcode. Select the Raiden scheme and an iPhone
or iPad running iOS or iPadOS 17 or later. Press Run. For a physical device, choose your team
under **Signing & Capabilities** and set a unique bundle identifier.

A free [Xcode Personal Team](https://developer.apple.com/help/account/basics/about-your-developer-account)
can install a development build for seven days. To install or renew from a Mac, connect and
unlock the device, trust the Mac and enable Developer Mode. Use the same device UDID, team
and bundle identifier on each run. The script asks Xcode to register that device if needed,
installs the app and prints the signing profile’s expiration.

```sh
xcrun devicectl list devices
./ios/install.sh DEVICE_UDID TEAM_ID BUNDLE_ID
```

To skip weekly signing, open your server in iPhone Safari, sign in and choose
**Share → Add to Home Screen → Open as Web App**. Repeat for each server. The native
picker manages several servers in one app. Both options use your existing Cloudflare
and model accounts. Hosting and inference charges still apply where applicable.

Enter the HTTPS address of your Raiden server, tap **Connect** and complete Cloudflare Access
in the app. Use the email code option if your identity provider blocks embedded browsers.
The SwiftUI picker saves each address with a separate WebKit profile. Chat, Desk, attachments
and Settings come from the selected server’s mobile web UI. No desktop bridge is required.

Return to **Home** and tap **Servers** to return to the picker and choose another server. Save any edits first.
Tap **…** beside a saved address and confirm **Forget** to clear its sign-in and local website
data on this device. This leaves the server and its conversations intact.

Raiden also keeps a small read-only copy of the chats and Boxes you opened, so a launch without a
network still shows what you were reading. The app stores at most 2 MiB per server in a protected
file, with the saved times, pins and reading position, and the page decides when each copy expires
(never more than 30 days). A copy appears only when the network cannot reach the server. A sign-in
prompt, a refusal or any server error still needs the live page, and reaching the server again
reloads current conversations. Nothing saved offline can be sent. **Forget** deletes the copy, as
does **… → Clear offline copy** or **… → Stop saving offline copies** in the picker; the same menu
clears the reading position with it.

Simulator debug builds also accept the loopback address printed by `pnpm local`, such as
`http://127.0.0.1:5173`. Run the Raiden scheme’s tests with **⌘U**. The optional workspace
test reads `RAIDEN_TEST_SERVER` from the test process. For command-line runs, prefix
`xcodebuild test` with `TEST_RUNNER_RAIDEN_TEST_SERVER=http://127.0.0.1:5173`.

## Connect from Android

The [Android app](android) needs Android 15 or later. Connect a device with USB debugging on
and run `./android/install.sh`. It needs the Android SDK and JDK 17, creates a signing key in
`~/.android` on first use, then builds, installs and opens the app. Enter your server's HTTPS
address and sign in with Cloudflare Access. Each server keeps a separate WebView profile, and
text or images shared from other apps open in a new Thread draft.

## Explore a seeded workspace

Run `RAIDEN_DEMO_TURNS=180 pnpm demo` and wait for **Ready**. Open
[the demo](http://127.0.0.1:5196) in a browser, the desktop server picker or a debug
simulator. The local Worker uses temporary state and synthetic model replies on
loopback. Ports 5196 and 11434 must be free. The demo defaults to 30 turns per long
chat. Press Control-C to discard the demo state.

Try **Answer** and **Later** in Desk, or switch between Alpine and Beacon.
To use the CLI against the same temporary workspace, run this in another terminal.

```sh
export RAIDEN_URL=http://127.0.0.1:5196
node cli/main.ts ls
node cli/main.ts new "Summarize this workspace" --watch
```

Only HTTP on `127.0.0.1` skips Cloudflare Access. Use HTTPS for remote servers.

- `pnpm ios:flows IPHONE_UDID IPAD_UDID` runs the app tests on one or more simulators.
  The WebKit test adds 4,020 crew rows to the list response in memory and checks
  navigation, transcripts, composer visibility and horizontal overflow across 12 switches.
- `pnpm bench:switch` measures the first two and ten repeat switches in installed Chrome,
  including time until the route animation finishes.
- `pnpm bench:crew --compare` runs independently of the demo. It checks crew lookups and
  compares building a 10,050-row list with applying those rows as individual updates.

## Schedule a task

Open **Desk → Automations → New automation**, or ask a Captain in chat. Pick the target,
schedule, time zone, model and effort. **Run a task** starts a fresh Thread with the
target’s project and runner. It can edit files, run project commands and use connected
tools. **Check activity** reads published updates and flags changes without calling tools.

Type `$automations` in chat for setup guidance, or use **Import .md** to copy instructions
into the editor. **Run when** can gate tasks on a new default-branch commit, published
activity, session errors or custom JavaScript. Quiet gates use zero model tokens.

Use **Run now** to try a task. Expand a run to see the result and usage, then open its
Thread for commands, files and diffs. Desk links back to the run. **Cancel run** requests
a stop. Completed changes and external actions can persist. Local schedules require a
running server. See [Automations](docs/automations.md) for access, limits and recovery.

## Watch a connected app

Ask your Captain or Thread to watch a connected app and prepare a draft on a schedule.
They can inspect runs and manage shared watches within their MCP permissions.
You control connections and confirm each proposed action in Desk.
Watches you create in **Desk → Feed → New watch** start private by default. A changed
response can produce a draft for review. Unchanged reads skip the model. Add an optional
action from the same server to review and apply the exact arguments in Desk. Rune shows
pending items and opens the matching web card for edits and confirmation.
See [MCP watches](docs/automations.md#mcp-watches) for setup and recovery.

## Run locally

Use Node 22.18 or newer and pnpm. From this checkout run

```sh
pnpm install --frozen-lockfile
pnpm local
```

`pnpm local` rebuilds the Worker when the source is newer than `dist` and serves the prebuilt Worker
with `workerd`, without Vite or a resident Node server. Use `pnpm local:dev` for Vite development with
hot reload. Both bind `127.0.0.1` on port 5173, accept `--port <port>`, and refuse to start if the port
is busy or another process has files open under the state directory. Page screenshots need
`pnpm local:dev`.

Open the loopback URL printed by `pnpm local` (or `pnpm local:dev`). In **Settings → Model providers**, connect a provider.
Choose a model under **Default models** or in the composer, then start a **No project** Thread
or Captain. No Cloudflare account, deployment, AWS profile or GitHub checkout is required.

- **Ollama** uses the model tag you enter on the machine running Raiden at
  `127.0.0.1:11434`. Use an installed, tool-capable text model with a 32K context.
  Save sends a short test. Use a locally hosted model to keep inference on the machine.
- **Amazon Bedrock** works locally and on Cloudflare. Enter a region and a Bedrock API key.
  Save checks `bedrock:ListFoundationModels` without sending a prompt. Use the model picker
  to switch between Claude global inference profiles and GPT-OSS models with that key.
  The picker lists supported models from the pinned Pi catalog. AWS region, model permissions
  and streaming access determine which requests succeed. Global profiles can route across regions.
- **ChatGPT, Anthropic and OpenCode Go** also send requests directly to their providers.
  Workers AI, the Claude subscription container and remote Cloudflare bindings require a deployment.

Local mode runs the same Worker, Home and Session objects, pi-durable harness, tool registry
and web UI with local Cloudflare emulation. Keep the server on loopback. It uses a local owner
without Access login and stores sessions, files and provider secrets under
`~/.local/share/raiden` in the local emulator's SQLite and file storage. Protect this directory.
Stop with Ctrl+C and rerun the same command to resume. Set `RAIDEN_LOCAL_STATE` to an absolute
directory for an isolated instance. Two local servers cannot share one state directory. Local and
deployed data are separate. GitHub, MCP servers and other network tools still contact their configured
services when used.

## Connect MCP servers

Open **Settings → Connections**, paste a URL, check the suggested name and choose **Connect**.
Raiden lists the tools before saving. For OAuth, finish sign-in in the same browser within ten
minutes. Use **Reconnect** in the server’s menu if the provider expires or revokes the grant.

| Server   | URL                                           | Sign-in                                                                                            |
| -------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Executor | `https://mcp.executor.sh/mcp?connection=<id>` | Paste the full scoped link and leave Token empty. Choose the approval mode at consent.             |
| Linear   | `https://mcp.linear.app/mcp/readonly`         | Sign in for read access. Use `https://mcp.linear.app/mcp` if you need writes.                      |
| Notion   | `https://mcp.notion.com/mcp`                  | Sign in with a workspace account.                                                                  |
| GitHub   | `https://api.githubcopilot.com/mcp/`          | Supply a personal access token under Advanced if your organization permits it.                     |
| Slack    | `https://mcp.slack.com/mcp`                   | Configure a registered Slack MCP app first. Enter its issuer, client ID and secret under Advanced. |

**Advanced** accepts a bearer token, additional HTTP headers and a legacy HTTP + SSE option.
Keep secrets out of URLs. For a registered OAuth app, use the exact callback shown in Settings,
`<raiden-origin>/oauth/mcp/callback`. For providers that require a client metadata document,
the provider must be able to GET `/oauth/mcp/client.json` anonymously over HTTPS. A deployment
behind Access may require a public exception for that exact document. Keep the callback and
all API routes protected. Providers that offer dynamic registration can use it without a public document.

New connections in Settings allow main sessions and all tools by default. Open **Access**
to restrict the list, include subagents, or share with authenticated clients of Raiden’s own MCP
server. Existing connections keep their prior access. Changes are enforced on each call. Sessions
get the current catalog on their next turn. **Refresh tools** reloads it on demand. List changes received
during a remote call also trigger a refresh. Treat tool descriptions and results as untrusted input.

Agents call `tools.mcp__<server>__<tool>` in code mode. Resource and prompt support appears as
`raiden_resources`, `raiden_templates`, `raiden_resource`, `raiden_prompts` and `raiden_prompt`
on servers that advertise those features. Remote requests for input appear in Raiden for up to
90 seconds. Check the server and tool before answering. A failed tool call can have side effects.
Check the provider before retrying. Raiden does not automatically replay a failed call.

### Run a local stdio server

Pair a runner in Settings. On that machine, put the commands you trust in a private JSON file.
Each process runs with the runner user's permissions. A server may also specify `cwd` and `env`.

```json
{
  "mcpServers": {
    "notes": { "command": "/absolute/path/to/notes-mcp", "args": ["--stdio"] }
  }
}
```

```sh
RAIDEN_RUNNER_MCP=/absolute/path/to/servers.json raiden runner start
```

With a runner named `mac`, connect `runner://mac/notes` in Settings. Raiden sends the configured
name and operation over the paired connection. The command and environment stay on the runner.
Each discovery or call starts a fresh process, so use this mode for tools that can work across
separate processes. A local Raiden instance can also reach a loopback HTTP endpoint directly.

## Set up raiden in 5 minutes

You need:

- A Cloudflare account with Workers Paid and Zero Trust on (the free Zero Trust plan is enough).
  No domain is needed: raiden runs on your `workers.dev` subdomain. A zone on the account
  (`--zone`) adds the Preview pane.
- `cloudflared` and `gh`, signed in to GitHub (`gh auth login`).
- Node 22.18 or newer and pnpm.

```sh
curl -fsSL https://raw.githubusercontent.com/Yeshwanthyk/raiden/main/install.sh | sh
# or, from a checkout: sh install.sh

raiden init --name raiden-<you> [--zone <your zone>]   # deploys; prints your address
cloudflared access login <address>         # signs this machine in through Access
raiden login github                        # your gh token, so raiden can clone and open PRs
raiden login chatgpt                       # optional: ChatGPT models with a device code
raiden doctor                              # every line should be ✓
```

Open the address, sign in and choose **Thread** or **Captain**. Choose **No project** for a
private workspace that keeps its files between turns. Each child starts with its own empty
workspace. A fork gets an independent copy of the conversation and files. Select a GitHub
repository for shell commands, previews, repository setup, diffs and pull requests.

The CLI accepts a prompt alone or a repository followed by the prompt.

```sh
raiden new "Summarize these notes"
raiden new --captain "Organize the research into three workstreams"
raiden new owner/repo "Review the last change"
```

Omit `repo` or send `null` to create a project-free chat via the API or the MCP
`create_session` tool. The session list returns `repo: null` for these chats.

`init` needs a Cloudflare API token in `CLOUDFLARE_API_TOKEN` (`wrangler login` cannot manage
Access). It needs Account Settings Read, Workers Scripts Edit, Workers R2 Storage
Edit, and Access: Apps and Policies Edit; when one is missing, `init` names it and links to a
token page with those permissions filled in. Add Containers Edit for deployment and repository checkouts. With `--zone`, add Zone Read, Workers Routes
Edit and DNS Edit: raiden then lives at `raiden-<you>.<zone>` and serves previews at
`*-raiden-<you>-preview.<zone>`; without a zone, previews are off. Your email comes from `git config user.email`, or
pass `--email`.

`raiden init --dry-run` prints what it would create. Running `init` again updates in place.
`raiden destroy --name raiden-<you>` removes the Worker with every chat, its container
application, the bucket, its Access apps, and the routes and DNS record `init` made; it removes only a raiden this machine set up unless you pass `--force`.

More: [docs/setup.md](docs/setup.md).
