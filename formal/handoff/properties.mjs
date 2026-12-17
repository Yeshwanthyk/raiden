import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, testAsync, Database } from "@hegeldev/hegel";
import { integers, arrays, sampledFrom, booleans } from "@hegeldev/hegel/generators";
import production from "./boundary.cjs";

const { openChecks, boundedScript, openReports, openAssignments, terminal, permitted, verdict } =
  production;

const config = { seed: 20_261_217, testCases: 1000, database: Database.disabled };
const integer = integers({ minValue: 0, maxValue: 255 });
const domain = new Set();
let count = 0;
const db = new DatabaseSync(":memory:");

const sql = {
  exec(query, ...args) {
    const rows = db.prepare(query).all(...args);

    return { toArray: () => rows, one: () => rows[0] };
  },
};

test((tc) => {
  const actions = tc.draw(arrays(integer, { minSize: 1, maxSize: 40 }));
  const kv = new Map();

  const assignments = openAssignments({
    kv: { get: (key) => kv.get(key), put: (key, value) => kv.set(key, value) },
  });

  const store = openReports(sql);
  db.exec("DELETE FROM reports; DELETE FROM answers");
  const frozen = new Map();
  const queued = new Map();
  const received = new Set();
  let batch;

  for (const byte of actions) {
    const key = String(byte % 5);
    const op = Math.floor(byte / 5) % 6;
    domain.add(op);
    count += 1;

    if (op === 0 || op === 1) {
      const sent = {
        recipient: "child",
        text: String(byte),
        files: [],
        assignment: { objective: String(byte), originals: [] },
      };

      if (!frozen.has(key)) {
        frozen.set(key, sent);
      }

      assert.deepEqual(assignments.freeze(key, sent), frozen.get(key));
      assert.deepEqual(assignments.outgoing(key), frozen.get(key));
    } else if (op === 2) {
      const result = { status: "failed", summary: key, reason: "blocked" };
      store.state(key, result, [key], byte);

      if (!received.has(key)) {
        queued.set(key, result);
      }
    } else if (op === 3 || op === 4) {
      const replay = op === 4 ? openReports(sql) : store;
      const delivery = replay.batch();

      if (batch !== undefined) {
        assert.deepEqual(delivery, batch);
      } else {
        assert.deepEqual(delivery?.reports ?? [], Array.from(queued.values()));
      }

      if (delivery !== undefined) {
        assert.deepEqual(
          delivery.sequences.map((seq) => replay.find(seq)),
          delivery.reports,
        );
      }

      batch = delivery;
    } else if (batch !== undefined) {
      for (const result of batch.reports) {
        assert(!received.has(result.summary));
        received.add(result.summary);
        queued.delete(result.summary);
      }

      store.ack(batch.id);
      store.ack(batch.id);
      assert.deepEqual(
        batch.sequences.map((seq) => openReports(sql).find(seq)),
        batch.reports,
      );
      batch = undefined;
    }

    assert.equal(store.owed(), queued.size > 0);
  }
}, config);

db.close();

assert.equal(domain.size, 6);

const verdicts = new Set();
let decisions = 0;

test((tc) => {
  const actions = tc.draw(arrays(integer, { minSize: 1, maxSize: 32 }));
  const kv = new Map();

  const checks = openChecks({
    kv: { get: (key) => kv.get(key), put: (key, value) => kv.set(key, value) },
  });

  let sequence = 0;
  let operation = 0;
  let rev = 0;
  let receipt;
  let expected = "unverified";

  for (const byte of actions) {
    const event = byte % 8;

    if (event === 0) {
      operation++;
      expected = "unverified";
    } else if (event === 1) {
      rev++;

      if (expected === "passed" || expected === "failed") {
        expected = "stale";
      }
    } else if (event === 2) {
      const key = String(operation);
      checks.begin(key, String(sequence++));

      if (receipt !== undefined) {
        checks.record({ ...receipt, operation: key, call: "late" });
      }

      assert.equal(checks.latest(key), undefined);
      receipt = undefined;
      expected = "unverified";
    } else {
      const exit = event === 3 ? 1 : 0;
      const input = String(rev);

      if (event === 4) {
        rev++;
      }

      receipt = {
        operation: String(operation),
        backend: "runner:x",
        version: 1,
        call: `exec${sequence++}/c1`,
        command: "npm test",
        input,
        output: String(rev),
        exit,
        manifest: "one",
        landed: event === 5 ? "two" : "one",
      };
      checks.begin(receipt.operation, receipt.call);
      checks.record(receipt);
      assert.deepEqual(checks.latest(receipt.operation), receipt);
      expected = event === 3 ? "failed" : event < 6 ? "stale" : "passed";
    }

    const result = verdict(String(operation), "npm test", receipt, String(rev), "runner:x");
    assert.equal(result, expected);
    assert.equal(
      verdict(String(operation), "npm test", receipt, undefined, "runner:x"),
      "unverified",
    );
    assert.equal(
      verdict(String(operation), "pnpm check", receipt, String(rev), "runner:x"),
      "unverified",
    );
    assert.equal(
      verdict(String(operation), "npm test", receipt, String(rev), "cloud"),
      "unverified",
    );
    verdicts.add(result);
    decisions++;
  }
}, config);

assert.equal(verdicts.size, 4);

let admitted = 0;
let rejected = 0;

await testAsync(
  async (tc) => {
    const id = tc.draw(integer);
    const mode = tc.draw(integers({ minValue: 0, maxValue: 4 }));
    const name = tc.draw(sampledFrom(["report", "ask_owner"]));
    const bad = { taskId: id + 1, callId: "other" };
    const good = { taskId: id, callId: "direct" };
    const tools = [[good], [good, bad], [bad, good], [bad], []][mode];
    const api = { ...good, snapshot: async () => ({ tools }) };
    let writes = 0;

    const tool = terminal({
      name,
      execute: async () => {
        writes++;

        return { control: { terminate: true } };
      },
    });

    assert.deepEqual(tool.callers, ["model"]);
    const result = await tool.execute({}, api, {});
    assert.equal(writes, mode === 0 ? 1 : 0);

    if (mode === 0) {
      assert.equal(result.control.terminate, true);
      admitted++;
    } else {
      assert.equal(result.isError, true);
      rejected++;
    }

    const request = tc.draw(integers({ minValue: 1, maxValue: 100_000 }));
    const options = JSON.stringify({ timeout_ms: request, max_output_tokens: request });

    const expected = JSON.stringify({
      timeout_ms: Math.min(request, 5000),
      max_output_tokens: Math.min(request, 4000),
    });

    assert(
      boundedScript(`// @options: ${options}\nreturn 1;`).startsWith(`// @options: ${expected}\n`),
    );
    const local = tc.draw(booleans());
    const nested = tc.draw(booleans());

    const forbidden = tc.draw(
      sampledFrom(["container", "serve", "box_exec", "mcp__remote__write", "unknown"]),
    );

    assert(!permitted(forbidden, nested, local));
    assert(permitted("subagent_snapshot", nested, local));
    assert.equal(permitted("subagent_spawn", nested, local), !nested);
  },
  { ...config, testCases: 500 },
);

assert(admitted > 0 && rejected > 0);

process.stdout.write(
  JSON.stringify({
    outboxAndRetryActions: count,
    decisions,
    verdicts: [...verdicts],
    admitted,
    rejected,
  }) + "\n",
);
