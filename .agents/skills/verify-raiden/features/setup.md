# Setup

Anyone deploys raiden to their own Cloudflare account with the `raiden` CLI (`cli/main.ts`), then
starts a chat by picking a repo on the new-chat page. The picker lists the repos the stored GitHub
token can reach through Home's `GET /api/repos`; the token stays in Home (I4).

## Behaviors

- P1: focusing the Repo field on `/new` loads `GET /api/repos` page by page and lists
  `owner/repo` names; typing filters them; a known project shows even before the list arrives.
- P2: picking a repo fills the field, and Enter in First message starts a session on that repo.
- P3: pasting a GitHub URL or typing `owner/repo` still works; with no token the list says
  "No GitHub token yet" and links to Settings.
- P4 (I4): no `/api/repos` body contains the GitHub token.
- S1: `raiden init --dry-run` prints one plan line per resource and changes nothing; `init`
  creates the bucket, Worker, Access app and secrets, and running it again updates in place.
- S2: `raiden doctor` prints ✓ for Access, Sign-in, Worker, Home, GitHub and Models, or the fix
  for each line that fails, and exits 3 on a failure.
- S3: `raiden destroy --name <name>` leaves no Worker, Access app or bucket by that name.

## User entry points

- Browser: `/new`, the Repo combobox.
- HTTP: `GET /api/repos?page=<1-100>`.
- CLI: `raiden init | login github | login chatgpt | doctor | destroy`.

## Drive

1. `picker-lists-repos`: open `/new`, click Repo, type the fixture's repo name, wait for the
   fixture's option. Passes when options are listed, at least one `/api/repos` body was read,
   and none contains the token. Writes `picker.png`.
2. `picker-starts-session`: click the fixture's option, type a first message, press Enter.
   Passes when the field held the fixture and Home lists the new session on that repo. Writes
   `picker-started.png`.

S1 to S3 need a Cloudflare account, so `pnpm verify` does not run them. The CLI's unit tests
cover the plan and the ownership refusals (`deploy/plan.test.ts`) and token handling (`cli/client.test.ts`); a live run is
`raiden init --name raiden-try`, `raiden login github`, `raiden doctor`, then
`raiden destroy --name raiden-try`.
