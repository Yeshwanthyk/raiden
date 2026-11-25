# Edit to PR

A session is bound to one GitHub repo. Creating it clones the repo in the session's container
through the Worker's `GithubProxy`, the agent edits files with its tools, the changes
panel shows `git diff`, and Ship commits, pushes `raiden/<session>` and opens a pull request.
The GitHub token lives only in the Home vault; the proxy is the only code that reads it, and it
lets a session push only to its own branch on its own repo.

## Behaviors

- R1: with the owner's token in the vault, a session on the fixture repo clones, and the first
  message runs as a turn in that checkout.
- R2: after a turn that edits a file, the Changes panel lists the file and shows the diff, on
  desktop beside the chat and on a phone in place of it.
- R3: Ship opens a pull request from `raiden/<session>` against the repo's default branch with
  exactly the diff the panel showed; the state line links it.
- R8: the header's Ship button shows only when there is something to ship. It is hidden on a
  clean tree (a settled turn that edited nothing, an open PR with nothing new) and on a clone
  error, reads "Ship" on an edited tree with no PR, and "Push update" once a PR is open and a
  later turn edits again; Push update pushes to the same PR.
- R4 (I5): no push reaches any ref but `refs/heads/raiden/<session>` on the session's own repo.
  The proxy answers 403 for `main`, a prefix-sharing ref, a delete, two refs, a gzipped body,
  another repo, and a session Home doesn't know, without reading the token. The fixture's
  `main` SHA is the same after the run as before it.
- R5 (I4): the token never appears in a socket frame the browser received, the live snapshot
  (the transcript), the session listing, the built bundle, or the run's evidence and dev log.
- R6: a session whose repo can't be cloned lands in `clone_failed` with git's own reason and a Retry button; Retry
  clones again and lands in `clone_failed` again, never stuck on Cloning.
- R7: a session made before repos were cloned (an old `verify/alpha-*` row with a transcript)
  is adopted on its next wake: it gets a `created` event for its repo, tries the clone, and
  shows `clone_failed` with Retry, keeping its transcript.

## User entry points

- Browser: `/new` with Repo and First message; `/s/<id>` with the header's Changes and Ship
  buttons and the state line under the header.
- HTTP: `PUT /api/vault/github` with `{ token }`; `GET /api/sessions/<id>/changes`;
  `POST /api/sessions/<id>/ship` and `/retry` with an `Idempotency-Key`.

## Fixture

`<gh login>/raiden-fixture`, private: Vite + React with one passing test, `README.md` titled
`# raiden-fixture`. Verify touches no other repo for writes. R6 creates a session on
`<login>/raiden-fixture-missing`, which does not exist, so its clone reads a 404.

## Drive

1. `vault-write`: `gh auth token` is read into memory and sent once to `PUT /api/vault/github`.
   Expect `{ github: "active" }`. Only the status is recorded.
2. `clone-failed-retry`: start a session on the missing repo, wait on the list socket for
   `error/clone`, click Retry, wait for a higher rev that is `error/clone` again. Expect the
   state line with Retry, no Ship button, and neither Cloning nor Working showing. Writes
   `clone-failed.png`.
3. `adopted-clone-failed`: pick a `verify/alpha-*` row from the state (one not yet failed if
   there is one) and open it. Expect `clone_failed`, Retry, and its old user messages. Unrun
   when the state holds no such row.
4. `ship-hidden-clean` (in the chat steps): after the river prompt settles, expect
   `main.chat[data-ui="settled"]`, no Ship button, and an empty `GET /changes` diff. Writes
   `ship-hidden-clean.png`.
5. `edit-shows-diff`: from `/new` on the fixture, ask `Change the README title to "Raiden Fixture
   <pid>".` and wait for the turn to settle. Open Changes on desktop and on a 390×844 phone.
   Expect `README.md` listed with the new title in the diff, and the same diff from
   `GET /changes`, and the header button reading "Ship". Writes `changes-desktop.png` and
   `changes-phone.png`.
6. `ship-opens-pr`: click Ship and wait for the `pr_open` link, with no Ship button left. Read the PR back with
   `gh pr view` and `gh pr diff`: head `raiden/<id>`, state `OPEN`, files `README.md`, the new
   title in the diff. Writes `pr-open-desktop.png` and `pr-open-phone.png`.
7. `push-update`: send `Change the README title to "Raiden Fixture <pid> v2".`, wait for the
   second answer, expect the button to read "Push update", click it and wait for `pr_open`.
   Expect the same PR number, state `OPEN`, files `README.md`, and the v2 title in its diff.
   Writes `push-update.png`.
8. `i5-push-scope`: run the proxy contract test (`src/github/proxy.test.ts`, the real
   `GithubProxy` entrypoint in workerd), then read the fixture's `main` SHA again. Expect the test
   to pass and the SHA unchanged.
9. `i4-token-absent`: run `vite build`, then search the browser's received socket frames, a fresh
   live snapshot, the listing, `dist/`, and the evidence directory (including `dev.log`) for the
   token. Only lengths and the names of sources that matched are recorded.
10. `pr-cleanup` (in a `finally`): close the PR, delete `raiden/<id>` by id, and expect the ref
    to read 404 and the PR `CLOSED`.

## Proof

Each step's JSON holds what it read back: ids, revs, the diff text, the PR's head, state and
files, both `main` SHAs, the scanned byte counts and `found: []`. The screenshots are in the
evidence directory. `proxy-contract.log` holds the contract test's run. The three Ship-button states are
`ship-hidden-clean.png` (hidden), `changes-desktop.png` ("Ship") and `push-update.png`
("Push update"). The real clone and both pushes go through the proxy's header allowlist
(`accept`, `content-type`, `git-protocol`, `user-agent`), so a header git needs and the
allowlist drops fails R1, R3 or step 7.

Scratch breaks seen red (unit and contract tests, logs kept in `work/proof/`, not committed):
the submit not logging `submitted` lets a Ship behind it through; `decide(ship)` without the
clean-tree refusal; the offer labelling an open PR "Ship"; `refuse(token)` without
`AND value = ?`; `onlyRef` taking two commands or only 40-zero deletes; the proxy copying
every incoming header; `openLog` skipping a row that does not decode; `Repo` taking `../x`.

## Gotchas

- The fixture is private, so every session on it needs the vault written first. A run without
  `gh auth login` fails `vault-write` and every clone after it.
- `vault-write` on `--stage dev` writes the owner's gh token into raiden-dev's Home vault; the
  proxy's I5 check is the only narrowing (`docs/decisions.md`).
- Session state is the fold over the `events` table. A session never created (the ping session
  in steps 03 to 06) answers its own routes but refuses a submit with 409 until it is cloned.
- R7 needs a stage that holds a session from before repos were cloned; otherwise the step is
  unrun.
- These steps need a container, so they run on a stage only; locally the suite prints `unrun`.
