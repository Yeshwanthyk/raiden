import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { createServer as vite } from "vite";
import { Option, Schema } from "effect";
import { createSession, listSessions, storeKey, submit } from "../src/protocol/client.ts";
import { Ui } from "../src/session/state.ts";

const host = "127.0.0.1";
const port = 5196;
const origin = { base: "http://" + host + ":" + port, headers: {} };
const tag = "raiden-demo:local";

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      model: Schema.Literal(tag),
      messages: Schema.Array(
        Schema.Struct({ role: Schema.String, content: Schema.optional(Schema.Unknown) }),
      ),
    }),
  ),
);

const tool = (name: string, args: Schema.Json) => ({
  tool_calls: [
    {
      index: 0,
      id: "call_" + crypto.randomUUID(),
      type: "function",
      function: { name, arguments: JSON.stringify(args) },
    },
  ],
});

const answer = (prompt: string) => {
  if (prompt.includes("Choose the rollout")) {
    return tool("ask_owner", {
      question: "Who should get the new inbox first?",
      why: "The beta group can test the keyboard and image picker before a wider release.",
      options: [{ label: "Beta group" }, { label: "Everyone" }],
    });
  }

  if (prompt.includes("Post the design review")) {
    return tool("post_brief", {
      title: "The mobile inbox is ready to review",
      body: "The compact layout keeps decisions above the fold.\n\n- Check the new reply field in dark mode.\n- Try switching between a Captain and a Thread.",
      tone: "review",
      actions: [{ label: "Check the layout" }, { label: "Review accessibility" }],
    });
  }

  if (prompt.includes("Check Alpine") || prompt.includes("Check Beacon")) {
    return {
      content:
        "Local durable success.\n\n**Review notes**\n\n- The original draft stays with its thread.\n- Unread replies keep their place.\n\n```ts\nconst active = sessions.get(id)\n```",
    };
  }

  return {
    content:
      "**Local preview**\n\nThe workspace is ready. Try opening a thread, switching to Desk, or adding a draft. This reply came from the local demo model.",
  };
};

const reply = async (req: IncomingMessage, res: ServerResponse) => {
  let body = "";

  for await (const part of req) {
    body += part;
  }

  const request = decode(body);

  if (req.url !== "/v1/chat/completions" || Option.isNone(request)) {
    res.writeHead(400).end();

    return;
  }

  const last = request.value.messages.at(-1);
  const delta = answer(last?.role === "user" ? JSON.stringify(last.content ?? "") : "");
  res.writeHead(200, { "content-type": "text/event-stream" });

  for (const next of [{ role: "assistant", ...delta }, {}]) {
    const chunk = {
      id: "chatcmpl-demo",
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: tag,
      choices: [
        {
          index: 0,
          delta: next,
          finish_reason: "role" in next ? null : "tool_calls" in delta ? "tool_calls" : "stop",
        },
      ],
    };

    res.write("data: " + JSON.stringify(chunk) + "\n\n");
  }

  res.end("data: [DONE]\n\n");
};

const fixture = createServer((req, res) => {
  void reply(req, res).catch(() => res.destroy());
});

const settled = async (id: string, rev = 0) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    await wait(75);
    const row = (await listSessions(origin)).sessions.find((item) => item.id === id);

    if (row && row.rev > rev && (Ui.guards.settled(row.ui) || Ui.guards.waiting(row.ui))) {
      return row;
    }
  }

  throw new Error("Local session did not finish: " + id);
};

const add = async (title: string, text: string, parent?: string, captain = false) => {
  const id = crypto.randomUUID();
  await createSession(
    origin,
    {
      id,
      title,
      text,
      kind: captain ? "captain" : "session",
      parent: parent ?? null,
      model: { provider: "ollama", model: "local" },
    },
    id,
  );

  return settled(id);
};

const history = async (name: string, turns: number) => {
  let row = await add(name, "Check " + name);

  for (let i = 1; i < turns; i++) {
    await submit(
      { ...origin, session: row.id },
      "Check " +
        name +
        " · pass " +
        i +
        ". Review navigation, reply drafts and the last unread message.",
      crypto.randomUUID(),
    );
    row = await settled(row.id, row.rev);
  }
};

const turns = Number(process.env.RAIDEN_DEMO_TURNS ?? 30);

if (!Number.isInteger(turns) || turns < 1 || turns > 1000) {
  throw new Error("Use 1 to 1000 turns");
}

process.env.RAIDEN_LOCAL = "1";

process.env.CLOUDFLARE_ENV = "";

const demoState = mkdtempSync(join(tmpdir(), "raiden-demo-"));

process.env.RAIDEN_LOCAL_STATE = demoState;

fixture.listen(11_434, host);

await once(fixture, "listening");

const server = await vite({
  server: { host, port, strictPort: true },
  cacheDir: join(process.env.RAIDEN_LOCAL_STATE, "vite"),
});

await server.listen();

try {
  const status = await storeKey(origin, "ollama", tag);

  if (!status.local || status.ollama !== "active") {
    throw new Error("Local model unavailable");
  }

  const mobile = await add("Mobile release", "Coordinate the mobile release.", undefined, true);
  const platform = await add("Platform", "Check the release pipeline.", undefined, true);

  for (const captain of [mobile, platform]) {
    for (const title of captain === mobile
      ? ["Keyboard and safe areas", "Photo uploads", "VoiceOver labels"]
      : ["Session reconnects", "Preview uptime", "Build cache"]) {
      await add(title, "Review " + title.toLowerCase(), captain.id);
    }
  }

  await add("Inbox design", "Post the design review");
  const decision = await add("Rollout plan", "Choose the rollout");

  if (!Ui.guards.waiting(decision.ui)) {
    throw new Error("Missing Desk question");
  }

  await Promise.all(["Alpine", "Beacon"].map((name) => history(name, turns)));
  console.log(
    "Ready at " + origin.base + " · synthetic replies · " + turns + " turns per stress chat",
  );

  await once(process, "SIGINT");
} finally {
  await server.close();
  fixture.close();
  rmSync(demoState, { recursive: true, force: true });
}
