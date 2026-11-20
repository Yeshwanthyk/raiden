import type { Observed, Refusal, State } from "./state.ts";
import { Command, Decision, Event, Lock, Phase, Ship, Ui } from "./state.ts";

type Ready = typeof Phase.cases.ready.Type;

const free = Lock.cases.free.make({});
const idle = Ship.cases.idle.make({});
const go = Decision.cases.go.make({});
const duplicate = Decision.cases.duplicate.make({});
const wait = Decision.cases.wait.make({});
const refuse = (reason: typeof Refusal.Type) => Decision.cases.refuse.make({ reason });
const append = (event: Event) => Decision.cases.append.make({ events: [event] });

const to = (state: State, phase: Phase, key?: string) =>
  ({ keys: key === undefined ? state.keys : [...state.keys, key], phase }) satisfies State;

const inReady = (state: State, update: (ready: Ready) => Phase | undefined, key?: string) => {
  if (!Phase.guards.ready(state.phase)) {
    return state;
  }

  const phase = update(state.phase);

  return phase === undefined ? state : to(state, phase, key);
};

const quiet = (ready: Ready) =>
  Lock.guards.free(ready.lock) && !Ship.guards.pushing(ready.ship) && !ready.recovering;

const opened = (repo: string, branch: string, head: string, pr: Ready["pr"]) =>
  Phase.cases.ready.make({ repo, branch, head, pr, lock: free, ship: idle, recovering: false });

export const fold: (state: State, event: Event) => State = (state, event) => {
  const phase = state.phase;

  return Event.match(event, {
    created: (created) =>
      Phase.guards.new(phase)
        ? to(
            state,
            Phase.cases.cloning.make({ repo: created.repo, branch: created.branch, attempt: 1 }),
            created.key,
          )
        : state,
    cloned: (cloned) =>
      Phase.guards.cloning(phase)
        ? to(state, opened(phase.repo, phase.branch, cloned.head, undefined))
        : state,
    clone_failed: (failed) =>
      Phase.guards.cloning(phase)
        ? to(
            state,
            Phase.cases.clone_failed.make({
              repo: phase.repo,
              branch: phase.branch,
              attempt: phase.attempt,
              reason: failed.reason,
              retryable: failed.retryable,
            }),
          )
        : state,
    clone_retried: (retried) =>
      Phase.guards.clone_failed(phase) && phase.retryable
        ? to(
            state,
            Phase.cases.cloning.make({
              repo: phase.repo,
              branch: phase.branch,
              attempt: phase.attempt + 1,
            }),
            retried.key,
          )
        : state,
    exec_started: (started) =>
      inReady(state, (ready) =>
        Lock.guards.free(ready.lock)
          ? { ...ready, lock: Lock.cases.exec.make({ exec: started.exec }) }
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
        (ready) =>
          Lock.guards.free(ready.lock) && !Ship.guards.pushing(ready.ship)
            ? { ...ready, lock: Lock.cases.commit.make({ ship: started.key }), ship: idle }
            : undefined,
        started.key,
      ),
    ship_committed: (committed) =>
      inReady(state, (ready) =>
        Lock.guards.commit(ready.lock) && ready.lock.ship === committed.key
          ? {
              ...ready,
              lock: free,
              ship: Ship.cases.pushing.make({ ship: committed.key, head: committed.head }),
            }
          : undefined,
      ),
    ship_opened: (shipped) =>
      inReady(state, (ready) =>
        Ship.guards.pushing(ready.ship) && ready.ship.ship === shipped.key
          ? { ...ready, ship: idle, pr: shipped.pr }
          : undefined,
      ),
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
    pulled: (pulled) =>
      inReady(
        state,
        (ready) =>
          quiet(ready)
            ? Phase.cases.pulled.make({
                repo: ready.repo,
                branch: ready.branch,
                head: ready.head,
                pr: ready.pr,
                pull: pulled.key,
              })
            : undefined,
        pulled.key,
      ),
    reclaimed: (reclaimed) =>
      Phase.guards.pulled(phase)
        ? to(state, opened(phase.repo, phase.branch, phase.head, phase.pr), reclaimed.key)
        : state,
    pushed: (pushed) =>
      Phase.guards.pulled(phase) && phase.pull === pushed.pull
        ? to(state, opened(phase.repo, phase.branch, pushed.head, phase.pr), pushed.key)
        : state,
    woke: (woke) =>
      Phase.guards.cloning(phase)
        ? to(
            state,
            Phase.cases.clone_failed.make({
              repo: phase.repo,
              branch: phase.branch,
              attempt: phase.attempt,
              reason: "interrupted",
              retryable: true,
            }),
          )
        : inReady(state, (ready) =>
            woke.busy || !Lock.guards.free(ready.lock) ? { ...ready, recovering: true } : undefined,
          ),
    recovered: () =>
      inReady(state, (ready) =>
        ready.recovering && Lock.guards.free(ready.lock)
          ? { ...ready, recovering: false }
          : undefined,
      ),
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

  const shippable = (ready: Ready) => {
    if (observed.busy) {
      return refuse("busy");
    }

    return quiet(ready) ? undefined : refuse("locked");
  };

  return Command.match(command, {
    create: (create) => {
      if (Phase.guards.new(phase)) {
        return append(
          Event.cases.created.make({ repo: create.repo, branch: create.branch, key: create.key }),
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
    submit: () => (Phase.guards.ready(phase) ? go : gate(phase)),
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
        ? append(Event.cases.exec_started.make({ exec: exec.exec }))
        : wait;
    },
    ship: (ship) => {
      if (seen(ship.key)) {
        return duplicate;
      }

      if (!Phase.guards.ready(phase)) {
        return gate(phase);
      }

      return shippable(phase) ?? append(Event.cases.ship_started.make({ key: ship.key }));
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

      return shippable(phase) ?? append(Event.cases.pulled.make({ key: pull.key }));
    },
    reclaim: (reclaim) => {
      if (seen(reclaim.key)) {
        return duplicate;
      }

      return Phase.guards.pulled(phase)
        ? append(Event.cases.reclaimed.make({ key: reclaim.key }))
        : refuse("not_pulled");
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

      return phase.pull === push.pull
        ? append(Event.cases.pushed.make({ key: push.key, pull: push.pull, head: push.head }))
        : refuse("stale");
    },
  });
};

const readyView = (ready: Ready, observed: Observed) => {
  if (ready.recovering) {
    return Ui.cases.resuming.make({});
  }

  if (Lock.guards.exec(ready.lock)) {
    return Ui.cases.running_command.make({});
  }

  if (observed.busy) {
    return Ui.cases.running_turn.make({});
  }

  if (Lock.guards.commit(ready.lock) || Ship.guards.pushing(ready.ship)) {
    return Ui.cases.shipping.make({});
  }

  if (observed.failure !== undefined) {
    return Ui.cases.error.make({ cause: "run", detail: observed.failure });
  }

  if (Ship.guards.failed(ready.ship)) {
    return Ui.cases.error.make({ cause: "ship", detail: ready.ship.reason });
  }

  if (ready.pr !== undefined && !observed.dirty) {
    return Ui.cases.pr_open.make({});
  }

  return observed.answered ? Ui.cases.settled.make({}) : Ui.cases.ready.make({});
};

export const view: (state: State, observed: Observed) => Ui = (state, observed) =>
  Phase.match(state.phase, {
    new: () => Ui.cases.new.make({}),
    cloning: () => Ui.cases.cloning.make({}),
    clone_failed: (failed) => Ui.cases.error.make({ cause: "clone", detail: failed.reason }),
    ready: (ready) => readyView(ready, observed),
    pulled: () => Ui.cases.pulled.make({}),
  });

export const invariants: (state: State) => ReadonlyArray<string> = (state) => [
  ...(new Set(state.keys).size === state.keys.length ? [] : ["a command key was applied twice"]),
  ...(Phase.guards.ready(state.phase) &&
  Lock.guards.commit(state.phase.lock) &&
  Ship.guards.pushing(state.phase.ship)
    ? ["a commit holds the lock while another ship pushes"]
    : []),
];
