import type { UsageState } from "@earendil-works/pi-durable";
import type { Spend } from "../protocol/home.ts";
import { Schema } from "effect";
import { CHATGPT_BLOCKED } from "../providers/contract.ts";
import type { ExecOutcome, Job, Observed, Published, Refusal, State } from "./state.ts";
import { Command, Decision, Event, Lock, Phase, Ship, Ui } from "./state.ts";
import type { State as Modeled } from "./sync.types.ts";

type Ready = typeof Phase.cases.ready.Type;

type Bound = Pick<Ready, "repo" | "branch" | "defaultBranch">;

const free = Lock.cases.free.make({});
const idle = Ship.cases.idle.make({});
const go = Decision.cases.go.make({});
const duplicate = Decision.cases.duplicate.make({});
const wait = Decision.cases.wait.make({});
const refuse = (reason: typeof Refusal.Type) => Decision.cases.refuse.make({ reason });
const append = (event: Event) => Decision.cases.append.make({ events: [event] });

const to = (state: State, phase: Phase, key?: string) =>
  ({
    ...state,
    keys: key === undefined ? state.keys : [...state.keys, key],
    phase,
  }) satisfies State;

const answeredIn = ({ asking: _asking, ...rest }: State) => rest satisfies State;

const inReady = (state: State, update: (ready: Ready) => Phase | undefined, key?: string) => {
  if (!Phase.guards.ready(state.phase)) {
    return state;
  }

  const phase = update(state.phase);

  return phase === undefined ? state : to(state, phase, key);
};

const quiet = (ready: Ready) =>
  Lock.guards.free(ready.lock) && !Ship.guards.pushing(ready.ship) && !ready.recovering;

const pulling = (ready: Ready) => Lock.guards.commit(ready.lock) || Ship.guards.pushing(ready.ship);

const linkInto = (prs: Ready["prs"], pr: (typeof prs)[number]) => {
  const existing = prs.find(({ number }) => number === pr.number);

  if (existing === undefined) {
    return [...prs, pr];
  }

  return pr.merged === true && existing.merged !== true
    ? prs.map((entry) => (entry === existing ? pr : entry))
    : prs;
};

const working = (ready: Ready, observed: Observed) =>
  observed.busy || ready.prompt !== undefined || ready.turns.length > 0;

const opened = (bound: Bound, base: Ready["base"], prs: Ready["prs"], prompt?: Ready["prompt"]) =>
  Phase.cases.ready.make({
    repo: bound.repo,
    branch: bound.branch,
    defaultBranch: bound.defaultBranch,
    base,
    turns: [],
    prs,
    prompt,
    lock: free,
    ship: idle,
    recovering: false,
  });

const CLONES = 3;

const cut = (phase: typeof Phase.cases.cloning.Type, reason: string, retryable: boolean) =>
  Phase.cases.clone_failed.make({
    repo: phase.repo,
    branch: phase.branch,
    prompt: phase.prompt,
    attempt: phase.attempt,
    reason,
    retryable,
  });

export const fold: (state: State, event: Event) => State = (state, event) => {
  const phase = state.phase;

  return Event.match(event, {
    created: ({ repo, branch, prompt, key }) => {
      if (!Phase.guards.new(phase) || (repo === null) !== (branch === null)) {
        return state;
      }

      const next =
        repo === null || branch === null
          ? opened({ repo: null, branch: null, defaultBranch: null }, null, [], prompt)
          : Phase.cases.cloning.make({ repo, branch, prompt, attempt: 1 });

      return to(state, next, key);
    },
    supervising: () =>
      Phase.guards.cloning(phase)
        ? to(state, opened({ ...phase, defaultBranch: null }, null, [], phase.prompt))
        : state,
    cloned: (cloned) =>
      Phase.guards.cloning(phase)
        ? to(
            state,
            opened(
              { ...phase, defaultBranch: cloned.defaultBranch },
              cloned.head,
              [],
              phase.prompt,
            ),
          )
        : state,
    clone_failed: (failed) =>
      Phase.guards.cloning(phase) ? to(state, cut(phase, failed.reason, failed.retryable)) : state,
    clone_retried: (retried) =>
      Phase.guards.clone_failed(phase) && phase.retryable
        ? to(
            state,
            Phase.cases.cloning.make({
              repo: phase.repo,
              branch: phase.branch,
              prompt: phase.prompt,
              attempt: phase.attempt + 1,
            }),
            retried.key,
          )
        : state,
    drained: (drained) =>
      inReady(state, (ready) =>
        ready.prompt?.operationId === drained.operationId
          ? { ...ready, prompt: undefined, turns: [...ready.turns, drained.operationId] }
          : undefined,
      ),
    submitted: (submitted) =>
      inReady(state, (ready) =>
        ready.turns.includes(submitted.operationId) || pulling(ready)
          ? undefined
          : { ...ready, turns: [...ready.turns, submitted.operationId] },
      ),
    turn_ended: (ended) =>
      inReady(state, (ready) =>
        ready.turns.includes(ended.operationId)
          ? { ...ready, turns: ready.turns.filter((turn) => turn !== ended.operationId) }
          : undefined,
      ),
    asked: ({ _tag, ...asking }) => (Phase.guards.ready(phase) ? { ...state, asking } : state),
    answered: ({ call }) => (state.asking?.call === call ? answeredIn(state) : state),
    exec_started: (started) =>
      inReady(state, (ready) =>
        ready.repo !== null && Lock.guards.free(ready.lock)
          ? {
              ...ready,
              lock: Lock.cases.exec.make({ exec: started.exec, command: started.command }),
            }
          : undefined,
      ),
    exec_settling: (settling) =>
      inReady(state, (ready) =>
        Lock.guards.exec(ready.lock) && ready.lock.exec === settling.exec
          ? {
              ...ready,
              lock: Lock.cases.exec.make({
                ...ready.lock,
                settles: (ready.lock.settles ?? 0) + 1,
              }),
            }
          : undefined,
      ),
    exec_ended: (ended) =>
      inReady(state, (ready) =>
        Lock.guards.exec(ready.lock) && ready.lock.exec === ended.exec
          ? { ...ready, lock: free }
          : undefined,
      ),
    ship_started: ({ key, machine }) =>
      inReady(
        state,
        (ready) =>
          ready.repo === null ||
          machine === undefined ||
          !Lock.guards.free(ready.lock) ||
          Ship.guards.pushing(ready.ship)
            ? undefined
            : { ...ready, lock: Lock.cases.commit.make({ ship: key, machine }), ship: idle },
        key,
      ),
    ship_asked: () => state,
    ship_worded: () => state,
    ship_described: () => state,
    ship_committed: (committed) =>
      inReady(state, (ready) =>
        Lock.guards.commit(ready.lock) && ready.lock.ship === committed.key
          ? {
              ...ready,
              lock: free,
              ship: Ship.cases.pushing.make({
                ship: committed.key,
                head: committed.head,
                machine: ready.lock.machine,
              }),
            }
          : undefined,
      ),
    ship_opened: (shipped) =>
      inReady(state, (ready) => {
        const prs = linkInto(ready.prs, shipped.pr);

        return pulling(ready) || prs === ready.prs
          ? undefined
          : { ...ready, prs, base: shipped.pr.head };
      }),
    ship_failed: (failed) =>
      inReady(state, (ready) => {
        const ship = Ship.cases.failed.make({ ship: failed.key, reason: failed.reason });

        if (Lock.guards.commit(ready.lock) && ready.lock.ship === failed.key) {
          return { ...ready, lock: free, ship };
        }

        return Ship.guards.pushing(ready.ship) && ready.ship.ship === failed.key
          ? { ...ready, ship }
          : undefined;
      }),
    pr_linked: ({ key, pr }) =>
      inReady(
        state,
        (ready) => {
          const prs = linkInto(ready.prs, pr);

          return ready.repo === null || pulling(ready) || state.keys.includes(key)
            ? undefined
            : { ...ready, prs };
        },
        key,
      ),
    pr_unlinked: ({ key, number }) =>
      inReady(
        state,
        (ready) => {
          const prs = ready.prs.filter((pr) => pr.number !== number);

          return pulling(ready) || state.keys.includes(key) || prs.length === ready.prs.length
            ? undefined
            : { ...ready, prs };
        },
        key,
      ),
    pulled: (pulled) =>
      inReady(state, (ready) =>
        ready.repo !== null &&
        ready.branch !== null &&
        ready.defaultBranch !== null &&
        Ship.guards.pushing(ready.ship) &&
        ready.ship.ship === pulled.key &&
        Lock.guards.free(ready.lock) &&
        !ready.recovering &&
        ready.prompt === undefined
          ? Phase.cases.pulled.make({
              repo: ready.repo,
              branch: ready.branch,
              defaultBranch: ready.defaultBranch,
              base: pulled.head,
              prs: ready.prs,
              pull: pulled.key,
              machine: ready.ship.machine,
            })
          : undefined,
      ),
    reclaimed: (reclaimed) =>
      Phase.guards.pulled(phase) && phase.importing === undefined
        ? to(state, opened(phase, phase.base, phase.prs), reclaimed.key)
        : state,
    push_started: (started) =>
      Phase.guards.pulled(phase) && phase.pull === started.pull && phase.importing === undefined
        ? to(state, { ...phase, importing: { key: started.key, hash: started.hash } }, started.key)
        : state,
    pushed: (pushed) =>
      Phase.guards.pulled(phase) && phase.importing?.key === pushed.key
        ? to(state, opened(phase, pushed.head, phase.prs))
        : state,
    fork_started: (started) =>
      inReady(state, (ready) =>
        Lock.guards.free(ready.lock)
          ? { ...ready, lock: Lock.cases.fork.make({ fork: started.fork }) }
          : undefined,
      ),
    fork_ended: (ended) =>
      inReady(state, (ready) =>
        Lock.guards.fork(ready.lock) && ready.lock.fork === ended.fork
          ? { ...ready, lock: free }
          : undefined,
      ),
    forked: (forked) =>
      Phase.guards.new(phase) &&
      [forked.branch, forked.base, forked.defaultBranch].every(
        (field) => (field === null) === (forked.repo === null),
      )
        ? to(state, opened(forked, forked.base, []), forked.key)
        : state,
    woke: (woke) =>
      Phase.guards.cloning(phase)
        ? to(
            state,
            phase.attempt < CLONES
              ? { ...phase, attempt: phase.attempt + 1 }
              : cut(phase, "interrupted", true),
          )
        : inReady(state, (ready) =>
            woke.busy || !Lock.guards.free(ready.lock) || Ship.guards.pushing(ready.ship)
              ? { ...ready, recovering: true }
              : undefined,
          ),
    recovered: () =>
      inReady(state, (ready) =>
        ready.recovering && Lock.guards.free(ready.lock)
          ? { ...ready, recovering: false }
          : undefined,
      ),
    deleted: (deleted) =>
      Phase.guards.deleted(phase)
        ? state
        : to(state, Phase.cases.deleted.make({ purged: false }), deleted.key),
    purged: () =>
      Phase.guards.deleted(phase) && !phase.purged
        ? to(state, Phase.cases.deleted.make({ purged: true }))
        : state,
  });
};

const gate = (phase: Phase) =>
  Phase.guards.pulled(phase) ? refuse("pulled") : refuse("not_ready");

export const decide: (state: State, observed: Observed, command: Command) => Decision = (
  state,
  observed,
  command,
) => {
  const phase = state.phase;
  const seen = (key: string) => state.keys.includes(key);

  if (Phase.guards.deleted(phase)) {
    return Command.guards.delete(command) ? duplicate : refuse("deleted");
  }

  if (
    Phase.guards.ready(phase) &&
    phase.base === null &&
    (Command.guards.exec(command) ||
      Command.guards.serve(command) ||
      Command.guards.preview(command) ||
      Command.guards.sandbox(command) ||
      Command.guards.link_pr(command) ||
      Command.guards.unlink_pr(command) ||
      Command.guards.pr(command) ||
      Command.guards.pull(command))
  ) {
    return refuse("no_project");
  }

  const blocked = (ready: Ready) => {
    if (working(ready, observed)) {
      return refuse("busy");
    }

    return quiet(ready) ? undefined : refuse("locked");
  };

  const container = (busy: Decision) =>
    Phase.guards.ready(phase) ? (Lock.guards.exec(phase.lock) ? busy : go) : gate(phase);

  return Command.match(command, {
    create: (create) => {
      if ((create.repo === null) !== (create.branch === null)) {
        return refuse("conflict");
      }

      if (Phase.guards.new(phase)) {
        return append(
          Event.cases.created.make({
            repo: create.repo,
            branch: create.branch,
            prompt: create.prompt,
            key: create.key,
          }),
        );
      }

      return phase.repo === create.repo && phase.branch === create.branch
        ? duplicate
        : refuse("conflict");
    },
    retry_clone: (retry) => {
      if (seen(retry.key)) {
        return duplicate;
      }

      return Phase.guards.clone_failed(phase) && phase.retryable
        ? append(Event.cases.clone_retried.make({ key: retry.key }))
        : refuse("not_failed");
    },
    submit: (submit) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (pulling(phase)) {
        return refuse("locked");
      }

      return phase.turns.includes(submit.key)
        ? go
        : append(Event.cases.submitted.make({ operationId: submit.key }));
    },
    rerun: (rerun) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (pulling(phase)) {
        return refuse("locked");
      }

      if (phase.turns.includes(rerun.key)) {
        return go;
      }

      if (working(phase, observed)) {
        return refuse("busy");
      }

      return observed.failure === undefined
        ? refuse("not_failed")
        : append(Event.cases.submitted.make({ operationId: rerun.key }));
    },
    ask: ({ _tag, ...question }) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (state.asking?.call === question.call) {
        return duplicate;
      }

      return append(Event.cases.asked.make(question));
    },
    stop: () => (Phase.guards.ready(phase) ? go : gate(phase)),
    set_model: () => (Phase.guards.pulled(phase) ? refuse("pulled") : go),
    write: () => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return Lock.guards.free(phase.lock) ? go : wait;
    },
    exec: (exec) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return Lock.guards.free(phase.lock)
        ? append(Event.cases.exec_started.make({ exec: exec.exec, command: exec.command }))
        : wait;
    },
    serve: () => container(wait),
    preview: () => container(wait),
    sandbox: () => container(refuse("locked")),
    link_pr: (link) => {
      if (seen(link.key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (pulling(phase)) {
        return refuse("locked");
      }

      return append(Event.cases.pr_linked.make({ key: link.key, pr: link.pr }));
    },
    unlink_pr: (unlink) => {
      if (seen(unlink.key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (pulling(phase)) {
        return refuse("locked");
      }

      return phase.prs.some(({ number }) => number === unlink.number)
        ? append(Event.cases.pr_unlinked.make({ key: unlink.key, number: unlink.number }))
        : refuse("no_pr");
    },
    pr: () => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (pulling(phase)) {
        return refuse("locked");
      }

      return phase.prs.length === 0 ? refuse("no_pr") : go;
    },
    pull: (pull) => {
      if (seen(pull.key)) {
        return duplicate;
      }

      if (Phase.guards.pulled(phase)) {
        return refuse("already_pulled");
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return (
        blocked(phase) ??
        append(Event.cases.ship_started.make({ key: pull.key, machine: pull.machine }))
      );
    },
    reclaim: (reclaim) => {
      if (seen(reclaim.key)) {
        return duplicate;
      }

      if (!Phase.guards.pulled(phase)) {
        return refuse("not_pulled");
      }

      return phase.importing === undefined
        ? append(Event.cases.reclaimed.make({ key: reclaim.key }))
        : refuse("locked");
    },
    push: (push) => {
      if (seen(push.key)) {
        return duplicate;
      }

      if (Phase.guards.ready(phase)) {
        return refuse("stale");
      }

      if (!Phase.guards.pulled(phase)) {
        return gate(phase);
      }

      if (phase.pull !== push.pull) {
        return refuse("stale");
      }

      if (phase.importing !== undefined) {
        return phase.importing.hash === push.hash ? duplicate : refuse("locked");
      }

      return append(
        Event.cases.push_started.make({ key: push.key, pull: push.pull, hash: push.hash }),
      );
    },
    delete: (remove) => append(Event.cases.deleted.make({ key: remove.key })),
    fork: (fork) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return blocked(phase) ?? append(Event.cases.fork_started.make({ fork: fork.fork }));
    },
  });
};

const failed = (detail: string) => {
  if (detail.includes("Provider is not configured")) {
    return Ui.cases.error.make({ cause: "sign_in", detail });
  }

  if (/<html|<!doctype/i.test(detail)) {
    return Ui.cases.error.make({ cause: "blocked", detail: CHATGPT_BLOCKED });
  }

  return detail.includes(CHATGPT_BLOCKED)
    ? Ui.cases.error.make({ cause: "blocked", detail })
    : Ui.cases.error.make({ cause: "run", detail });
};

const readyView = (ready: Ready, asking: State["asking"], observed: Observed) => {
  if (ready.recovering) {
    return Ui.cases.resuming.make({});
  }

  if (Lock.guards.exec(ready.lock)) {
    return Ui.cases.running_command.make({ command: ready.lock.command });
  }

  if (working(ready, observed)) {
    return Ui.cases.running_turn.make({});
  }

  if (pulling(ready)) {
    return Ui.cases.shipping.make({});
  }

  if (observed.failure !== undefined) {
    return failed(observed.failure);
  }

  if (Ship.guards.failed(ready.ship)) {
    return Ui.cases.error.make({ cause: "ship", detail: ready.ship.reason });
  }

  if (asking?.screening) {
    return Ui.cases.ready.make({ screening: asking.call });
  }

  if (asking !== undefined) {
    return Ui.cases.waiting.make({ ...asking.asked, call: asking.call });
  }

  const pr = ready.prs.at(-1);

  if (pr !== undefined) {
    const { number, merged } = pr;

    return Ui.cases.pr_open.make(merged === true ? { number, merged } : { number });
  }

  return observed.answered ? Ui.cases.settled.make({}) : Ui.cases.ready.make({});
};

export const view: (state: State, observed: Observed) => Ui = (state, observed) =>
  Phase.match(state.phase, {
    new: () => Ui.cases.new.make({}),
    cloning: () => Ui.cases.cloning.make({}),
    clone_failed: (cloneFailed) =>
      Ui.cases.error.make({ cause: "clone", detail: cloneFailed.reason }),
    ready: (ready) => readyView(ready, state.asking, observed),
    pulled: (pulled) => Ui.cases.pulled.make({ machine: pulled.machine }),
    deleted: () => Ui.cases.deleted.make({}),
  });

const when = (holds: boolean, job: typeof Job.Type) => (holds ? [job] : []);

export const owed: (state: State) => ReadonlyArray<typeof Job.Type> = (state) =>
  Phase.match(state.phase, {
    new: () => [],
    cloning: () => when(true, "clone"),
    clone_failed: () => [],
    ready: (ready) => [
      ...when(ready.prompt !== undefined, "drain"),
      ...when(Lock.guards.exec(ready.lock), "exec_deadline"),
      ...when(Lock.guards.commit(ready.lock), "commit"),
      ...when(Ship.guards.pushing(ready.ship), "push"),
      ...when(ready.recovering, "reconcile"),
    ],
    pulled: (pulled) => when(pulled.importing !== undefined, "import"),
    deleted: (deleted) => when(!deleted.purged, "purge"),
  });

export const reconcile: (state: State, outcome: typeof ExecOutcome.Type) => ReadonlyArray<Event> = (
  state,
  outcome,
) => {
  if (!Phase.guards.ready(state.phase) || !state.phase.recovering) {
    return [];
  }

  const lock = state.phase.lock;

  return [
    ...(Lock.guards.exec(lock) ? [Event.cases.exec_ended.make({ exec: lock.exec, outcome })] : []),
    ...(Lock.guards.commit(lock)
      ? [Event.cases.ship_failed.make({ key: lock.ship, reason: "interrupted" })]
      : []),
    ...(Lock.guards.fork(lock) ? [Event.cases.fork_ended.make({ fork: lock.fork })] : []),
    Event.cases.recovered.make({}),
  ];
};

const modeled = (lock: typeof Lock.Type) => (Lock.guards.fork(lock) ? "exec" : lock._tag);

export const held: (state: State) => Modeled["lock"] | undefined = (state) =>
  Phase.guards.ready(state.phase) ? modeled(state.phase.lock) : undefined;

export const spendOf: (ledger: Readonly<UsageState>) => Spend | null = (ledger) => {
  const buckets = [...Object.values(ledger.models), ...Object.values(ledger.tools)];

  return buckets.length === 0
    ? null
    : {
        dollars: buckets.reduce((sum, usage) => sum + usage.cost.total, 0),
        tokens: buckets.reduce((sum, usage) => sum + usage.totalTokens, 0),
        estimated: buckets.some((usage) => usage.cost.totalFromProvider !== true),
      };
};

const sameUi = Schema.toEquivalence(Ui);

export const publish: (last: Published | undefined, ui: Ui) => Published = (last, ui) =>
  last !== undefined && sameUi(last.ui, ui) ? last : { rev: (last?.rev ?? 0) + 1, ui };

export const keep: (stored: Published | undefined, incoming: Published) => Published = (
  stored,
  incoming,
) => (stored !== undefined && stored.rev >= incoming.rev ? stored : incoming);

export const invariants: (state: State) => ReadonlyArray<string> = (state) => [
  ...(new Set(state.keys).size === state.keys.length ? [] : ["a command key was applied twice"]),
  ...(Phase.guards.ready(state.phase) &&
  Lock.guards.commit(state.phase.lock) &&
  Ship.guards.pushing(state.phase.ship)
    ? ["a commit holds the lock while another ship pushes"]
    : []),
];
