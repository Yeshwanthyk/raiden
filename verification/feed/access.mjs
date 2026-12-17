import assert from "node:assert/strict";
import { log as report } from "node:console";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { Schema } from "effect";
import { testAsync } from "@hegeldev/hegel";
import { arrays, integers, booleans } from "@hegeldev/hegel/generators";

const root = pathToFileURL(process.argv[2] + "/");

register(new URL("formal/feed/hook.mjs", root));

const { storageOf } = await import(new URL("formal/feed/storage.mjs", root));
const { openAutomations } = await import(new URL("src/home/automations.ts", root));
const { openFeed } = await import(new URL("src/home/feed.ts", root));

const { automationTool, watchSourcesTool } = await import(
  new URL("src/session/automation.ts", root)
);

const { Ui } = await import(new URL("src/session/state.ts", root));
const { AutomationView } = await import(new URL("src/protocol/automation.ts", root));
const view = Schema.decodeUnknownSync(Schema.fromJsonString(AutomationView));

const actors = [null, "captain", "target", "helper", "peer", "outside", "missing"];

const rows = new Map([
  ["captain", ["captain", null]],
  ["target", ["session", "captain"]],
  ["helper", ["subagent", "target"]],
  ["peer", ["subagent", "target"]],
  ["outside", ["captain", null]],
]);

const tools = ["read", "write"].map((name) => ({
  server: "app",
  name,
  readable: name === "read",
  revision: "v1",
  description: "",
  inputSchema: {},
}));

const discovery = watchSourcesTool(async () => tools);
const index = await discovery.execute({});

assert(!index.output[0].text.includes("revision"));

const catalog = await discovery.execute({ server: "app" });

assert.deepEqual(catalog.output[0].text, JSON.stringify(tools));

const request = {
  mode: "feed",
  action: "create",
  target: "target",
  time: "08:30",
  zone: "UTC",
  model: "bedrock/openai.gpt-oss-20b-1:0",
  effort: "high",
  name: "Draft",
  prompt: "Check",
  feed: {
    server: "app",
    read: "read",
    revision: "v1",
    args: "{}",
    action: { tool: "write", revision: "v1", args: "{}", field: "body" },
  },
};

const cases = Number(process.env.CASES ?? 500);
let steps = 0;
let accepted = 0;
let denied = 0;

const ops = [
  "inspect",
  "pause",
  "edit",
  "private",
  "delete",
  "restart",
  "access",
  "visibility",
  "replay",
  "apply",
  "edit",
  "detach",
];

await testAsync(
  async (tc) => {
    const delegated = tc.draw(booleans());

    const seq = tc.draw(
      arrays(integers({ minValue: 0, maxValue: actors.length * ops.length - 1 }), {
        minSize: 1,
        maxSize: 36,
      }),
    );

    const db = new DatabaseSync(":memory:");

    try {
      const storage = storageOf(db, async () => {});
      let permission = "all";
      let attached = true;

      const feed = openFeed(storage, {
        tools: (source) =>
          permission === "all" || (permission === "main" && !source.audience) ? tools : [],
        invoke: async () => assert.fail("management dispatched an MCP action"),
        active: () => true,
        changed: () => {},
      });

      const open = () =>
        openAutomations(storage, {
          row: (id) => {
            const row = rows.get(id);

            if (!row) {
              return;
            }

            return {
              id,
              kind: row[0],
              parent: id === "helper" && !attached ? "outside" : row[1],
              ui: Ui.cases.ready.make({}),
            };
          },
          feed,
          models: () => ({ bedrock: "active" }),
          resting: () => false,
          changed: () => {},
          later: () => assert.fail("management started work"),
        });

      let scheduler = open();
      const creator = delegated ? "helper" : "captain";
      const tool = (actor) => automationTool((args, key) => scheduler.command(actor, args, key));
      const call = async (actor, args, callId) => tool(actor).execute(args, { callId });
      const created = await call(creator, request, "initial");
      assert.equal(created.isError, false, created.output[0].text);
      const { id } = view(created.output[0].text).entries[0].rule;
      let revision = 1;
      let hidden = false;

      for (const item of seq) {
        steps++;
        let actor = actors[item % actors.length];
        const op = ops[Math.floor(item / actors.length)];

        if (op === "restart") {
          scheduler = open();
          continue;
        }

        if (op === "access") {
          permission = ["all", "main", "none"][item % 3];
          continue;
        }

        if (op === "detach") {
          attached = !attached;
          continue;
        }

        if (op === "replay") {
          actor = creator;
        }

        if (op === "visibility") {
          actor = null;
        }

        const granted = permission === "all" || (!delegated && permission === "main");

        const member =
          actor === "captain" ||
          actor === "target" ||
          (actor === "helper" && attached && delegated);

        const visible = actor === null || (granted && member && !hidden);
        const listed = await call(actor, { action: "list" }, "list");
        const count = listed.isError ? 0 : view(listed.output[0].text).entries.length;
        assert.equal(count, Number(visible));

        if (actor === null && (op === "private" || op === "delete")) {
          continue;
        }

        const args = { action: op, id, revision };

        if (op === "private" || op === "visibility") {
          args.action = "edit";
          args.private = !hidden;
        }

        if (op === "edit") {
          args.name = "Edited";
          args.feed = request.feed;
        }

        const result =
          op === "replay"
            ? await call(actor, request, "initial")
            : await call(actor, args, String(steps));

        const ok =
          visible &&
          !["private", "delete", "apply"].includes(op) &&
          ((op !== "edit" && op !== "visibility") || granted);

        assert.equal(
          !result.isError,
          ok,
          JSON.stringify({ actor, op, revision, permission, hidden, delegated, attached, result }),
        );

        if (ok) {
          accepted++;
        } else {
          denied++;
        }

        if (ok && ["pause", "edit", "visibility"].includes(op)) {
          revision++;
        }

        if (ok && op === "visibility") {
          hidden = !hidden;
        }

        const snapshot = await scheduler.command(null, { action: "inspect", id }, null);
        const rule = snapshot.entries[0].rule;
        assert.deepEqual(
          [rule.revision, rule.private, rule.feed.audience],
          [revision, hidden, delegated ? "subagent" : undefined],
        );
      }
    } finally {
      db.close();
    }
  },
  { testCases: cases, seed: 52_149 },
);

assert(accepted > 0 && denied > 0);

report({ cases, steps, accepted, denied });
