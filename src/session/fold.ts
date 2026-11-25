import { Schema } from "effect";
import { CHATGPT_BLOCKED } from "../providers/contract.ts";
import type { ExecOutcome, Job, Observed, Published, Refusal, ShipAction, State } from "./state.ts";
import { Command, Decision, Event, Lock, Phase, Ship, Ui } from "./state.ts";
import type { State as Modeled } from "./sync.types.ts";

type Ready = typeof Phase.cases.ready.Type;

type Bound = { readonly repo: string; readonly branch: string; readonly defaultBranch: string };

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

const answeredIn = ({ keys, phase }: State) => ({ keys, phase }) satisfies State;

const inReady = (state: State, update: (ready: Ready) => Phase | undefined, key?: string) => {
  if (!Phase.guards.ready(state.phase)) {
    return state;
  }

  const phase = update(state.phase);

  return phase === undefined ? state : to(state, phase, key);
};

const sending = (ready: Ready) =>
  Ship.guards.writing(ready.ship) || Ship.guards.pushing(ready.ship);

const quiet = (ready: Ready) =>
  Lock.guards.free(ready.lock) && !sending(ready) && !ready.recovering;

const shipping = (ready: Ready) => Lock.guards.commit(ready.lock) || sending(ready);

const pulling = (ready: Ready) =>
  (Lock.guards.commit(ready.lock) && ready.lock.machine !== undefined) ||
  (Ship.guards.pushing(ready.ship) && ready.ship.machine !== undefined);

type Draft = Pick<typeof Ship.cases.writing.Type, "words" | "was">;

const linked = (ready: Ready, pr: NonNullable<Ready["pr"]>) =>
  ready.pr?.number === pr.number && (ready.pr.merged === true || pr.merged !== true);

const draftOf = ({ words, was }: Draft) => ({ words, was }) satisfies Draft;

const working = (ready: Ready, observed: Observed) =>
  observed.busy || ready.prompt !== undefined || ready.turns.length > 0;

const dirty = (observed: Observed) => observed.changes || observed.ahead;

const opened = (bound: Bound, base: string, pr: Ready["pr"], prompt?: Ready["prompt"]) =>
  Phase.cases.ready.make({
    repo: bound.repo,
    branch: bound.branch,
    defaultBranch: bound.defaultBranch,
    base,
    turns: [],
    pr,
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
    created: (created) =>
      Phase.guards.new(phase)
        ? to(
            state,
            Phase.cases.cloning.make({
              repo: created.repo,
              branch: created.branch,
              prompt: created.prompt,
              attempt: 1,
            }),
            created.key,
          )
        : state,
    cloned: (cloned) =>
      Phase.guards.cloning(phase)
        ? to(
            state,
            opened(
              { ...phase, defaultBranch: cloned.defaultBranch },
              cloned.head,
              undefined,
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
    asked: ({ call, asked }) =>
      Phase.guards.ready(phase) ? { ...state, asking: { call, asked } } : state,
    answered: ({ call }) => (state.asking?.call === call ? answeredIn(state) : state),
    exec_started: (started) =>
      inReady(state, (ready) =>
        Lock.guards.free(ready.lock) && !Ship.guards.writing(ready.ship)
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
    ship_started: (started) =>
      inReady(
        state,
        (ready) => {
          if (!Lock.guards.free(ready.lock) || sending(ready)) {
            return undefined;
          }

          return started.describe === true
            ? { ...ready, ship: Ship.cases.writing.make({ ship: started.key }) }
            : {
                ...ready,
                lock: Lock.cases.commit.make({ ship: started.key, machine: started.machine }),
                ship: idle,
              };
        },
        started.key,
      ),
    ship_asked: (asked) =>
      inReady(state, (ready) =>
        Ship.guards.writing(ready.ship) &&
        ready.ship.ship === asked.key &&
        ready.ship.was === undefined
          ? { ...ready, ship: Ship.cases.writing.make({ ...ready.ship, was: asked.was }) }
          : undefined,
      ),
    ship_worded: ({ key, title, body }) =>
      inReady(state, (ready) =>
        Ship.guards.writing(ready.ship) && ready.ship.ship === key
          ? {
              ...ready,
              ship: Ship.cases.writing.make({ ...ready.ship, words: { title, body } }),
            }
          : undefined,
      ),
    ship_described: (described) =>
      inReady(state, (ready) =>
        Ship.guards.writing(ready.ship) && ready.ship.ship === described.key
          ? {
              ...ready,
              lock: Lock.cases.commit.make({ ship: described.key, ...draftOf(ready.ship) }),
              ship: idle,
            }
          : undefined,
      ),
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
                ...draftOf(ready.lock),
              }),
            }
          : undefined,
      ),
    ship_opened: (shipped) =>
      inReady(state, (ready) =>
        Ship.guards.pushing(ready.ship) &&
        ready.ship.ship === shipped.key &&
        ready.ship.machine === undefined
          ? { ...ready, ship: idle, pr: shipped.pr, base: ready.ship.head }
          : undefined,
      ),
    ship_failed: (failed) =>
      inReady(state, (ready) => {
        const ship = Ship.cases.failed.make({ ship: failed.key, reason: failed.reason });

        if (Lock.guards.commit(ready.lock) && ready.lock.ship === failed.key) {
          return { ...ready, lock: free, ship };
        }

        return (Ship.guards.writing(ready.ship) || Ship.guards.pushing(ready.ship)) &&
          ready.ship.ship === failed.key
          ? { ...ready, ship }
          : undefined;
      }),
    pr_linked: ({ key, pr }) =>
      inReady(
        state,
        (ready) =>
          shipping(ready) || linked(ready, pr) || state.keys.includes(key)
            ? undefined
            : { ...ready, pr },
        key,
      ),
    pulled: (pulled) =>
      inReady(state, (ready) =>
        Ship.guards.pushing(ready.ship) &&
        ready.ship.ship === pulled.key &&
        ready.ship.machine !== undefined &&
        Lock.guards.free(ready.lock) &&
        !ready.recovering &&
        ready.prompt === undefined
          ? Phase.cases.pulled.make({
              repo: ready.repo,
              branch: ready.branch,
              defaultBranch: ready.defaultBranch,
              base: pulled.head,
              pr: ready.pr,
              pull: pulled.key,
              machine: ready.ship.machine,
            })
          : undefined,
      ),
    reclaimed: (reclaimed) =>
      Phase.guards.pulled(phase) && phase.importing === undefined
        ? to(state, opened(phase, phase.base, phase.pr), reclaimed.key)
        : state,
    push_started: (started) =>
      Phase.guards.pulled(phase) && phase.pull === started.pull && phase.importing === undefined
        ? to(state, { ...phase, importing: { key: started.key, hash: started.hash } }, started.key)
        : state,
    pushed: (pushed) =>
      Phase.guards.pulled(phase) && phase.importing?.key === pushed.key
        ? to(state, opened(phase, pushed.head, phase.pr))
        : state,
    fork_started: (started) =>
      inReady(state, (ready) =>
        Lock.guards.free(ready.lock) && !Ship.guards.writing(ready.ship)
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
      Phase.guards.new(phase)
        ? to(state, opened(forked, forked.base, undefined), forked.key)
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

  const shippable = (ready: Ready) => {
    if (working(ready, observed)) {
      return refuse("busy");
    }

    return quiet(ready) ? undefined : refuse("locked");
  };

  const container = (busy: Decision) =>
    Phase.guards.ready(phase) ? (Lock.guards.exec(phase.lock) ? busy : go) : gate(phase);

  return Command.match(command, {
    create: (create) => {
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

      if (shipping(phase)) {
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
    ask: ({ call, asked }) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (state.asking?.call === call) {
        return duplicate;
      }

      return Ship.guards.writing(phase.ship)
        ? refuse("locked")
        : append(Event.cases.asked.make({ call, asked }));
    },
    stop: () => (Phase.guards.ready(phase) ? go : gate(phase)),
    set_model: () => (Phase.guards.pulled(phase) ? refuse("pulled") : go),
    write: () => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (Ship.guards.writing(phase.ship)) {
        return refuse("locked");
      }

      return Lock.guards.free(phase.lock) ? go : wait;
    },
    exec: (exec) => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (Ship.guards.writing(phase.ship)) {
        return refuse("locked");
      }

      return Lock.guards.free(phase.lock)
        ? append(Event.cases.exec_started.make({ exec: exec.exec, command: exec.command }))
        : wait;
    },
    serve: () => container(wait),
    preview: () => container(wait),
    sandbox: () => container(refuse("locked")),
    ship: (ship) => {
      if (seen(ship.key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return (
        shippable(phase) ??
        (dirty(observed)
          ? append(
              Event.cases.ship_started.make(
                observed.answered && observed.failure === undefined
                  ? { key: ship.key, describe: true }
                  : { key: ship.key },
              ),
            )
          : refuse("no_changes"))
      );
    },
    ship_with: ({ key, title, body, was }) => {
      if (seen(key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (!quiet(phase)) {
        return refuse("locked");
      }

      return dirty(observed)
        ? Decision.cases.append.make({
            events: [
              Event.cases.ship_started.make({ key, describe: true }),
              ...(was === undefined ? [] : [Event.cases.ship_asked.make({ key, was })]),
              Event.cases.ship_worded.make({ key, title, body }),
              Event.cases.ship_described.make({ key }),
            ],
          })
        : refuse("no_changes");
    },
    link_pr: (link) => {
      if (seen(link.key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (shipping(phase)) {
        return refuse("locked");
      }

      return linked(phase, link.pr)
        ? duplicate
        : append(Event.cases.pr_linked.make({ key: link.key, pr: link.pr }));
    },
    pr: () => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (shipping(phase)) {
        return refuse("locked");
      }

      return phase.pr === undefined ? refuse("no_pr") : go;
    },
    merge: () => {
      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      if (!quiet(phase)) {
        return refuse("locked");
      }

      return phase.pr === undefined ? refuse("no_pr") : go;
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
        shippable(phase) ??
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

      return shippable(phase) ?? append(Event.cases.fork_started.make({ fork: fork.fork }));
    },
  });
};

type Offer = { readonly ship?: typeof ShipAction.Type };

const failed = (detail: string, offer: Offer) => {
  if (detail.includes("Provider is not configured")) {
    return Ui.cases.error.make({ cause: "sign_in", detail, ...offer });
  }

  if (/<html|<!doctype/i.test(detail)) {
    return Ui.cases.error.make({ cause: "blocked", detail: CHATGPT_BLOCKED, ...offer });
  }

  return detail.includes(CHATGPT_BLOCKED)
    ? Ui.cases.error.make({ cause: "blocked", detail, ...offer })
    : Ui.cases.error.make({ cause: "run", detail, ...offer });
};

const offerOf = (ready: Ready, observed: Observed) => {
  if (!dirty(observed)) {
    return {} satisfies Offer;
  }

  return {
    ship: ready.pr === undefined || ready.pr.merged === true ? "ship" : "update",
  } satisfies Offer;
};

const readyView = (ready: Ready, asking: State["asking"], observed: Observed) => {
  if (ready.recovering) {
    return Ui.cases.resuming.make({});
  }

  if (Lock.guards.exec(ready.lock)) {
    return Ui.cases.running_command.make({ command: ready.lock.command });
  }

  if (Ship.guards.writing(ready.ship)) {
    return Ui.cases.shipping.make({ stage: "writing" });
  }

  if (working(ready, observed)) {
    return Ui.cases.running_turn.make({});
  }

  if (shipping(ready)) {
    return Ui.cases.shipping.make({ stage: "sending" });
  }

  const offer = Lock.guards.fork(ready.lock) ? {} : offerOf(ready, observed);

  if (observed.failure !== undefined) {
    return failed(observed.failure, offer);
  }

  if (Ship.guards.failed(ready.ship)) {
    return Ui.cases.error.make({ cause: "ship", detail: ready.ship.reason, ...offer });
  }

  if (asking !== undefined) {
    const { question, options } = asking.asked;

    return Ui.cases.waiting.make(
      options === undefined ? { question, ...offer } : { question, options, ...offer },
    );
  }

  if (ready.pr !== undefined && !dirty(observed)) {
    const { number, merged } = ready.pr;

    return Ui.cases.pr_open.make(merged === true ? { number, merged } : { number });
  }

  return observed.answered ? Ui.cases.settled.make(offer) : Ui.cases.ready.make(offer);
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
      ...when(Ship.guards.writing(ready.ship), "describe"),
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
  ...(Phase.guards.ready(state.phase) &&
  Ship.guards.writing(state.phase.ship) &&
  !Lock.guards.free(state.phase.lock)
    ? ["something holds the lock while a pull request is being written"]
    : []),
];
