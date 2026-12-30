import { DatabaseSync } from "node:sqlite";
import production from "./boundary.cjs";

const { openAssignments, openReports, openChecks, terminal, permitted, verdict } = production;
const db = new DatabaseSync(":memory:");

const sql = {
  exec(query, ...args) {
    const rows = db.prepare(query).all(...args);

    return { toArray: () => rows, one: () => rows[0] };
  },
};

const kv = new Map();
const storage = { kv: { get: (key) => kv.get(key), put: (key, value) => kv.set(key, value) } };
const reports = openReports(sql);
const assignments = openAssignments(storage);
const checks = openChecks(storage);
const operation = "spawn:one:0";
const command = "npm test";
const backend = "cloud";
const call = "cmd/c1";

const sent = {
  recipient: "child",
  text: "original",
  files: [],
  assignment: { objective: "task", originals: [], check: command },
};

const state = {
  ui: "start",
  replaced: false,
  changed: false,
  failed: false,
  premature: false,
  passed: false,
  refusals: 0,
  unwarned: false,
  copies: 0,
  busy: false,
};

const emit = (action) => process.stdout.write(JSON.stringify({ action, state }) + "\n");

emit();

assignments.freeze(operation, sent);

state.ui = "work";

emit("Freeze");

const retry = openAssignments(storage).freeze(operation, { ...sent, text: "changed" });

state.replaced = retry.text !== sent.text;

emit("Retry");

state.busy = permitted("container", false, false);

emit("Execute");

checks.begin(operation, call);

state.ui = "checking";

emit("StartCheck");

checks.record({ version: 1, operation, call, command, backend, input: "A", output: "A", exit: 0 });

state.ui = "ready";

emit("Land");

const revision = process.argv[2] === "edit" ? "B" : "A";

if (revision === "B") {
  state.changed = true;
  emit("Edit");
}

const factsNow = () => ({
  state: verdict(operation, command, checks.latest(operation), revision, backend),
  receipt: checks.latest(operation),
  operation,
  objective: "task",
  paths: [],
});

const refused = openReports(sql).refuse("first", factsNow());

if (refused !== undefined) {
  state.ui = "refused";
  state.refusals = 1;
  emit("Refuse");

  if (openReports(sql).refuse("first", factsNow()) !== refused) {
    state.refusals = 2;
  }

  emit("Replay");
}

state.unwarned = refused === undefined && revision !== "A";

const good = { taskId: 1, callId: "file" };
const bad = { taskId: 2, callId: "status" };

const file = terminal({
  name: "report",
  execute: async () => {
    const facts = factsNow();

    if (openReports(sql).refuse("report", facts) !== undefined) {
      state.refusals += 1;
    }

    reports.state(
      "report",
      {
        status: "done",
        summary: "Ready",
        proof: [{ what: command, result: "passed" }],
        facts,
      },
      [operation],
      1,
    );

    return { control: { terminate: true } };
  },
});

const submit = async (tools) =>
  file.execute({}, { ...good, snapshot: async () => ({ tools }) }, {});

await submit([good, bad]);

state.premature = reports.owed();

await submit([good]);

state.ui = "filed";

state.passed = reports.last().report.facts.state === "passed";

emit("File");

const deliveries = new Set();

for (let attempt = 0; attempt < 2; attempt++) {
  const batch = openReports(sql).batch();
  deliveries.add(batch.id);
  state.copies = deliveries.size;
  state.ui = "read";
  emit("Deliver");

  if (attempt === 1) {
    reports.ack(batch.id);
    state.ui = reports.owed() ? "read" : "done";
    emit("Confirm");
  }
}

db.close();
