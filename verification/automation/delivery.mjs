import { Schema } from "effect";
import { inspect } from "node:util";
import assert from "node:assert/strict";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { setTimeout } from "node:timers";
import { pathToFileURL } from "node:url";
import { testAsync } from "@hegeldev/hegel";
import { arrays, booleans, integers } from "@hegeldev/hegel/generators";

const root = pathToFileURL(process.argv[2] + "/");

register(new URL("formal/feed/hook.mjs", root));

const { storageOf } = await import(new URL("formal/feed/storage.mjs", root));
const { openAutomations } = await import(new URL("src/home/automations.ts", root));
const { openFeed } = await import(new URL("src/home/feed.ts", root));
const { Ui } = await import(new URL("src/session/state.ts", root));

const target = "thread";
const source = { server: "fixture", read: "read", revision: "v1", args: "{}" };
const eventName = "fixture.changed";
const origin = "https://fixture.invalid";
const epoch = Date.parse("2026-12-18T00:00:00Z");
const minute = 60_000;
const done = () => {};
let counts;
const count = (key) => (counts[key] = (counts[key] ?? 0) + 1);

const accept = async () => "accept";
const acceptedReply = async () => "accepted";

const withHome = async (check) => {
  const db = new DatabaseSync(":memory:");
  const realNow = Date.now;
  let now = epoch;
  Date.now = () => now;
  const tasks = [];
  const attempts = [];
  const unexpected = [];
  const accepted = new Set();
  const lookups = [];
  let snapshot = 0;
  let available = true;
  let truncated = false;
  let reads = 0;
  let polls = 0;
  let admission = accept;
  let acknowledge = acceptedReply;

  const forbidden = (kind) => () => {
    unexpected.push(kind);
    throw new Error(`unexpected ${kind}`);
  };

  const storage = storageOf(db, async () => {});

  const feed = openFeed(storage, {
    tools: () => [{ ...source, name: source.read, readable: true }],
    invoke: async () => {
      reads++;

      return available
        ? { ok: true, text: JSON.stringify({ snapshot }) }
        : { ok: false, reason: "offline" };
    },
    active: () => true,
    changed: done,
  });

  const row = { id: target, kind: "session", parent: null, ui: Ui.cases.ready.make({}) };

  const host = {
    feed,
    row: (id) => (id === target ? row : undefined),
    resting: () => false,
    models: () => ({}),
    events: {
      subscribe: async () => ({ id: "fixture-subscription", refreshBefore: null }),
      unsubscribe: async () => {},
      poll: async (_rule, _cursor, pin) => {
        polls++;
        pin?.("fixture-digest");

        return {
          events: [],
          cursor: "poll-" + polls,
          truncated,
          hasMore: false,
        };
      },
    },
    receiver: { prepare: () => "fixture-secret", bind: done, drop: done },
    startTask: forbidden("task"),
    evaluate: forbidden("model"),
    post: (_target, _call, brief) => {
      if (brief.tone !== "risk") {
        unexpected.push("notification");
      }

      return true;
    },
    changed: done,
    later: (work) => tasks.push(work),
    lookup: async (_rule, operation) => {
      const result = accepted.has(operation) ? "accepted" : "absent";
      lookups.push({ operation, result });

      return result;
    },
    follow: async (rule, operation) => {
      attempts.push(operation);

      if (accepted.has(operation)) {
        return "accepted";
      }

      const step = await admission();

      if (!scheduler.currentFollow(target, rule.id, rule.revision, operation, rule.prompt)) {
        return "invalid";
      }

      if (step === "busy") {
        return "busy";
      }

      accepted.add(operation);

      if (step === "lost") {
        throw new Error("lost acknowledgement after acceptance");
      }

      return acknowledge();
    },
  };

  let scheduler = openAutomations(storage, host);

  const command = async (args, key = null) => {
    const result = await scheduler.command(null, args, key, origin);
    assert.ok(!("error" in result), result.error);

    return result;
  };

  const drain = () => Promise.all(tasks.splice(0));

  try {
    await check({
      command,
      inspect: async (id) => (await command({ action: "inspect", id })).entries[0],
      tick: (at = now) => {
        assert.ok(at >= now, "fake clock must be monotonic");
        now = at;
        scheduler.tick(now);

        return drain();
      },
      next: () => scheduler.next(),
      reopen: () => {
        scheduler = openAutomations(storage, host);
      },
      publish: (rule, id, revision = rule.revision) =>
        scheduler.signal(rule.id, revision, { kind: "event", name: eventName, id }),
      setAvailable: (value) => {
        available = value;
      },
      setTruncated: (value) => {
        truncated = value;
      },
      budget: () => db.prepare("SELECT count(*) AS n FROM automation_calls").get().n,
      reads: () => reads,
      polls: () => polls,
      setSnapshot: (n) => {
        snapshot = n;
      },
      setAdmission: (fn) => {
        admission = fn;
      },
      setAcknowledgement: (fn) => {
        acknowledge = fn;
      },
      attempts,
      accepted,
      lookups,
    });
    assert.deepEqual(unexpected, [], "resume scenarios must not dispatch other outcomes");
  } finally {
    try {
      await drain();
    } finally {
      Date.now = realNow;
      db.close();
    }
  }
};

const setup = async (home, settings) => {
  const request = {
    action: "create",
    target,
    name: "Follow-up",
    prompt: "Check",
    then: "resume",
    ...settings,
  };

  const {
    entries: [{ rule }],
  } = await home.command(request, "create");

  return { rule, request };
};

const assertReplay = async (home, request, id) => {
  const replay = await home.command(request, "create");
  assert.equal(replay.replay, true);
  assert.deepEqual(
    replay.entries.map(({ rule }) => rule.id),
    [id],
  );
  assert.equal((await home.command({ action: "list" })).entries.length, 1);
};

const nextAfter = (home, now) => {
  const next = home.next();
  assert.ok(next > now, `expected a durable future wake after ${now}, got ${next}`);

  return next;
};

const holdDuringTick = async (home, at, install, reply, test) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  install(async () => {
    entered.resolve(true);

    return release.promise;
  });
  const running = home.tick(at);

  try {
    assert.equal(
      await Promise.race([entered.promise, running.then(() => false)]),
      true,
      "the tick must reach the held RPC stage",
    );
    await test();
  } finally {
    release.resolve(reply);
    await running;
  }
};

const deadline = (schedule) =>
  withHome(async (home) => {
    const { minutes, late, busy, reopen, ending } = schedule;
    const { rule, request } = await setup(home, { when: { afterMinutes: minutes } });
    const due = epoch + minutes * minute;
    assert.equal(rule.next, due);
    await home.tick(due - 1);
    assert.deepEqual(home.attempts, []);
    await assertReplay(home, request, rule.id);
    assert.equal(home.next(), due, "replay must not recompute the relative deadline");

    let now = due + late;
    home.setAdmission(async () => "busy");

    for (let i = 0; i < busy.length; i++) {
      await home.tick(now);
      assert.equal(home.attempts.length, i + 1);
      assert.equal(home.accepted.size, 0);
      assert.equal((await home.inspect(rule.id)).last.status, "skipped");
      assert.equal((await home.inspect(rule.id)).rule.revision, rule.revision);

      if (busy[i]) {
        home.reopen();
      }

      const retry = nextAfter(home, now);
      await home.tick(retry - 1);
      assert.equal(home.attempts.length, i + 1, "must not attempt before retry is due");
      now = retry;
      assert.equal(home.budget(), 0, "Busy admission must not reserve budget.");
      count("busy");
    }

    if (ending === 0) {
      await home.command({ action: "cancel", id: rule.id, revision: rule.revision }, "cancel");
      assert.equal(home.attempts.length, busy.length);
      assert.equal(home.accepted.size, 0);
      count("cancelQueued");
    } else if (ending === 1) {
      await holdDuringTick(home, now, home.setAdmission, "accept", async () => {
        await home.command({ action: "cancel", id: rule.id, revision: rule.revision }, "cancel");
      });
      assert.equal(home.accepted.size, 0);
      assert.equal((await home.inspect(rule.id)).last.status, "cancelled");
      count("cancelInFlight");
    } else if (ending === 2) {
      home.setAdmission(async () => "lost");
      await home.tick(now);
      assert.equal(home.accepted.size, 1, "fault must lose the reply after acceptance");
      assert.equal((await home.inspect(rule.id)).last.status, "failed");

      if (reopen) {
        home.reopen();
      }

      home.setAdmission(async () => "accept");
      await home.tick(nextAfter(home, now));
      assert.equal(home.attempts.length, busy.length + 1);
      assert.equal(home.accepted.size, 1, "retry must not start another Session turn");
      assert.ok(
        home.lookups.some(({ result }) => result === "accepted"),
        "retry must reconcile through the durable Session lookup",
      );
      assert.equal((await home.inspect(rule.id)).last.status, "completed");
      count("lostAck");
    } else {
      home.setAdmission(async () => "accept");
      await holdDuringTick(home, now, home.setAcknowledgement, "accepted", async () => {
        assert.equal(home.accepted.size, 1, "first admission must precede lease expiry");

        if (reopen) {
          home.reopen();
        }

        home.setAcknowledgement(async () => "accepted");
        await home.tick(nextAfter(home, now));
      });
      const { runs } = await home.command({ action: "inspect", id: rule.id });
      assert.deepEqual(
        runs.slice(0, 2).map((run) => run.status),
        ["completed", "unknown"],
        "late acknowledgement must not overwrite the expired receipt",
      );
      assert.equal(home.attempts.length, busy.length + 1);
      assert.equal(home.accepted.size, 1);
      assert.ok(
        home.lookups.some(({ result }) => result === "accepted"),
        "claim expiry must reconcile through the durable Session lookup",
      );
      count("expiredClaim");
    }

    assert.equal(new Set(home.attempts).size, 1, "one deadline has one operation ID");
    assert.equal((await home.inspect(rule.id)).rule.ended, true);
    assert.equal(home.next(), undefined);
    const attempts = home.attempts.length;
    home.reopen();
    await assertReplay(home, request, rule.id);
    await home.tick(now + 20 * minute);
    assert.equal(
      home.attempts.length,
      attempts,
      "terminal deadline cannot dispatch on restart or replay",
    );
  });

const events = (schedule) =>
  withHome(async (home) => {
    const { batches, reopen, reverse } = schedule;

    const { rule } = await setup(home, {
      when: { event: { name: eventName, args: "{}", delivery: "webhook" } },
      feed: source,
    });

    await home.tick();
    assert.deepEqual(home.attempts, []);
    assert.equal((await home.inspect(rule.id)).last.status, "quiet");
    assert.equal(home.publish(rule, "stale", rule.revision + 1), false);

    const [first, second] = reverse ? ["z:2", "a:1"] : ["a:1", "z:2"];
    home.setSnapshot(1);

    for (let i = 0; i < batches[0]; i++) {
      assert.equal(home.publish(rule, first), true);
    }

    await holdDuringTick(home, epoch, home.setAdmission, "accept", async () => {
      assert.equal(home.attempts.length, 1);
      home.setSnapshot(2);

      for (let i = 0; i < batches[1]; i++) {
        assert.equal(home.publish(rule, second), true);
        assert.equal(home.publish(rule, first), true);
      }

      if (reopen) {
        home.reopen();
      }
    });
    assert.equal(home.accepted.size, 1);
    assert.equal(home.next(), epoch, "second arrival was not part of the first claim");
    home.setAdmission(async () => "accept");
    await home.tick();
    assert.equal(home.accepted.size, 2, "event arriving after the first read must survive");
    assert.equal(home.attempts.length, 2);
    const next = nextAfter(home, epoch);

    home.reopen();

    for (let i = 0; i < batches[2]; i++) {
      assert.equal(home.publish(rule, first), true);
      assert.equal(home.publish(rule, second), true);
    }

    assert.equal(home.next(), next, "handled IDs must not rearm a tick after replay");
    await home.tick();
    await home.tick(next);
    assert.equal(home.attempts.length, 2, "replays and unchanged source must not start a turn");
    await home.command({ action: "cancel", id: rule.id, revision: rule.revision }, "cancel");
    assert.equal(home.publish(rule, "new"), false, "cancelled generation must not accept delivery");
    assert.equal(home.next(), undefined);
    count("events");
    counts.eventSignals = (counts.eventSignals ?? 0) + batches[0] + 2 * (batches[1] + batches[2]);
  });

const recovery = ({ reopen, index }) =>
  withHome(async (home) => {
    const { rule } = await setup(home, {
      when: { event: { name: eventName, args: "{}", delivery: "webhook" } },
      feed: source,
    });

    await home.tick();
    home.setSnapshot(index);
    assert.equal(home.publish(rule, "pending"), true);
    home.setAvailable(false);

    for (let i = 0; i < 3; i++) {
      if (reopen[i]) {
        home.reopen();
      }

      await home.tick(home.next());
      assert.equal(home.accepted.size, 0);
      assert.equal(home.budget(), 0);
    }

    assert.equal(home.next(), undefined);
    home.reopen();
    home.setAvailable(true);
    assert.equal(home.publish(rule, "stale"), false);

    const result = await home.command(
      { action: "resume", id: rule.id, revision: rule.revision },
      "restore",
    );

    const resumed = result.entries[0].rule;
    assert.equal(home.publish(rule, "stale"), false);
    await home.tick(home.next());
    assert.equal(home.accepted.size, 1, "Auto-pause must retain an acknowledged source change.");
    const next = home.next();
    assert.equal(home.publish(resumed, "pending"), true);
    assert.equal(home.next(), next, "A retained event must not rearm the watch.");
    assert.equal(home.budget(), 1);
    count("recovered");
  });

const eventRule = (delivery) => ({
  when: { event: { name: eventName, args: "{}", delivery } },
  feed: source,
});

const ledger = ({ later, lost, reopen }) =>
  withHome(async (home) => {
    const { rule } = await setup(home, eventRule("webhook"));

    await home.tick();
    assert.equal(home.reads(), 1);
    home.setSnapshot(1);
    assert.equal(home.publish(rule, "a"), true);
    home.setAdmission(async () => (lost ? "lost" : "accept"));
    await home.tick();
    assert.equal(home.accepted.size, 1, "the Session ledger records the admission");
    assert.equal(home.attempts.length, 1);
    assert.equal((await home.inspect(rule.id)).last.status, lost ? "failed" : "completed");

    const first = home.attempts[0];
    home.setSnapshot(later);
    assert.equal(home.publish(rule, "b"), true);

    if (reopen[0]) {
      home.reopen();
    }

    home.setAdmission(accept);

    for (let i = 0; i < (lost ? 2 : 1); i++) {
      if (i === 1 && reopen[1]) {
        home.reopen();
      }

      const at = home.next();
      assert.ok(at !== undefined, "recovery and the second decision must stay scheduled");
      await home.tick(at);
    }

    assert.equal(home.accepted.size, later === 1 ? 1 : 2);
    assert.equal(home.attempts.length, later === 1 ? 1 : 2);
    assert.equal(new Set(home.attempts).size, home.attempts.length);
    assert.equal((await home.inspect(rule.id)).last.status, later === 1 ? "quiet" : "completed");

    if (lost) {
      assert.ok(
        home.lookups.some(({ operation, result }) => operation === first && result === "accepted"),
        "recovery must consult the independent Session ledger before another send",
      );
    } else {
      assert.deepEqual(home.lookups, []);
    }

    home.reopen();
    const rest = home.next();

    if (rest !== undefined) {
      await home.tick(rest);
    }

    assert.equal(home.accepted.size, later === 1 ? 1 : 2, "quiet wake must not resend");
    assert.equal(home.attempts.length, later === 1 ? 1 : 2);
    count("ledger");

    if (lost) {
      count("lostAck");
    }

    if (reopen[0] || reopen[1]) {
      count("reopen");
    }
  });

const pause = ({ reopen }) =>
  withHome(async (home) => {
    const { rule } = await setup(home, eventRule("webhook"));

    await home.tick();
    home.setSnapshot(1);
    assert.equal(home.publish(rule, "a"), true);

    if (reopen[0]) {
      home.reopen();
    }

    const paused = (
      await home.command({ action: "pause", id: rule.id, revision: rule.revision }, "pause")
    ).entries[0].rule;

    assert.equal(paused.next, null);
    assert.equal(paused.coverage, "Paused");
    assert.equal(home.next(), undefined);
    assert.equal(home.accepted.size, 0);

    if (reopen[1]) {
      home.reopen();
    }

    const resumed = (
      await home.command({ action: "resume", id: paused.id, revision: paused.revision }, "resume")
    ).entries[0].rule;

    assert.notEqual(resumed.next, null);

    if (reopen[2]) {
      home.reopen();
    }

    for (let i = 0; i < 3 && home.accepted.size === 0; i++) {
      const at = home.next();
      assert.ok(at !== undefined, "resume must retain the pending signal");
      await home.tick(at);
    }

    assert.equal(home.accepted.size, 1, "manual pause holds the accepted signal for resume");
    assert.equal(home.attempts.length, 1);
    assert.equal((await home.inspect(rule.id)).last.status, "completed");
    assert.equal(
      (await home.inspect(rule.id)).rule.coverage,
      "Delivery gap · checking current state only",
    );
    count("pause");

    if (reopen.some(Boolean)) {
      count("reopen");
    }
  });

const gap = ({ changed, reopen }) =>
  withHome(async (home) => {
    const { rule } = await setup(home, eventRule("poll"));

    await home.tick();
    assert.equal(home.reads(), 1);
    assert.equal(home.polls(), 1);
    assert.equal(home.accepted.size, 0);
    assert.equal((await home.inspect(rule.id)).last.status, "quiet");
    const due = home.next();
    assert.ok(due !== undefined && due > epoch, "polling arms a durable source wake");

    if (reopen[0]) {
      home.reopen();
    }

    home.setSnapshot(changed ? 1 : 0);
    home.setTruncated(true);
    await home.tick(due);

    for (let i = 0; i < 4 && home.reads() < 2; i++) {
      const at = home.next();
      assert.ok(at !== undefined, "an empty truncated poll must retain repair work");
      await home.tick(at);
    }

    assert.equal(home.polls(), 2);
    assert.equal(home.reads(), 2, "a delivery gap rereads current source state");
    assert.equal(home.accepted.size, changed ? 1 : 0);
    assert.equal(home.attempts.length, changed ? 1 : 0);
    assert.equal((await home.inspect(rule.id)).last.status, changed ? "completed" : "quiet");
    assert.equal(
      (await home.inspect(rule.id)).rule.coverage,
      "Delivery gap · checking current state only",
    );

    if (reopen[1]) {
      home.reopen();
    }

    home.setTruncated(false);
    const reads = home.reads();

    for (let i = 0; i < 2; i++) {
      const at = home.next();

      if (at === undefined) {
        break;
      }

      await home.tick(at);
    }

    assert.equal(home.reads(), reads, "ordinary empty polls do not reread the source");
    assert.equal(home.accepted.size, changed ? 1 : 0);
    assert.equal(home.attempts.length, changed ? 1 : 0);
    count("gap");

    if (changed) {
      count("gapDelivered");
    }

    if (reopen[0] || reopen[1]) {
      count("reopen");
    }
  });

const int = (minValue, maxValue) => integers({ minValue, maxValue });
const cases = Number(process.env.CASES ?? 150);

const suites = {
  recovery: {
    run: recovery,
    seed: 181_265,
    draw: (tc) => ({
      reopen: tc.draw(arrays(booleans(), { minSize: 3, maxSize: 3 })),
      index: tc.draw(int(1, 999)),
    }),
  },
  deadline: {
    run: deadline,
    seed: 181_263,
    draw: (tc) => ({
      minutes: tc.draw(int(1, 10)),
      late: tc.draw(int(0, 300_000)),
      busy: tc.draw(arrays(booleans(), { minSize: 1, maxSize: 3 })),
      reopen: tc.draw(booleans()),
      ending: tc.draw(int(0, 3)),
    }),
  },
  events: {
    run: events,
    seed: 181_264,
    draw: (tc) => ({
      batches: tc.draw(arrays(int(1, 5), { minSize: 3, maxSize: 3 })),
      reopen: tc.draw(booleans()),
      reverse: tc.draw(booleans()),
    }),
  },
  ledger: {
    run: ledger,
    seed: 181_266,
    draw: (tc) => ({
      later: tc.draw(int(0, 2)),
      lost: tc.draw(booleans()),
      reopen: tc.draw(arrays(booleans(), { minSize: 2, maxSize: 2 })),
    }),
  },
  pause: {
    run: pause,
    seed: 181_268,
    draw: (tc) => ({
      reopen: tc.draw(arrays(booleans(), { minSize: 3, maxSize: 3 })),
    }),
  },
  gap: {
    run: gap,
    seed: 181_267,
    draw: (tc) => ({
      changed: tc.draw(booleans()),
      reopen: tc.draw(arrays(booleans(), { minSize: 2, maxSize: 2 })),
    }),
  },
};

const selected = process.env.SUITE ?? "all";
const replay = process.env.REPLAY;

assert.ok(Number.isInteger(cases) && cases >= 1 && cases <= 500, "CASES must be 1–500 per suite");

assert.ok(selected === "all" || Object.hasOwn(suites, selected), "unknown SUITE");

assert.ok(!replay || selected !== "all", "REPLAY requires one SUITE");

setTimeout(() => {
  process.stderr.write("Campaign exceeded 90s\n");
  process.exit(1);
}, 90_000).unref();

for (const [name, { run, seed, draw }] of Object.entries(suites)) {
  if (selected !== "all" && selected !== name) {
    continue;
  }

  const check = async (schedule) => {
    try {
      await run(schedule);
    } catch (error) {
      throw new Error(`SUITE=${name} REPLAY='${JSON.stringify(schedule)}'`, { cause: error });
    }
  };

  counts = Object.create(null);

  try {
    if (replay) {
      await check(
        Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(
          replay,
        ),
      );
    } else {
      await testAsync(async (tc) => check(draw(tc)), { testCases: cases, seed });
    }

    process.stdout.write(
      inspect({ suite: name, seed, cases: replay ? 1 : cases, counts: { ...counts } }) + "\n",
    );
  } catch (error) {
    process.stderr.write(inspect(error) + "\n");
    process.exitCode = 1;
  }
}
