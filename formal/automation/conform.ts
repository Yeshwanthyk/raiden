import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import type { AutomationHost } from "../../src/home/automations.ts";
import { openFeed } from "../../src/home/feed.ts";
import type { Automation, AutomationArgs } from "../../src/protocol/automation.ts";
import { Login } from "../../src/providers/contract.ts";
import { Ui } from "../../src/session/state.ts";
import { storageOf } from "../feed/storage.mjs";

register(new URL("../feed/hook.mjs", import.meta.url));

const { openAutomations } = await import("../../src/home/automations.ts");

mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-18T00:00:00Z") });

const [, , out = ".", only] = process.argv;
const target = "thread";
const source = { server: "fixture", read: "read", revision: "v1", args: "{}" } as const;
const name = "fixture.changed";
const never = new Promise<never>(() => {});

type Key = 1 | 2 | 3 | 4;

type Disposition = "absent" | "pending" | "done" | "cancelled";

type Moment = {
  saved?: () => void;
  asked?: () => Promise<void>;
  admitted?: () => void;
  reply?: "lost" | "held";
};

class Session {
  target: "free" | "busy" | "spent" = "free";
  accepted = new Set<string>();
  starts = [0, 0, 0, 0];
  replying = false;
}

class Delivery {
  db = new DatabaseSync(":memory:");
  session = new Session();
  rules: Array<Automation> = [];
  trace: Array<{ action?: string; params?: [Key]; state: object }> = [];
  ledger: Array<Disposition> = ["absent", "absent", "absent", "absent"];
  stamp = [0, 0, 0, 0];
  op = 0;
  online = true;
  content = 0;
  work: Array<Promise<void>> = [];
  runs: Array<Promise<unknown>> = [];
  moment: Moment = {};
  paused = Promise.withResolvers<void>();
  late = Promise.withResolvers<void>();
  storage = storageOf(this.db, () => this.sync());
  home = this.open();

  open() {
    const feed = openFeed(this.storage, {
      tools: () => [
        { ...source, name: source.read, description: "", inputSchema: {}, readable: true },
      ],
      invoke: async () => ({ ok: true, isError: false, text: `source ${this.content}` }),
      active: () => true,
      changed: () => {},
    });

    const host: AutomationHost = {
      feed,
      events: {
        list: async () => [],
        poll: async () => assert.fail("unexpected poll"),
        subscribe: async () => ({ id: "subscription", refreshBefore: null }),
        unsubscribe: async () => {},
      },
      receiver: {
        prepare: () => "fixture-secret",
        bind: () => {},
        drop: () => {},
        receive: async () => assert.fail("unexpected webhook"),
      },
      row: (id) =>
        id === target
          ? {
              id,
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
      evaluate: async () => assert.fail("unexpected model call"),
      post: () => true,
      changed: () => {},
      later: (work) => {
        this.work.push(work);
      },
      lookup: async (rule, operation) => {
        await Promise.resolve();

        if (!this.session.accepted.has(rule.id + operation)) {
          return "absent";
        }

        this.session.replying = true;
        this.emit("Start");

        return "accepted";
      },
      follow: (rule, operation) => this.follow(rule, operation),
    };

    return openAutomations(this.storage, host);
  }

  async follow(rule: Automation, operation: string) {
    const { session, moment } = this;
    await Promise.resolve();
    await moment.asked?.();

    if (!session.accepted.has(rule.id + operation)) {
      if (session.target === "busy") {
        this.emit("Defer");

        return "busy";
      }

      if (!this.home.currentFollow(rule.target, rule.id, rule.revision, operation, rule.prompt)) {
        return "invalid";
      }

      session.accepted.add(rule.id + operation);

      for (const key of this.claimed()) {
        session.starts[key - 1] = (session.starts[key - 1] ?? 0) + 1;
      }
    }

    session.replying = true;
    this.emit("Start");
    moment.admitted?.();

    if (moment.reply === "lost") {
      throw new Error("Lost acknowledgement");
    }

    if (moment.reply === "held") {
      this.paused.resolve();
      await this.late.promise;
    }

    return "accepted";
  }

  async sync() {
    const [key] = this.claimed();

    if (key === undefined || this.op === key) {
      return;
    }

    this.emit("Claim", key);
    this.moment.saved?.();

    if (this.moment.saved) {
      this.paused.resolve();
      await never;
    }
  }

  occurrence(key: Key) {
    return {
      rule: key <= 2 ? (this.rules[0]?.id ?? "") : key === 3 ? (this.rules[1]?.id ?? "") : "other",
      event: key === 2 ? "event-2" : "event-1",
    };
  }

  row(key: Key) {
    const { rule, event } = this.occurrence(key);

    return this.db
      .prepare(
        "SELECT e.revision, e.handled, a.due, s.operation IS NOT NULL AND e.handled IS NULL AND e.seq<=s.through_seq AS claimed FROM follow_events e LEFT JOIN follow_state s ON s.rule=e.rule LEFT JOIN automations a ON a.id=e.rule WHERE e.rule=? AND e.event=?",
      )
      .get(rule, event);
  }

  claimed() {
    return ([1, 2, 3, 4] as const).filter((key) => this.row(key)?.claimed === 1);
  }

  snapshot() {
    const rows = ([1, 2, 3, 4] as const).map((key) => this.row(key));
    const claimed = this.claimed();
    assert.ok(
      claimed.length <= 1,
      "One operation covers two occurrences, which the model excludes",
    );
    this.op = claimed[0] ?? 0;

    this.ledger = this.ledger.map((before, index) => {
      const row = rows[index];

      return row
        ? row.handled === null
          ? "pending"
          : "done"
        : before === "pending"
          ? "cancelled"
          : before;
    });

    this.stamp = this.stamp.map((before, index) => Number(rows[index]?.revision ?? before));

    const pending = rows.filter((row) => row?.handled === null);

    const rule = this.db
      .prepare("SELECT data->>'$.revision' AS revision FROM automations WHERE id=?")
      .get(this.occurrence(1).rule);

    return {
      ledger: this.ledger,
      stamp: this.stamp,
      gen: rule?.revision ?? 2,
      op: this.op,
      phase: this.op === 0 ? "idle" : this.session.replying ? "reply" : "send",
      starts: [...this.session.starts],
      target: this.session.target,
      armed:
        this.online &&
        pending.length > 0 &&
        this.home.next() !== undefined &&
        pending.every((row) => row?.due !== null),
      online: this.online,
    };
  }

  emit(action: string, key?: Key) {
    this.trace.push({ action, ...(key && { params: [key] }), state: this.snapshot() });
  }

  async command(args: AutomationArgs) {
    const result = await this.home.command(null, args, crypto.randomUUID(), "https://raiden.test");

    assert.ok(!("error" in result), JSON.stringify(result));

    return result.entries[0]?.rule;
  }

  async wake(moment: Moment = {}) {
    const due = this.home.next();
    assert.ok(due !== undefined, "Home has no next alarm");
    mock.timers.tick(Math.max(0, due - Date.now()));
    this.moment = moment;
    this.paused = Promise.withResolvers<void>();
    this.home.tick(Date.now());

    if (this.session.replying) {
      this.loseReply();
    }

    const run = Promise.all(this.work.splice(0));
    this.runs.push(run);
    await Promise.race([run, this.paused.promise]);
  }

  async deliver(moment?: Moment) {
    await this.wake(moment);
    this.session.replying = false;
    this.emit("Confirm");
  }

  loseReply() {
    this.session.replying = false;
    this.emit("LoseReply");
  }

  receive(key: Key) {
    const { rule, event } = this.occurrence(key);
    this.content++;
    const accepted = this.home.signal(rule, 1, { kind: "event", id: event, name });

    if (key === 4) {
      assert.equal(accepted, false, "Home accepted an event for an unknown automation");

      return;
    }

    this.emit("Receive", key);
  }

  occupy(target: "busy" | "spent") {
    this.session.target = target;
    this.emit(target === "busy" ? "Occupy" : "Free");
  }

  restart() {
    this.online = false;
    this.work = [];
    this.emit("Crash");
    this.home = this.open();
    this.online = true;
    this.emit("Restart");
  }

  async end(action: "cancel" | "delete") {
    const { rule: id } = this.occurrence(1);
    await this.command({ action, id, revision: 1 });
    this.session.replying = false;
    this.trace.push({ action: "Replace", state: {} });
    this.emit("Cancel", 1);
  }
}

const ready = async () => {
  const d = new Delivery();

  for (const label of ["Release", "Docs"]) {
    const rule = await d.command({
      action: "create",
      target,
      name: label,
      prompt: "Check the change.",
      then: "resume",
      when: { event: { name, args: "{}", delivery: "webhook" } },
      feed: source,
    });

    assert.ok(rule);
    d.rules.push(rule);
    await d.wake();
  }

  assert.equal(d.db.prepare("SELECT 1 FROM automations WHERE checkpoint IS NULL").all().length, 0);
  d.trace.push({ state: d.snapshot() });

  return d;
};

const scenarios = {
  normal: async (d: Delivery) => {
    d.receive(1);
    await d.deliver({ admitted: () => d.receive(2) });
    await d.deliver();
    d.receive(1);
    d.receive(3);
    d.receive(4);
    await d.deliver();
    d.receive(2);
  },
  lost: async (d: Delivery) => {
    d.receive(1);
    await d.wake({ reply: "lost" });
    d.loseReply();
    d.receive(1);
    await d.deliver();
    d.receive(1);
  },
  busy: async (d: Delivery) => {
    d.receive(1);
    await d.wake({ asked: async () => d.occupy("busy") });
    await d.wake();
    d.occupy("spent");
    await d.deliver();
  },
  restart: async (d: Delivery) => {
    d.receive(1);
    await d.wake({ saved: () => d.restart() });
    await d.deliver();
    d.receive(1);
  },
  timeout: async (d: Delivery) => {
    d.receive(1);
    await d.wake({ reply: "held" });
    await d.deliver();
    d.late.resolve();
    await Promise.all(d.runs);
    d.receive(1);
  },
  stopped: async (d: Delivery) => {
    d.receive(1);
    await d.wake({ asked: () => d.end("cancel") });
    d.receive(1);
  },
  deleted: async (d: Delivery) => {
    d.receive(1);
    await d.end("delete");
    d.receive(1);
  },
  "deleted-late": async (d: Delivery) => {
    d.receive(1);
    await d.wake({ reply: "held" });
    await d.end("delete");
    d.late.resolve();
    await Promise.all(d.runs);
    d.receive(1);
  },
};

for (const [scenario, play] of Object.entries(scenarios)) {
  if (only !== undefined && only !== scenario) {
    continue;
  }

  const d = await ready();
  await play(d);
  writeFileSync(
    `${out}/${scenario}.jsonl`,
    d.trace.map((line) => JSON.stringify(line) + "\n").join(""),
  );
  d.db.close();
}
