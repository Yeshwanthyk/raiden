import assert from "node:assert/strict";
import { register } from "node:module";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import { openFeed } from "../../src/home/feed.ts";
import type { Finding } from "../../src/home/check.ts";
import type { McpCalled } from "../../src/mcp/client.ts";
import { Automation } from "../../src/protocol/automation.ts";
import type { FeedRequest } from "../../src/protocol/feed.ts";
import { sha256 } from "../../src/core/sha256.ts";
import { FIRST_MODEL, Login } from "../../src/providers/contract.ts";
import { Ui } from "../../src/session/state.ts";
import type { Action, State } from "./feed.types.ts";
import { storageOf } from "./storage.mjs";

register(new URL("./hook.mjs", import.meta.url));

const { openAutomations } = await import("../../src/home/automations.ts");
const ruleOf = Schema.decodeUnknownSync(Schema.fromJsonString(Automation));
const alpha = "alpha source text";
const beta = "beta source text";
const fingerprints = [null, await sha256(alpha), await sha256(beta)];
const draft = "Draft zero";
const revision = "rev1";
const server = "svc";
const target = "target-1";
const id = "rule-1";

const initial: Finding = {
  status: "posted",
  title: "Release failure",
  detail: draft,
  source: "release",
  actual: "fixture/model",
  spend: { tokens: 1, dollars: 0, estimated: true },
};

const rule: Automation = {
  id,
  target,
  revision: 1,
  mode: "feed",
  private: true,
  feed: {
    audience: "subagent",
    server,
    revision,
    read: "read",
    args: '{"a":1}',
    action: { tool: "write", revision, args: '{"a":1}', field: "" },
  },
  name: "Watch releases",
  prompt: "Prepare a card for each change.",
  creator: null,
  editor: null,
  days: "weekly",
  weekday: (new Date().getUTCDay() + 3) % 7,
  time: "00:00",
  zone: "UTC",
  next: Date.now() - 1000,
  failures: 0,
  choice: FIRST_MODEL,
};

const success = (text: string) => ({ ok: true, isError: false, text }) as const;
const unavailable = { ok: false, reason: "unavailable" } as const;
const edit = { action: "save", draft: "Edited draft", args: '{"a":5,"b":7}' } as const;

const signal = <T>() => {
  const ready = Promise.withResolvers<void>();
  const answer = Promise.withResolvers<T>();

  return {
    reached: ready.promise,
    release: answer.resolve,
    wait() {
      ready.resolve();

      return answer.promise;
    },
  };
};

class Watch {
  db = new DatabaseSync(":memory:");
  trace: Array<{ action?: Action; state: Partial<State> }> = [];
  content = alpha;
  pending: State["pending"] = "none";
  pendingVersion = 0;
  phase: State["run"] = "idle";
  checking = false;
  alerts = 0;
  evaluations = 0;
  revoked = false;
  writes: Array<Schema.Json> = [];
  work: Array<Promise<void>> = [];
  read = signal<McpCalled>();
  result = signal<McpCalled>();
  model = signal<Finding>();
  barrier = signal<void>();
  now = Date.now();
  storage = storageOf(this.db, () => this.barrier.wait());
  feed: ReturnType<typeof openFeed> = this.open();
  automations: ReturnType<typeof openAutomations> = this.scheduler();

  constructor() {
    this.db.exec("CREATE TABLE sessions(id TEXT PRIMARY KEY, settled INTEGER DEFAULT 0)");
    this.db
      .prepare("INSERT INTO automations(id,target,due,data,checkpoint) VALUES(?,?,?,?,NULL)")
      .run(id, target, rule.next, JSON.stringify(rule));
    this.trace.push({ state: this.snapshot() });
  }

  open() {
    return openFeed(this.storage, {
      tools: () =>
        (this.revoked ? [] : ["read", "write"]).map((name) => ({
          server,
          name,
          revision,
          description: "",
          inputSchema: {},
          readable: name === "read",
        })),
      invoke: (_rule, _server, name, args, audience) => {
        assert.equal(audience, "subagent");

        if (name === "read") {
          return this.read.wait();
        }

        assert.equal(name, "write");
        this.writes.push(args);

        return this.result.wait();
      },
      active: (key, rev) => this.automations.enabled(key, rev),
      changed: () => {},
    });
  }

  scheduler() {
    return openAutomations(this.storage, {
      feed: this.feed,
      row: (key) =>
        key === target
          ? {
              id: target,
              kind: "session",
              parent: null,
              settled: false,
              repo: "",
              prompt: "",
              ui: Ui.cases.ready.make({}),
              rev: 0,
              title: "",
              updated: 0,
            }
          : undefined,
      crew: () => [],
      resting: () => false,
      desk: () => ({ briefs: [], tracks: [], events: [] }),
      models: () => ({
        chatgpt: Login.cases.signed_out.make({}),
        anthropic: "signed_out",
        claude: "signed_out",
        "opencode-go": "signed_out",
      }),
      githubToken: () => null,
      startTask: async () => assert.fail("unexpected task"),
      stopTask: async () => assert.fail("unexpected stop"),
      evaluate: () => {
        this.evaluations++;

        return this.model.wait();
      },
      post: (_target, _call, brief) => {
        assert.equal(brief.title, "Automation paused after three failures");
        this.alerts++;

        return true;
      },
      changed: () => {},
      later: (work) => {
        this.work.push(work);
      },
    });
  }

  get card() {
    const card = this.feed.view().cards[0];
    assert.ok(card);

    return card;
  }

  snapshot() {
    const record = this.db.prepare("SELECT checkpoint,data FROM automations WHERE id=?").get(id);
    const saved = record && ruleOf(record.data);
    const card = this.feed.view().cards[0];
    const status = card?.status ?? "none";
    const snooze = Boolean(card && card.until > this.now);

    const wake = this.db
      .prepare("SELECT wake FROM feed_cards WHERE id=?")
      .get(card?.id ?? "")?.wake;

    const persisted = this.pending === "sync" || this.pending === "invoke";

    const ui = !saved
      ? "gone"
      : this.checking
        ? "checking"
        : persisted
          ? "sending"
          : status === "none"
            ? "watching"
            : snooze
              ? "snoozed"
              : status;

    return {
      ui,
      status,
      version: card?.version ?? 0,
      cardSource: fingerprints.indexOf(card?.fingerprint ?? null),
      draft: card && card.draft !== draft ? 1 : 0,
      snooze,
      wake: Boolean(wake),
      expired: Boolean(card && card.at + 7 * 86_400_000 <= this.now),
      source: this.content === alpha ? 1 : 2,
      checkpoint: fingerprints.indexOf(
        Schema.decodeUnknownSync(Schema.NullOr(Schema.String))(record?.checkpoint ?? null),
      ),
      pending: this.pending,
      pendingVersion: this.pendingVersion,
      persisted,
      sends: this.writes.length,
      run: this.phase,
      failures: saved?.failures ?? 0,
      paused: saved?.next === null,
    } satisfies Partial<State>;
  }

  emit(action: Action) {
    this.trace.push({ action, state: this.snapshot() });
  }

  save(name: string) {
    writeFileSync(
      process.argv[2] + "/" + name + ".jsonl",
      this.trace.map((line) => JSON.stringify(line)).join("\n") + "\n",
    );
    this.db.close();
  }

  change() {
    this.content = beta;
    this.emit("SourceChange");
  }

  async command(action: "pause" | "delete" | "run") {
    const response = await this.automations.command(
      null,
      { action, id, revision: 1 },
      action + "-1",
    );

    assert.ok(!("error" in response), JSON.stringify(response));
  }

  async start(manual = false) {
    this.read = signal<McpCalled>();
    this.model = signal<Finding>();
    this.now = Math.max(Date.now(), this.now + 1);

    if (manual) {
      await this.command("run");
    } else {
      const due = this.now - 1000;
      this.db
        .prepare("UPDATE automations SET due=?, data=json_set(data,'$.next',?) WHERE id=?")
        .run(due, due, id);
      this.automations.tick(this.now);
    }

    assert.equal(this.work.length, 1);
    await this.read.reached;
    this.phase = manual ? "manualReading" : "reading";
    this.emit(manual ? "StartManual" : "StartScheduled");
  }

  async infer() {
    this.read.release(success(this.content));
    await this.model.reached;
    this.phase = "thinking";
    this.emit("Infer");
  }

  async settle(action: Action) {
    const work = this.work.shift();
    assert.ok(work);
    await work;
    this.phase = "idle";
    this.emit(action);
  }

  async run(status: Finding["status"] = "posted", manual = false) {
    await this.start(manual);
    await this.infer();
    this.model.release({ ...initial, status });
    const transitions = { posted: "Post", quiet: "Retire", failed: "Fail" } as const;
    await this.settle(transitions[status]);
  }

  async skip(failed = false) {
    const before = this.evaluations;
    await this.start();
    this.read.release(failed ? unavailable : success(this.content));
    this.model.release(initial);
    await this.settle(failed ? "Fail" : "Quiet");
    assert.equal(this.evaluations, before, "unexpected inference");
  }

  review(version: number, body: Omit<FeedRequest, "id" | "version">) {
    return this.feed.review(
      new Request("https://raiden.test/api/desk/feed", {
        method: "POST",
        body: JSON.stringify({ id: this.card.id, version, ...body }),
      }),
    );
  }

  async update(version: number, body: Omit<FeedRequest, "id" | "version">, action: Action) {
    const response = await this.review(version, body);
    assert.equal(response.status, 200, await response.text());
    this.checking = false;
    this.emit(action);
  }

  async begin(version = 1) {
    this.read = signal<McpCalled>();
    this.result = signal<McpCalled>();
    this.barrier = signal<void>();
    const response = this.review(version, { action: "apply" });
    await this.read.reached;
    this.pending = "recheck";
    this.checking = true;
    this.pendingVersion = version;
    this.emit("ApplyStart");

    return { response };
  }

  async attempt(read = this.read) {
    read.release(success(this.content));
    await this.barrier.reached;
    this.checking = false;
    this.pending = "sync";
    assert.equal(this.card.status, "unknown");
    this.emit("Attempt");
  }

  async send(result: McpCalled = success("ok")) {
    this.barrier.release();
    await this.result.reached;
    this.pending = "invoke";
    this.emit("Dispatch");
    this.result.release(result);
  }

  finish(action: Action) {
    this.pending = "none";
    this.pendingVersion = 0;
    this.checking = false;
    this.emit(action);
  }

  restart(action: "RestartSend" | "RestartCheck") {
    this.feed = this.open();
    this.automations = this.scheduler();
    this.finish(action);
  }

  async apply(version = 1) {
    const { response } = await this.begin(version);
    await this.attempt();
    await this.send();
    assert.equal((await response).status, 200);
    this.finish("Applied");
    assert.equal(this.card.status, "applied");
    assert.deepEqual(this.writes, [version === 1 ? { a: 1 } : { a: 5, b: 7 }]);
  }
}

const ready = async () => {
  const s = new Watch();
  await s.run();

  return s;
};

{
  const s = await ready();
  await s.skip();
  s.change();
  await s.run("quiet");
  await s.skip();
  assert.equal(s.card.status, "stale");
  s.save("watch");
}

{
  const s = await ready();
  const old = s.card.id;
  s.db.prepare("UPDATE feed_cards SET data=json_set(data,'$.at',0) WHERE id=?").run(old);
  s.emit("Age");
  assert.equal((await s.review(1, { action: "apply" })).status, 409);
  await s.skip();
  await s.run("posted", true);
  assert.notEqual(s.card.id, old);
  assert.equal(s.feed.view().cards.find((card) => card.id === old)?.status, "stale");
  assert.equal(s.evaluations, 2);
  s.save("refresh");
}

{
  const s = await ready();
  await s.update(1, edit, "SaveEdit");
  const until = Date.now() + 3_600_000;
  await s.update(2, { action: "later", until }, "Snooze");
  assert.equal((await s.review(3, { action: "apply" })).status, 409);
  s.now = until;
  s.feed.wake(until);
  assert.equal(s.snapshot().wake, false);
  s.emit("Alarm");
  await s.update(3, { action: "restore" }, "Restore");
  await s.update(4, { action: "done" }, "DoneCard");
  await s.update(5, { action: "restore" }, "Restore");
  assert.equal((await s.review(1, edit)).status, 409);
  assert.equal(s.card.version, 6);
  s.save("review");
}

{
  const s = await ready();
  s.change();
  const { response } = await s.begin();
  s.barrier.release();
  s.result.release(success("unexpected"));
  s.read.release(success(s.content));
  assert.equal((await response).status, 200);
  s.finish("StaleApply");
  assert.equal(s.card.status, "stale");
  assert.equal(s.writes.length, 0);
  s.save("stale");
}

{
  const s = await ready();
  const { response } = await s.begin();
  s.read.release(unavailable);
  assert.equal((await response).status, 409);
  s.finish("RejectRecheck");
  await s.apply();
  s.save("recheckfail");
}

{
  const s = await ready();
  await s.update(1, edit, "SaveEdit");
  const first = await s.begin(2);
  const primary = s.read;
  s.read = signal<McpCalled>();
  const second = s.review(2, { action: "apply" });
  await s.read.reached;
  await s.attempt(primary);
  s.read.release(success(s.content));
  assert.equal((await second).status, 409);
  await s.send();
  assert.equal((await first.response).status, 200);
  s.finish("Applied");
  assert.equal((await s.review(2, { action: "apply" })).status, 409);
  assert.equal((await s.review(4, { action: "apply" })).status, 409);
  assert.equal((await s.review(4, { action: "restore" })).status, 409);
  assert.deepEqual(s.writes, [{ a: 5, b: 7 }]);
  s.save("apply");
}

{
  const s = await ready();
  await s.begin();
  await s.attempt();
  s.restart("RestartSend");
  assert.equal(s.card.status, "unknown");
  assert.equal((await s.review(2, { action: "apply" })).status, 409);
  assert.equal((await s.review(1, { action: "apply" })).status, 409);
  assert.equal(s.writes.length, 0);
  s.save("restart");
}

{
  const s = await ready();
  await s.begin();
  s.restart("RestartCheck");
  assert.equal(s.card.status, "open");
  await s.apply();
  s.save("restartcheck");
}

{
  const s = await ready();
  const { response } = await s.begin();
  await s.attempt();
  await s.send(unavailable);
  assert.equal((await response).status, 200);
  s.finish("Unconfirmed");
  assert.equal(s.card.status, "unknown");
  assert.match(s.card.result, /No automatic retry/u);
  assert.equal((await s.review(3, { action: "apply" })).status, 409);
  assert.equal((await s.review(3, { action: "restore" })).status, 409);
  assert.equal(s.writes.length, 1);
  s.save("unconfirmed");
}

{
  const s = await ready();
  const { response } = await s.begin();
  await s.attempt();
  await s.command("pause");
  s.emit("Pause");
  s.barrier.release();
  assert.equal((await response).status, 200);
  s.finish("AbortStale");
  assert.match(s.card.result, /Nothing was sent/u);
  assert.equal(s.writes.length, 0);
  s.save("abortstale");
}

{
  const s = await ready();
  await s.skip(true);
  s.change();
  await s.run("failed");
  await s.run("failed");
  assert.equal(s.snapshot().paused, true);
  assert.equal(s.alerts, 1);
  assert.equal(s.card.status, "stale");
  await s.command("delete");
  s.emit("Delete");
  assert.equal(s.feed.view().cards.length, 0);
  s.save("failpause");
}

for (const evaluating of [false, true]) {
  const s = new Watch();
  await s.start();

  if (evaluating) {
    await s.infer();
  }

  s.automations.tick(s.now + 181_000);
  s.phase = "expired";
  s.emit("Timeout");
  s.read.release(success(s.content));
  s.model.release(initial);
  await s.settle("Late");
  assert.equal(s.evaluations, Number(evaluating));
  assert.equal(s.snapshot().checkpoint, 0);
  assert.equal(s.feed.view().cards.length, 0);
  s.save(evaluating ? "timeout-eval" : "timeout");
}

{
  const s = await ready();
  const { response } = await s.begin();
  await s.update(1, edit, "SaveEdit");
  s.read.release(success(s.content));
  assert.equal((await response).status, 409);
  s.finish("ApplyAbort");
  await s.apply(2);
  s.save("applyedit");
}

for (const point of ["read", "model"]) {
  const s = new Watch();
  await s.start();

  if (point === "model") {
    await s.infer();
  }

  s.revoked = true;
  s.read.release(success(s.content));
  s.model.release(initial);
  await Promise.all(s.work);
  assert.equal(s.evaluations, Number(point === "model"));
  assert.equal(s.snapshot().checkpoint, 0);
  assert.equal(s.feed.view().cards.length, 0);
  s.db.close();
}

for (const point of ["recheck", "sync"]) {
  const s = await ready();
  const { response } = await s.begin();

  if (point === "sync") {
    await s.attempt();
  }

  s.revoked = true;
  s.read.release(success(s.content));
  s.barrier.release();
  s.result.release(success("unexpected"));
  assert.equal((await response).status, point === "sync" ? 200 : 409);
  assert.equal(s.card.status, point === "sync" ? "stale" : "open");
  assert.equal(s.writes.length, 0);
  s.db.close();
}
