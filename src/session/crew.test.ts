import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Option, Schema } from "effect";
import { describe, expect, it, vi } from "vitest";
import { inCheckout, seedCheckout } from "../../tools/sandbox/seed.ts";
import { OWNER } from "../home/object.ts";
import { decodeFrame } from "../protocol/client.ts";
import { OWNER_TAG, PARENT_TAG, transcript } from "../protocol/conversation.ts";
import { LiveFrame } from "../protocol/session.ts";
import { Event, Ui } from "./state.ts";
import type { Prompt } from "./state.ts";
import { ChildDiff } from "./subagents.ts";
import { ROOT } from "./root.ts";

const ORIGIN = "https://raiden.test";

const REPO = "acme/seeded";

const SECOND = "  Second ask: café 🎉\n```js\n<b>a && b</b>\n```\n\n  - last  \n";

const HEAD = "0".repeat(40);

type Asked = typeof Prompt.Type;

const edit = async (session: string, file: string, text: string) =>
  inCheckout(session, async ({ write }) => write(`${ROOT}/${file}`, text));

const seed = async (session: string, parent: string | null = null, prompt?: Asked, head = HEAD) => {
  const stub = env.Session.getByName(session);

  const events = [
    Event.cases.created.make({ repo: REPO, branch: `raiden/${session}`, key: "seed", prompt }),
    Event.cases.cloned.make({ head, defaultBranch: "main" }),
  ];

  await runInDurableObject(stub, (_, state) => {
    for (const event of events) {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (?, 'seed', ?, NULL, ?)",
        Date.now(),
        event._tag,
        JSON.stringify(event),
      );
    }

    if (parent !== null) {
      state.storage.sql.exec(
        "INSERT INTO meta (slot, parent, kind) VALUES (0, ?, 'session')",
        parent,
      );
    }
  });
  await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES (?, ?, 'Seeded', ?, 0, ?, 0, ?, ?)",
      session,
      REPO,
      `Title ${session}`,
      JSON.stringify(Ui.cases.new.make({})),
      parent,
      parent === null ? "captain" : "session",
    );
  });
  await evictDurableObject(stub);
};

const say = async (
  session: string,
  key: string,
  text: string,
  files: ReadonlyArray<string> = [],
) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": key },
    body: JSON.stringify(files.length === 0 ? { text } : { text, files }),
  });

  expect(response.status).toBe(202);
};

const look = async (session: string) => {
  const response = await SELF.fetch(`${ORIGIN}/api/sessions/${session}/live`, {
    headers: { Upgrade: "websocket" },
  });

  const socket = response.webSocket;

  if (!socket) {
    throw new Error("The Session answered without a WebSocket.");
  }

  const first = new Promise<string>((resolve) => {
    socket.addEventListener("message", (event) => resolve(String(event.data)), { once: true });
  });

  socket.accept();

  const frame = Option.getOrThrow(decodeFrame(await first));

  socket.close();

  const model = LiveFrame.guards.snapshot(frame)
    ? Option.getOrUndefined(transcript(frame.view))
    : undefined;

  return {
    busy: model?.busy ?? true,
    users: (model?.lines ?? []).filter((line) => line.role === "user"),
  };
};

const settled = async (session: string, users: number) =>
  vi.waitFor(
    async () => {
      const now = await look(session);

      expect({ busy: now.busy, users: now.users.length }).toStrictEqual({ busy: false, users });

      return now.users;
    },
    { timeout: 5000 },
  );

const picture = async (session: string, digit: string) => {
  const file = digit.repeat(32);

  await env.FILES.put(`sessions/${session}/${file}`, `picture ${digit}`, {
    httpMetadata: { contentType: "video/mp4" },
    customMetadata: { name: `${digit}.mp4` },
  });

  return file;
};

const enclose = async (
  parent: string,
  child: string,
  text: string,
  words: number,
  files: ReadonlyArray<string> = [],
) => {
  const sent = await env.Session.getByName(parent).enclose(child, text, words, files);

  return sent.ok
    ? { ok: true, text: sent.text, files: sent.files, detail: "" }
    : { ok: false, text: "", files: [], detail: sent.detail };
};

const CreatedRow = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.fromJsonString(
      Schema.Struct({
        prompt: Schema.Struct({
          text: Schema.String,
          files: Schema.optional(Schema.Array(Schema.String)),
        }),
      }),
    ),
  }),
);

const promptOf = async (id: string) =>
  runInDurableObject(env.Session.getByName(id), (_, state) =>
    Option.getOrUndefined(
      Option.map(
        CreatedRow(
          state.storage.sql.exec("SELECT data FROM events WHERE kind = 'created'").toArray()[0],
        ),
        (row) => row.data.prompt,
      ),
    ),
  );

describe("the owner's words for a child", () => {
  it("attaches what the owner said, never a report, a parent's message or an unsent one", async () => {
    await seed("words-a", null, { text: "Opening ask", operationId: "create-a" });
    await settled("words-a", 1);
    await seed("words-a-child", "words-a");
    await say("words-a", "said-1", SECOND);
    await settled("words-a", 2);
    await env.Session.getByName("words-a").childReport("words-a-child", "op-1", "I did the list");
    await settled("words-a", 3);
    await env.Session.getByName("words-a").deliver("From above", "send:up-1");
    await settled("words-a", 4);
    await runInDurableObject(env.Session.getByName("words-a"), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (0, 'user', 'submitted', 'never', ?)",
        JSON.stringify(Event.cases.submitted.make({ operationId: "never" })),
      );
    });

    const { text } = await enclose("words-a", "words-a-child", "Do it", 20);

    const latest = await enclose("words-a", "words-a-child", "Do it", 1);

    expect(text.startsWith(`Do it\n\n${OWNER_TAG}The owner's messages, word for word:\n--- `)).toBe(
      true,
    );
    expect(text.indexOf("Opening ask")).toBeGreaterThan(0);
    expect(text.indexOf(`Z\n${SECOND}`)).toBeGreaterThan(text.indexOf("Opening ask"));
    expect(text).not.toContain("I did the list");
    expect(text).not.toContain("From above");
    expect(text.match(/^--- /gmu)).toHaveLength(2);
    expect(latest.text).toContain(`Z\n${SECOND}`);
    expect(latest.text).not.toContain("Opening ask");
    expect(await enclose("words-a", "words-a-child", "Do it", 0)).toMatchObject({ text: "Do it" });
  });

  it("copies the owner's files and the parent's under the same ids, with name and type", async () => {
    await seed("words-b");

    const owners = await picture("words-b", "a");

    const parents = await picture("words-b", "b");

    await say("words-b", "said-1", "See this", [owners]);
    await settled("words-b", 1);

    const sent = await enclose("words-b", "words-b-child", "Do it", 1, [parents]);

    const copied = await env.FILES.get(`sessions/words-b-child/${owners}`);

    expect(sent).toMatchObject({ ok: true, files: [parents, owners] });
    expect(sent.text).toContain("See this\n(files: a.mp4)");
    expect(await copied?.text()).toBe("picture a");
    expect(copied?.httpMetadata?.contentType).toBe("video/mp4");
    expect(copied?.customMetadata?.name).toBe("a.mp4");
    expect(await env.FILES.head(`sessions/words-b-child/${parents}`)).not.toBeNull();
  });

  it("sends a brief without an owner's file that is gone, and says which", async () => {
    await seed("words-f");
    await seed("words-f-child", "words-f");

    const kept = await picture("words-f", "a");

    const gone = await picture("words-f", "b");

    await say("words-f", "said-1", "See these", [kept, gone]);
    await settled("words-f", 1);
    await env.FILES.delete(`sessions/words-f/${gone}`);

    const sent = await enclose("words-f", "words-f-child", "Do it", 1);

    expect(sent).toMatchObject({ ok: true, files: [kept] });
    expect(sent.text).toContain("(1 file left out: b.mp4)");
    expect(
      await env.Session.getByName("words-f-child").deliver(
        sent.text,
        "send:gone",
        "steer",
        sent.files,
      ),
    ).toMatchObject({ ok: true });

    const [line] = await settled("words-f-child", 1);

    expect(line?.text).toContain("Do it\n\nThe owner's messages, word for word:\n");
  });

  it("refuses a file this chat doesn't have", async () => {
    await seed("words-c");
    await picture("words-c-other", "c");

    expect(await enclose("words-c", "words-c-child", "Do it", 0, ["c".repeat(32)])).toMatchObject({
      ok: false,
      detail: `File ${"c".repeat(32)} isn't in this chat.`,
    });
  });

  it("keeps a spawned child's first brief and files when the call runs again", async () => {
    await seed("words-d");

    const file = await picture("words-d", "d");

    const home = env.Home.getByName(OWNER);

    const spawn = (brief: string) =>
      home.spawnChild(
        "words-d",
        "words-d-child",
        "spawn:call:0",
        "Child",
        "Do it",
        "session",
        undefined,
        { text: brief, files: [file] },
      );

    expect(await spawn("Do it\n\nfirst words")).toMatchObject({ ok: true, accepted: true });
    expect(await spawn("Do it\n\nlater words")).toMatchObject({ ok: true, accepted: false });
    expect(await promptOf("words-d-child")).toStrictEqual({
      text: `${PARENT_TAG}Do it\n\nfirst words`,
      files: [file],
    });
  });

  it("gives a message to a child its files as tiles, and refuses a missing one", async () => {
    await seed("words-e", "words-e-captain");

    const file = await picture("words-e", "e");

    const child = env.Session.getByName("words-e");

    expect(await child.deliver("Look", "send:1", "steer", [file])).toMatchObject({ ok: true });

    const [line] = await settled("words-e", 1);

    expect(line).toMatchObject({ origin: "parent", text: "Look" });
    expect(line?.files.map((each) => each.file)).toStrictEqual([file]);
    expect(await child.deliver("Look", "send:2", "steer", ["f".repeat(32)])).toMatchObject({
      ok: false,
    });
    await settled("words-e", 1);
  });
});

const reports = async (session: string) =>
  runInDurableObject(env.Session.getByName(session), (_, state) =>
    state.storage.sql
      .exec("SELECT id FROM reports ORDER BY seq")
      .toArray()
      .map((row) => String(row.id)),
  );

describe("a message to a working child", () => {
  it("joins ahead of what is queued unless told to queue, and the turn reports once", async () => {
    await seed("steer-a");
    await seed("steer-child", "steer-a");

    const child = env.Session.getByName("steer-child");

    await Promise.all([
      child.deliver("first", "send:first"),
      child.deliver("queued one", "send:queued-one", "queue"),
      child.deliver("queued two", "send:queued-two", "queue"),
      child.deliver("steered", "send:steered"),
    ]);
    await settled("steer-child", 1);
    await child.deliver("next", "send:next", "queue");

    const users = await settled("steer-child", 3);

    expect(users.map((line) => line.text)).toStrictEqual(["first", "queued one", "steered"]);
    await vi.waitFor(async () => {
      expect(await reports("steer-child")).toStrictEqual([
        expect.stringMatching(/^steer-child:end:run-\d+$/u),
        expect.stringMatching(/^steer-child:end:run-\d+$/u),
      ]);
    });
    expect(new Set(await reports("steer-child")).size).toBe(2);
  });
});

describe("reading a child", () => {
  it("shows a child's changes to every session above it, and to no other", async () => {
    await seed("read-top");
    await seed("read-a", "read-top");
    await seed("read-other");
    await seed("read-child", "read-a", undefined, await seedCheckout("read-child"));
    await edit("read-child", "README.md", "changed\n");

    const parent = env.Session.getByName("read-a");

    const shown = await parent.childDiff("read-child");

    const changed = shown !== null && ChildDiff.guards.changed(shown) ? shown : undefined;

    expect(changed).toMatchObject({
      working: false,
      files: [{ path: "README.md", additions: 1, deletions: 1 }],
      omitted: [],
    });
    expect(changed?.rev).toMatch(/^[0-9a-f]{12}$/u);
    expect(changed?.patch).toContain("+changed");
    expect(await parent.childRead("read-child", {})).toMatchObject({ ok: true });

    const top = env.Session.getByName("read-top");

    expect(await top.childDiff("read-child")).toMatchObject({ rev: changed?.rev });
    expect(await top.childRead("read-child", {})).toMatchObject({ ok: true });

    for (const stranger of ["read-other", "read-child"]) {
      const session = env.Session.getByName(stranger);

      expect(await session.childDiff("read-child")).toBeNull();
      expect(await session.childRead("read-child", {})).toBeNull();
    }
  });

  it("names the same changes by the same rev, and new ones by another", async () => {
    await seed("rev-a");

    const base = await seedCheckout("rev-child");

    await seed("rev-child", "rev-a", undefined, base);

    const parent = env.Session.getByName("rev-a");

    const revOf = async (path?: string) => {
      const shown = await parent.childDiff("rev-child", path);

      return shown !== null && ChildDiff.guards.changed(shown) ? shown.rev : undefined;
    };

    expect(await parent.childDiff("rev-child")).toMatchObject(ChildDiff.cases.clean.make({ base }));
    await edit("rev-child", "README.md", "changed\n");
    await edit("rev-child", "new.md", "new\n");

    const first = await revOf();

    await evictDurableObject(env.Session.getByName("rev-child"));

    expect(await revOf()).toBe(first);
    expect(await revOf("new.md")).toBe(first);
    await edit("rev-child", "new.md", "newer\n");
    expect(await revOf()).not.toBe(first);
  });

  it("says a child can't be read instead of calling it clean", async () => {
    await seed("blind-a");
    await seed("blind-child", "blind-a");
    await runInDurableObject(env.Home.getByName(OWNER), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions (id, repo, prompt, title, rev, ui, updated, parent, kind) VALUES ('blind-new', ?, 'Seeded', 'New', 0, ?, 0, 'blind-a', 'session')",
        REPO,
        JSON.stringify(Ui.cases.new.make({})),
      );
    });

    const parent = env.Session.getByName("blind-a");

    expect(await parent.childDiff("blind-child")).toMatchObject(
      ChildDiff.cases.unreadable.make({ reason: "failed" }),
    );
    expect(await parent.childDiff("blind-new")).toMatchObject(
      ChildDiff.cases.unreadable.make({ reason: "not_ready" }),
    );
  });

  it("reads a failed child's last steps after it was put to sleep", async () => {
    await seed("steps-a");
    await seed("steps-child", "steps-a");
    await env.Session.getByName("steps-child").deliver("Do the list", "send:steps-1");
    await settled("steps-child", 1);
    await evictDurableObject(env.Session.getByName("steps-child"));

    const read = await env.Session.getByName("steps-a").childRead("steps-child", {});

    expect(read).toMatchObject({ ok: true, state: "error", before: undefined });
    expect(read?.ok === true ? read.text : "").toMatch(/^#\d+ parent\nDo the list$/u);
    expect(read?.ok === true ? (read.failure ?? "") : "").not.toBe("");
    expect(
      await env.Session.getByName("steps-a").childRead("steps-child", { call: "nope" }),
    ).toMatchObject({ ok: false, detail: "No call nope in this child's transcript." });
  });
});

it("freezes the first assignment before delivery and keeps later owner corrections separate", async () => {
  const id = "assignment-parent";
  await seed(id, null, { text: "Original owner words", operationId: "initial" });
  await settled(id, 1);
  const target = env.Session.getByName(id);

  const first = await target.enclose("recipient", "Build", 1, [], "spawn:batch:0", {
    scope: "A",
    success: "Check passes",
    check: "npm test",
  });

  if (!first.ok) {
    throw new Error(first.detail);
  }

  expect(first.text).toContain("Scope: A");
  expect(first.assignment.originals[0]?.text).toBe("Original owner words");
  await evictDurableObject(target);
  await say(id, "m2", "Later correction");
  await settled(id, 2);
  expect(await target.enclose("recipient", "Build", 1, [], "spawn:batch:0")).toStrictEqual(first);
  expect(await target.enclose("another", "Build", 1, [], "spawn:batch:0")).toMatchObject({
    ok: false,
  });
  expect(await target.enclose("recipient", "Fix", 1, [], "send:next")).toMatchObject({
    text: expect.stringContaining("Later correction"),
  });
});
