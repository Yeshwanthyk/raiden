# raiden

A personal coding agent that runs on your own Cloudflare account. Each chat is a Durable Object
that holds the agent and its files. Choose a GitHub repository when you need a checkout.
Cloudflare Access restricts browser access to your email.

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
