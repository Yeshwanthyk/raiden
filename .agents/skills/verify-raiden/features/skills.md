# Skills

The owner syncs skills from a GitHub repo and sees them in Settings, writes global instructions
that every chat obeys, and a chat loads a skill's folder into its checkout.

## Behaviors

- K1: Sync in Home resolves the branch head, reads the tarball within the size bounds, writes one
  bundle per skill to R2 under `skills/<sha>-<hash12>/`, then swaps the index in one transaction.
  A failed sync keeps the old index and records the error beside it. The GitHub token is used only
  on the two GitHub calls and never reaches a Session or the model (I4).
- K2: Settings → Skills shows the repo, branch and folder, the synced SHA and time, and each
  skill's name and description.
- K3: Settings → Instructions saves a global AGENTS.md in Home. Every chat's system prompt carries
  it before the repo's `AGENTS.md`, then lists the skills.
- K4: the `skill` tool copies the named skill's folder to `/workspace/.raiden/skills/<name>/` and
  returns its SKILL.md.

## User entry points

- Settings → Skills (Sync) and Settings → Instructions (Save).
- `raiden skills sync [--repo --branch --folder]`.
- `GET /api/skills`, `POST /api/skills/sync`, `GET|PUT /api/instructions`.
- The model's `skill` tool.

## Drive

`pnpm verify --only skills` runs only these steps after `vault-write`.

1. `skills-synced`: sync `Yeshwanthyk/agent-skills@main` folder `skills/` with the client, then
   open `/settings` in Chromium and expand the skills list; expect a 40-hex SHA, no error, at least
   one skill, the same count in the UI as in the answer, `data-sha` equal to the synced SHA, and no
   GitHub token in the answer body.
2. `instructions-obeyed`: save "End every reply with the word BANANA.", start a session asking
   what a compass does; expect the answer to end with BANANA. The previous instructions are
   restored afterwards.
3. `skill-loaded`: start a session asking the model to call `skill` with a synced skill's name
   (`recap` when present), then `head -n 5` its SKILL.md with the container tool; expect a `skill` run
   that did not fail and a container run that exited 0 printing the `description:` line.

## Proof

`settings-skills.png` in the evidence directory, plus each step's JSON with the SHA, skill
count, the model's answer, and the tool runs read back from the transcript.

## Gotchas

- Sync calls the real GitHub API with the token from the vault (`gh auth token` in a local run).
  The repo is read only.
- The index is read from Home on every model request, so a sync shows up on the next turn without
  a restart.
- A second sync while one runs answers 409.
- `/.raiden/` is added to the clone's `.git/info/exclude`, so loaded skills never show in the
  changes panel or a ship.
