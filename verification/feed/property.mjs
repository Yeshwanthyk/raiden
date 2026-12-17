import { log as report } from "node:console";
import assert from "node:assert/strict";
import { testAsync } from "@hegeldev/hegel";
import { arrays, integers, booleans } from "@hegeldev/hegel/generators";
import { fixture, request } from "./storage.mjs";

const actions = [
  "done",
  "restore",
  "apply",
  "save",
  "later",
  "noise",
  "useful",
  "restart",
  "bad",
  "stale",
  "apply",
];

const cases = Number(process.env.CASES ?? 500);
let steps = 0;
let attempts = 0;

await testAsync(
  async (tc) => {
    const seq = tc.draw(
      arrays(integers({ minValue: 0, maxValue: actions.length - 1 }), {
        minSize: 1,
        maxSize: 40,
      }),
    );

    const uncertain = tc.draw(booleans());
    const env = fixture();
    const invoke = env.host.invoke;
    env.host.invoke = async (...args) => {
      const result = await invoke(...args);

      if (uncertain && args[2] === "send") {
        throw new Error("Lost receipt");
      }

      return result;
    };

    try {
      let { feed } = env;
      let status = "open";
      let version = 1;
      let draft = "Original";
      let later = false;
      let sent = false;

      for (const n of seq) {
        steps++;
        const op = actions[n];

        if (op === "restart") {
          feed = env.open();
          continue;
        }

        const call = {
          id: "card",
          version,
          action: op,
          draft: "new " + version,
          args: '{"to":"test"}',
          until: Date.now() + 60_000,
        };

        if (op === "stale") {
          call.action = "apply";
          call.version--;
        }

        const response = await feed.review(request(JSON.stringify(call)));

        const valid =
          op === "restore"
            ? ["open", "done"].includes(status)
            : status === "open" && !["bad", "stale"].includes(op) && !(op === "apply" && later);

        assert.equal(response.status, valid ? 200 : 409);

        if (valid) {
          version++;

          if (op === "restore") {
            status = "open";
            later = false;
          }

          if (op === "done") {
            status = "done";
          }

          if (op === "later") {
            later = true;
          }

          if (op === "save") {
            draft = call.draft;
          }

          if (op === "apply") {
            attempts++;
            sent = true;
            status = uncertain ? "unknown" : "applied";
            version++;
            assert.deepEqual(env.writes, [{ to: "test", body: draft }]);
          }
        }

        const [card] = feed.view().cards;
        assert.deepEqual(
          [card.status, card.version, card.draft, env.writes.length],
          [status, version, draft, Number(sent)],
        );
      }
    } finally {
      env.close();
    }
  },
  { testCases: cases, seed: 48_397 },
);

assert(attempts > 0);

report({ cases, steps, attempts });

for (const point of ["read", "sync", "send"]) {
  const env = fixture();

  try {
    const approve = () => env.open().review(request('{"action":"apply","version":1,"id":"card"}'));
    let allowed = true;
    let interrupted;
    env.host.active = () => allowed;
    const invoke = env.host.invoke;
    env.host.invoke = async (...args) => {
      const result = await invoke(...args);

      if (args[2] === point) {
        if (point === "read") {
          allowed = false;
        } else {
          interrupted = [env.open().view().cards[0].status, (await approve()).status];
          throw new Error("No acknowledgement");
        }
      }

      return result;
    };

    env.storage.sync = async () => {
      if (point === "sync") {
        allowed = false;
      }
    };

    await approve();
    assert.equal(env.writes.length, point === "send" ? 1 : 0);

    if (point === "send") {
      assert.deepEqual(interrupted, ["unknown", 409]);
    }

    assert.equal((await approve()).status, 409);
  } finally {
    env.close();
  }
}

const snooze = fixture();

try {
  const until = Date.now() + 60_000;
  const body = JSON.stringify({ id: "card", version: 1, action: "later", until });
  assert.equal((await snooze.feed.review(request(body))).status, 200);
  snooze.post("new", "watch");
  const recovered = snooze.open();
  assert.equal(recovered.next(), until);
  const [latest, old] = recovered.view().cards;
  assert.deepEqual([latest.id, latest.until, old.status], ["new", until, "stale"]);
  let signals = 0;
  snooze.host.changed = () => {
    signals++;
  };

  recovered.wake(until - 1);
  assert.equal(signals, 0);
  recovered.wake(until);
  snooze.open().wake(until + 1);
  assert.equal(signals, 1);
  assert.equal(recovered.next(), Infinity);
} finally {
  snooze.close();
}

for (const event of ["save", "done", "retire", "delete", "replace"]) {
  const env = fixture();

  try {
    const invoke = env.host.invoke;
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    env.host.invoke = async (...args) => {
      started.resolve();
      await resume.promise;

      return invoke(...args);
    };

    const approval = env.feed.review(request('{"id":"card","version":1,"action":"apply"}'));
    await started.promise;

    if (event === "replace") {
      env.post("new", "watch");
    } else if (event === "delete" || event === "retire") {
      env.feed.retire("watch", event === "delete");
    } else {
      const edit = JSON.stringify({
        id: "card",
        version: 1,
        action: event,
        draft: "other",
        args: "{}",
      });

      assert.equal((await env.feed.review(request(edit))).status, 200);
    }

    resume.resolve();
    assert.equal((await approval).status, 409);
    assert.equal(env.writes.length, 0);
  } finally {
    env.close();
  }
}

const bench = fixture();

try {
  for (let i = 0; i < 640; i++) {
    bench.post("card" + i, "rule" + (i % 32), "s".repeat(48_000));
  }

  const samples = [];
  let bytes;

  for (let i = 0; i < 120; i++) {
    const start = performance.now();
    const view = bench.feed.view();
    bytes = Buffer.byteLength(JSON.stringify(view));

    if (i >= 20) {
      samples.push(performance.now() - start);
    }

    assert.equal(view.cards.length, 100);
    assert.equal(view.cards.filter((card) => card.status === "open").length, 33);
  }

  samples.sort((a, b) => a - b);
  report("SQLite in memory, 641 rows, 100-card view plus JSON, milliseconds", {
    bytes,
    p50: samples[49],
    p95: samples[94],
  });
} finally {
  bench.close();
}
