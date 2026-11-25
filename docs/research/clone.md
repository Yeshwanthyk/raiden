# Clone: how it works today and how to shrink it

Research notes, not a settled decision. Nothing here has been run on a deployed session. The tests in the last section decide what goes into `docs/decisions.md`.

## How clone works today

```
session job (src/session/object.ts:2313)
  └─ clone() (src/session/git.ts:10-29)
       ├─ remove everything under ROOT
       ├─ workspace.git.clone(https://github.com/<repo>.git,
       │     singleBranch, noTags, full history)
       ├─ check out raiden/<session>, resolve HEAD as the session base
       └─ {ok} or {ok:false, reason}
  └─ append "cloned" or retryable "clone_failed"
       src/session/fold.ts:99-115 folds them; :379-385 allows retry only after clone_failed
```

- **Storage:** `openWorkspace` builds the `@cloudflare/computer` Workspace on the Session DO's `storage.sql` (`src/session/workspace.ts:13-24`). Files, pack, refs and index all live in that DO's SQLite. Containers hold nothing durable (`docs/plan.md:7`).
- **Git:** isomorphic-git inside `@cloudflare/computer` (`projectGit`, `src/session/tree.ts:128-135`). No git CLI, no tarball.
- **Auth:** `projectGit` takes the `GithubProxy` fetcher. The proxy forwards to GitHub with Basic auth from the stored token (`src/github/proxy.ts:82-95`) and only allows pushes to `raiden/<session>` (`:130-146`). Private repos clone through it.
- **Transport:** response bodies are streamed in chunks (`@cloudflare/computer@0.11.4` `dist/git.js:2611-2669`). This does not show that pack indexing and checkout stay in bounded memory.
- **Push:** `workspace.git.push` through the same proxy (`src/session/git.ts:142-159`).

## Where it hurts for repos of hundreds of MB

1. **Storage:** full history of the branch lands in each session's SQLite. Nothing checks size before cloning.
2. **Memory:** isomorphic-git indexes the received pack in memory. A DO isolate has about 128 MB. Unmeasured.
3. **Nothing to shrink it:** no `depth`, no partial clone, no sparse checkout. Git LFS files arrive as pointer files.
4. **No resume:** a failed clone wipes ROOT and starts over.
5. **Many files:** status/diff/commit already cap large trees (`too_many_files`, `src/session/git.ts:31-72,109-124`).

## What the tools support

- isomorphic-git 1.44.19 and `computer/dist/git.js`: `depth`, `since`, `exclude`, `relative` work. No partial-clone `filter`, no promisor logic, no sparse command (`checkout({filepaths})` works as a manual sparse).
- Local experiment on `sindresorhus/is`: `depth:1` + `singleBranch` + `noTags` clone works, `.git` is 988 KB, `log` returns 1 commit, `statusMatrix` clean, `fetch({depth:5})` deepens. **Push from a shallow clone was not tested.**

## Options considered

| Option | Verdict |
| --- | --- |
| Cloudflare Artifacts | Git over HTTP, shallow yes, filter no, public-only import, 1 GB/repo, 64 MiB/push, 32 MiB/file, private beta, Workers Paid. Doesn't shrink what a session stores. ArtifactFS needs FUSE/Go, so not in a Worker. |
| VFS for Git, Scalar, EdenFS | Need native git or FUSE. Don't fit. |
| GitHub tarball / trees API | Tarball URL expires after ~5 min; recursive trees capped at 100k entries / 7 MB. Commit back via blobs → tree(base_tree) → commit → ref, which bypasses the proxy's push guard. |
| Shallow clone `depth:1` + deepen | One-line change, keeps every tool working. Only drops history. |
| Shared snapshot + per-session overlay | Tightest. Rewrites status/diff/commit/push and the Workspace authority contract. |
| R2 pack cache under a full checkout | Saves GitHub traffic. Doesn't shrink session SQLite. |

Sourced practice elsewhere: Codespaces uses prebuilds, Devin boots from snapshots, Codex caches containers for 12 h, Cloudflare Sandbox `gitCheckout` takes `depth`.

Sources: https://developers.cloudflare.com/artifacts/ , https://developers.cloudflare.com/artifacts/platform/limits/ , https://developers.cloudflare.com/artifacts/api/git-protocol/ , https://developers.cloudflare.com/agents/tools/filesystem/ , https://blog.cloudflare.com/artifacts-git-for-agents-beta/ , https://isomorphic-git.org/docs/en/clone , https://git-scm.com/docs/partial-clone

## Two designs (Opus and Astra)

Both agree:
- First change: `depth: 1` at `src/session/git.ts:16`, keep the full working tree, tools, container sync and proxy push unchanged.
- Prove shallow push through the real proxy before shipping.
- Streaming does not prove memory fits; measure on a deployed session.

Differences:
- **Astra:** make it opt-in for new sessions only. Never recover an edited session by recloning (clone wipes ROOT). Deepen only on an explicit history request, bounded, under the workspace lock, without moving HEAD or base. If current files (not history) are the problem, build a shared immutable tree/blob store per repo with a private overlay per session. That replaces the settled Workspace contract (`docs/decisions.md:92,98,137-139`) and needs its own decision.
- **Opus:** auto-deepen for log/blame. Add a streaming byte limit on the upload-pack response so clone fails with a clear reason instead of OOM. Later, an R2 cache of depth-1 packs keyed by head sha.

Suggested combination: opt-in shallow clone + clone size limit first. Build the snapshot design only if the tip-heavy test fails.

## Tests to run

1. **Shallow push.** Disposable private GitHub repo, real proxy. Shallow clone, edit/add/delete, commit, create `raiden/<s>`, push a second commit, open PR. Compare remote tree, parents and PR diff with a full-clone control. Advance main after clone; try a diverged ref and a forbidden destination; confirm local edits survive rejection.
2. **Size.** Full vs shallow sessions on pinned fixtures: 500 MB of mostly old history, 500 MB of current files, many small files. Record peak memory, resets, wire bytes, SQLite bytes (`ctx.storage.sql.databaseSize`) after clone/edit/ship/fork, time to first read and first exec.
3. **Status cost.** `statusMatrix` time and memory on ~100k files at depth 1.
4. **Deepen + merge.** Main 30 commits ahead; deepen to merge base, merge, record depth.
5. **R2 seed** (only before an R2 cache): seed `.git` from a cached pack, fetch `depth:1`; second session's clone traffic should be about 0.
