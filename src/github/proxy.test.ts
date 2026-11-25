import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { OWNER } from "../home/object.ts";
import { GIT_HOST } from "../session/root.ts";
import { Event, Ui } from "../session/state.ts";
import { branchOf, forwarded, onlyRef, openPull, wordsDigest } from "./proxy.ts";
import type { Fetch } from "../providers/chatgpt.ts";

const CANARY = "canary-token-the-proxy-must-not-send";

const ZERO = "0".repeat(40);

const ONE = "1".repeat(40);

const TWO = "2".repeat(40);

const ZERO64 = "0".repeat(64);

const ONE64 = "1".repeat(64);

const TWO64 = "2".repeat(64);

const home = () => env.Home.getByName(OWNER);

const pkt = (line: string) => `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;

const pushBody = (updates: ReadonlyArray<readonly [string, string, string]>) =>
  new TextEncoder().encode(
    `${updates
      .map(([old, next, ref], index) =>
        pkt(index === 0 ? `${old} ${next} ${ref}\0report-status\n` : `${old} ${next} ${ref}\n`),
      )
      .join("")}0000PACK`,
  );

const own = (session: string) => `refs/heads/${branchOf(session)}`;

const seed = async (session: string, token: string | null) =>
  runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions (id, repo, prompt, title, rev, ui, updated) VALUES (?, 'acme/widget', 'Seeded', NULL, 0, ?, 0)",
      session,
      JSON.stringify(Ui.cases.new.make({})),
    );
    state.storage.sql.exec("DELETE FROM vault_secrets");

    if (token !== null) {
      state.storage.sql.exec(
        "INSERT INTO vault_secrets (kind, value, status, updated) VALUES ('github', ?, 'active', 0)",
        token,
      );
    }
  });

const shipping = async (session: string) => {
  const stub = env.Session.getByName(session);

  const events = [
    Event.cases.created.make({ repo: "acme/widget", branch: branchOf(session), key: "seed" }),
    Event.cases.cloned.make({ head: ONE, defaultBranch: "main" }),
    Event.cases.ship_started.make({ key: "ship-1" }),
    Event.cases.ship_committed.make({ key: "ship-1", head: TWO }),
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
  });
  await evictDurableObject(stub);
};

const vault = async () =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql
      .exec("SELECT status FROM vault_secrets")
      .toArray()
      .map((row) => row.status),
  );

const through = async (session: string, url: string, init: RequestInit) =>
  runInDurableObject(env.Session.getByName(session), async (_, state) => {
    const answer = await state.exports
      .GithubProxy({ props: { session } })
      .fetch(new Request(url, init));

    return { status: answer.status, text: await answer.text() };
  });

const receive = (
  session: string,
  repo: string,
  body: Uint8Array<ArrayBuffer>,
  headers: Record<string, string> = {},
) =>
  through(session, `https://github.com/${repo}.git/git-receive-pack`, {
    method: "POST",
    headers: { "content-type": "application/x-git-receive-pack-request", ...headers },
    body,
  });

describe("onlyRef", () => {
  it("accepts one update to the session's branch and nothing else", () => {
    const ref = own("s1");

    expect(onlyRef(pushBody([[ONE, TWO, ref]]), ref)).toBe(true);
    expect(onlyRef(pushBody([[ZERO, TWO, ref]]), ref)).toBe(true);
    expect(onlyRef(pushBody([[ONE, ZERO, ref]]), ref)).toBe(false);
    expect(onlyRef(pushBody([[ONE, TWO, "refs/heads/main"]]), ref)).toBe(false);
    expect(onlyRef(pushBody([[ONE, TWO, `${ref}-x`]]), ref)).toBe(false);
    expect(
      onlyRef(
        pushBody([
          [ONE, TWO, ref],
          [ONE, TWO, "refs/heads/main"],
        ]),
        ref,
      ),
    ).toBe(false);
    expect(onlyRef(new TextEncoder().encode("zzzz"), ref)).toBe(false);
    expect(onlyRef(new TextEncoder().encode(pkt(`${ONE} ${TWO} ${ref}\n`)), ref)).toBe(false);
  });

  it("takes exactly one command with hex oids of one length, 40 or 64", () => {
    const ref = own("s1");

    const shallow = (oid: string) =>
      new TextEncoder().encode(
        `${pkt(`shallow ${oid}\n`)}${pkt(`${ONE} ${TWO} ${ref}\0report-status\n`)}0000PACK`,
      );

    expect([
      onlyRef(pushBody([[ONE64, TWO64, ref]]), ref),
      onlyRef(pushBody([[ZERO64, TWO64, ref]]), ref),
      onlyRef(shallow(ONE), ref),
    ]).toStrictEqual([true, true, true]);
    expect([
      onlyRef(pushBody([[ONE64, ZERO64, ref]]), ref),
      onlyRef(pushBody([[ONE, TWO64, ref]]), ref),
      onlyRef(pushBody([[ONE64, TWO, ref]]), ref),
      onlyRef(pushBody([["g".repeat(40), TWO, ref]]), ref),
      onlyRef(pushBody([[ONE, "G".repeat(40), ref]]), ref),
      onlyRef(pushBody([[ONE, `${TWO}0`, ref]]), ref),
      onlyRef(pushBody([[`${ONE} `, TWO, ref]]), ref),
      onlyRef(
        pushBody([
          [ONE, TWO, ref],
          [TWO, ONE, ref],
        ]),
        ref,
      ),
      onlyRef(new TextEncoder().encode("0000PACK"), ref),
      onlyRef(shallow("x".repeat(40)), ref),
    ]).toStrictEqual([false, false, false, false, false, false, false, false, false, false]);
  });
});

describe("forwarded", () => {
  it("sends GitHub only the git headers and the vault token", () => {
    const incoming = new Headers({
      accept: "application/x-git-receive-pack-result",
      "content-type": "application/x-git-receive-pack-request",
      "git-protocol": "version=2",
      "user-agent": "git/isomorphic-git",
      authorization: "Bearer stolen",
      cookie: "session=1",
      host: "evil.example",
      "x-github-token": "stolen",
      "x-forwarded-for": "10.0.0.1",
      "content-length": "9",
      "x-anything-else": "1",
    });

    expect([...forwarded(incoming, "tok").entries()]).toStrictEqual([
      ["accept", "application/x-git-receive-pack-result"],
      ["authorization", `Basic ${btoa("x-access-token:tok")}`],
      ["content-type", "application/x-git-receive-pack-request"],
      ["git-protocol", "version=2"],
      ["user-agent", "git/isomorphic-git"],
    ]);
  });
});

describe("GithubProxy", () => {
  it("refuses every push but the session's own branch before it reads the token", async () => {
    const session = "proxy-refuse";

    await seed(session, CANARY);

    const refused = [
      await receive(session, "acme/widget", pushBody([[ONE, TWO, "refs/heads/main"]])),
      await receive(session, "acme/widget", pushBody([[ONE, TWO, `${own(session)}-evil`]])),
      await receive(session, "acme/widget", pushBody([[ONE, ZERO, own(session)]])),
      await receive(
        session,
        "acme/widget",
        pushBody([
          [ONE, TWO, own(session)],
          [ONE, TWO, "refs/heads/main"],
        ]),
      ),
      await receive(session, "acme/widget", pushBody([[ONE, TWO, own(session)]]), {
        "content-encoding": "gzip",
      }),
      await receive(session, "acme/other", pushBody([[ONE, TWO, own(session)]])),
      await through(
        session,
        "https://github.com/acme/other.git/info/refs?service=git-upload-pack",
        {
          method: "GET",
        },
      ),
      await through(session, "https://github.com/acme/widget.git/info/refs?service=git-foo", {
        method: "GET",
      }),
    ];

    expect(refused.map((answer) => answer.status)).toStrictEqual(refused.map(() => 403));
    expect(refused.map((answer) => answer.text).join("")).not.toContain(CANARY);
    expect(await vault()).toStrictEqual(["active"]);
  });

  it("refuses a host or path that is not a git route", async () => {
    const session = "proxy-route";

    await seed(session, CANARY);

    const elsewhere = await through(session, "https://api.github.com/user", { method: "GET" });

    expect(elsewhere.status).toBe(404);
  });

  it("lets the session's own push through to the token step only while it ships", async () => {
    const session = "proxy-own";

    await seed(session, null);

    const push = async (host = "github.com") =>
      through(session, `https://${host}/acme/widget.git/git-receive-pack`, {
        method: "POST",
        headers: { "content-type": "application/x-git-receive-pack-request" },
        body: pushBody([[ONE, TWO, own(session)]]),
      });

    const early = await push();

    await shipping(session);

    const listed = await through(
      session,
      "https://github.com/ACME/widget.git/info/refs?service=git-receive-pack",
      { method: "GET" },
    );

    expect(early).toStrictEqual({
      status: 403,
      text: "raiden pushes when the session ships; use the ship tool\n",
    });
    expect((await push()).status).toBe(401);
    expect((await push(GIT_HOST)).status).toBe(401);
    expect(listed.status).toBe(401);
  });

  it("marks the vault refused only for the token GitHub refused", async () => {
    await seed("proxy-vault", "token-b");
    await home().refused("token-a");

    const afterOld = await vault();

    await home().refused("token-b");

    expect([afterOld, await vault()]).toStrictEqual([["active"], ["refused"]]);
  });

  it("answers PR calls without a token or a known session as 401, before any network", async () => {
    await seed("proxy-pr-tokenless", null);

    const answers = await Promise.all(
      ["proxy-pr-tokenless", "proxy-pr-unknown"].map(async (session) =>
        runInDurableObject(env.Session.getByName(session), async (_, state) => {
          const proxy = state.exports.GithubProxy({ props: { session } });

          return [
            await proxy.pullStatus(7),
            await proxy.markReady(7),
            await proxy.mergePull(7, ONE),
            await proxy.attach(7, { files: ["f1"] }),
          ];
        }),
      ),
    );

    expect(answers.flat()).toStrictEqual(
      Array.from({ length: 8 }, () => ({
        ok: false,
        status: 401,
        message: "No GitHub token is set",
      })),
    );
  });

  it("refuses a session Home doesn't know", async () => {
    const session = "proxy-unknown";

    await seed("proxy-someone-else", CANARY);

    const answer = await receive(session, "acme/widget", pushBody([[ONE, TWO, own(session)]]));

    expect(answer.status).toBe(403);
    expect(await vault()).toStrictEqual(["active"]);
  });
});

type Sent = { readonly method: string; readonly path: string; readonly body: string };

const recorded = (open: ReadonlyArray<unknown>, patched = 200) => {
  const sent: Array<Sent> = [];

  const send: Fetch = async (input, init) => {
    const method = init.method ?? "GET";

    const body = await new Response(init.body ?? null).text();

    sent.push({ method, path: new URL(input).pathname, body });

    if (method === "PATCH") {
      return new Response("{}", { status: patched });
    }

    return method === "GET"
      ? Response.json(open)
      : Response.json({ number: 8, html_url: "https://github.com/a/w/pull/8", head: { sha: ONE } });
  };

  return { send, sent };
};

describe("openPull", () => {
  const login = { repo: "acme/widget", token: CANARY };

  const words = { title: "Fix login", body: "It logs in.", base: "main" };

  const existing = (body: string | null) => ({
    number: 7,
    html_url: "https://github.com/a/w/pull/7",
    head: { sha: ONE },
    title: "Old title",
    body,
  });

  const found = { ok: true, number: 7, url: "https://github.com/a/w/pull/7", head: ONE };

  it("opens the pull request with the words it was given", async () => {
    const { send, sent } = recorded([]);

    expect(await openPull(send, "s", login, { ...words, was: "x" })).toStrictEqual({
      ...found,
      number: 8,
      url: "https://github.com/a/w/pull/8",
    });
    expect(sent.map((call) => call.method)).toStrictEqual(["GET", "POST"]);
    expect(sent[1]?.body).toBe(
      JSON.stringify({
        title: words.title,
        body: words.body,
        head: branchOf("s"),
        base: words.base,
      }),
    );
  });

  it("rewrites an open pull request only when its text is still what the agent read", async () => {
    const was = await wordsDigest("Old title", "line one\r\nline two\n");

    const same = recorded([existing("line one\nline two")]);

    const edited = recorded([existing("The owner's own words")]);

    const unread = recorded([existing("line one\nline two")]);

    expect(await openPull(same.send, "s", login, { ...words, was })).toStrictEqual(found);
    expect(await openPull(edited.send, "s", login, { ...words, was })).toStrictEqual(found);
    expect(await openPull(unread.send, "s", login, words)).toStrictEqual(found);
    expect(same.sent.map((call) => `${call.method} ${call.path}`)).toStrictEqual([
      "GET /repos/acme/widget/pulls",
      "PATCH /repos/acme/widget/pulls/7",
    ]);
    expect(same.sent[1]?.body).toBe(JSON.stringify({ title: words.title, body: words.body }));
    expect(edited.sent.map((call) => call.method)).toStrictEqual(["GET"]);
    expect(unread.sent.map((call) => call.method)).toStrictEqual(["GET"]);
  });

  it("treats a missing description as empty, and a refused rewrite never fails the ship", async () => {
    const refused = recorded([existing(null)], 403);

    const was = await wordsDigest("Old title", "");

    expect(await openPull(refused.send, "s", login, { ...words, was })).toStrictEqual(found);
    expect(refused.sent.map((call) => call.method)).toStrictEqual(["GET", "PATCH"]);
  });
});
