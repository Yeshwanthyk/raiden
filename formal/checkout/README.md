# Starting a child's checkout

A Thread or Subagent boots its own container, reads the default branch and
AGENTS.md, and lets the model start while one clone runs. The first tool joins
that clone. If the branch or the instructions cannot be read, the clone runs
before the model, as it did for every child earlier.

Run `bash formal/checkout/run.sh` with the invariants skill installed, or point
`TLA_CHART` at another executable `tla-chart` and `SPOCK` at another Spock.
Output goes to `work/formal/checkout`. The matching code checks are
`pnpm exec vitest run --project contract src/session/start.test.ts src/session/checkout.test.ts`.

## Rules

| Rule       | Meaning                                                    | Enforced by                                                        | Switch that breaks it |
| ---------- | ---------------------------------------------------------- | ------------------------------------------------------------------ | --------------------- |
| Instructed | The model starts only with a head and known instructions   | `clone` step in `object.ts` falls back when AGENTS.md is unknown   | Known                 |
| Whole      | A tool never runs in an empty or partial folder            | `wake` clears `ready` and joins the attempt before testing `ready` | Fresh                 |
| Shared     | One container has at most one clone                        | `wake` keeps one `waking` promise                                  | Join                  |
| Rest       | An attempt from before a stop never restarts the container | `rouse` compares `life` after every wait                           | Own                   |
| Spared     | A slow stop never takes down the next container            | `rouse` waits for `stopping`                                       | Order                 |
| Withdrawn  | A prompt cancelled during the start never runs             | `cancelChild` records `prompt-withdrawn`, read by `drain`          | Remember              |
| Settles    | Every waiting tool runs or reports a failure               | Script time limit and three attempts in `persist`                  | Settle                |

`run.sh` turns off each switch and requires that rule to break. EveryState also
checks deadlock. Spock checks the same safety rules and proves them by
induction, with `shape` as the supporting facts.

## Fetching the files

`fetch.sh` runs two downloads together: the full commit list, and the files of
the one commit being checked out. After the checkout is ready, `fill` downloads
the older file lists at low priority. `Fetch.tla` and `Fetch.spock` cover this.

| Rule     | Meaning                                                   | Enforced by                                                          | Switch that breaks it |
| -------- | --------------------------------------------------------- | -------------------------------------------------------------------- | --------------------- |
| Readable | Git never opens a pack that is still being copied         | `join` moves the pack before its index, each by rename               | Last                  |
| History  | A ready checkout has every commit, so `git log` is right  | `clone --filter=tree:0` instead of a shallow clone                   | Full                  |
| Starts   | A failed file download slows the checkout, never stops it | The checkout is a partial clone, so Git fetches missing files itself | Lazy                  |

A new clone can wipe the folder while an older `fill` is moving a pack in. That
can leave an index without its pack, which Git ignores.

## Limits

The models follow one child, two tools that may repeat, one clone at a time and
one attempt left over from a stop. `Settles` assumes that clones, stops and late
attempts end. A container that dies during a clone is `Fail`: the code retries up
to three times inside one attempt before it reports that failure.

A Durable Object that restarts during a clone loses `waking`. The next tool
starts a new clone. The models assume the old script is no longer writing in the
container at that point. That is an assumption, not a guarantee: a live check
redeployed during eight large clones, and every interrupted one recovered with
the right commit, no stray changes and its full history.

`Starts` assumes that the commit list arrives. When it does not, the script fails
and is retried. Saving, branches and repository contents are outside the models.
Neither checker verifies the TypeScript or the shell scripts.
