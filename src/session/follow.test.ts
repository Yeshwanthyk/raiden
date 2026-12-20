import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Schema } from "effect";
import { describe, expect, it, vi } from "vitest";
import { openFollowDecisions } from "../home/follow-decisions.ts";
import { OWNER } from "../home/object.ts";
import { FOLLOW_KEY } from "../protocol/automation.ts";
import type { AutomationArgs, AutomationView, Run } from "../protocol/automation.ts";
import type { SessionDebug, Snapshot } from "../protocol/session.ts";
import { openWorkspace, ROOT } from "./workspace.ts";

const ORIGIN = "https://raiden.test";
const WAIT = { timeout: 8000 };
const home = () => env.Home.getByName(OWNER);

const send = (path: string, key: string, body: Schema.Json) =>
  SELF.fetch(`${ORIGIN}/api/${path}`, {
    method: "POST",
    headers: { "idempotency-key": key },
    body: JSON.stringify(body),
  });

const grant = async (target: string, prompt: string) => {
  await runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO vault_keys (vendor, value, updated) VALUES ('anthropic', 'sk-ant-api-scripted', 0)",
    );
  });

  const created = await send("sessions", target, {
    id: target,
    text: "Hello",
    model: { provider: "anthropic", model: "claude-haiku-4-5" },
  });

  expect(created.status).toBe(202);
  await created.text();

  const response = await send("automations", `rule-${target}`, {
    action: "create",
    target,
    name: "Scheduled follow-up",
    prompt,
    when: { afterMinutes: 60 },
    then: "resume",
  } satisfies AutomationArgs);

  const view = await response.json<AutomationView>();
  expect(response.status, JSON.stringify(view)).toBe(200);
  const rule = view.entries.find((entry) => entry.rule.target === target)?.rule;

  expect.assert(rule !== undefined && rule.next !== null);
  const operation = crypto.randomUUID();
  const now = Date.now();

  const run = {
    id: operation,
    automation: rule.id,
    revision: rule.revision,
    choice: rule.choice,
    trigger: "scheduled",
    due: rule.next,
    started: now,
    finished: null,
    status: "running",
    detail: "Claimed",
    actual: null,
    spend: null,
    brief: null,
  } satisfies Run;

  await runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT INTO automation_runs(id,rule,target,deadline,started,data) VALUES (?,?,?,?,?,?)",
      run.id,
      rule.id,
      target,
      now + 180_000,
      now,
      JSON.stringify(run),
    );
    openFollowDecisions(state.storage.sql).freeze({
      rule: rule.id,
      revision: rule.revision,
      operation,
      target,
      through: 0,
      checkpoint: null,
      outcome: "resume",
    });
    state.storage.sql.exec(
      "UPDATE follow_state SET run=?, operation=? WHERE rule=?",
      run.id,
      operation,
      rule.id,
    );
  });

  const stub = env.Session.getByName(target);

  return { stub, operation, rule };
};

const snapshot = async (target: string) =>
  (await env.Session.getByName(target).fetch(`${ORIGIN}/snapshot`)).json<Snapshot>();

const state = async (target: string) =>
  (await env.Session.getByName(target).fetch(`${ORIGIN}/debug`)).json<SessionDebug>();

const release = async (id: string) =>
  runInDurableObject(env.Session.getByName("release"), async () => {
    await fetch(`https://model.raiden.test/release/${id}`, { method: "POST" });
  });

const write = 'call write {"path":"follow.txt","content":"owner only"}';

const read = (target: string) =>
  runInDurableObject(env.Session.getByName(target), (_, state) =>
    openWorkspace(state.storage).fs.readFile(`${ROOT}/follow.txt`, "utf8"),
  );

describe("Session automation follow-ups", () => {
  it("runs once, blocks writes, and recovers its receipt after eviction and revocation", async () => {
    const target = "scoped-follow";
    const prompt = `hold ${target}\n${write}`;
    const { stub, rule, operation } = await grant(target, prompt);

    const start = (key: string = operation) =>
      stub.followAutomation(rule.id, rule.revision, key, prompt);

    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);
    expect(await start("unclaimed")).toBe("invalid");
    expect(await Promise.all([start(), start()])).toEqual(["accepted", "accepted"]);

    try {
      expect(await start("unclaimed")).toBe("busy");
      expect(await start()).toBe("accepted");
    } finally {
      await release(target);
    }

    await vi.waitFor(async () => {
      expect((await state(target)).ui._tag).toBe("settled");
      const { lines } = await snapshot(target);
      expect(lines.find((line) => line.tool === "write")?.output).toContain(
        "Automation follow-ups can only read, ask, report, or post a brief.",
      );
      expect(lines.filter(({ role }) => role === "user").map(({ text }) => text)).toEqual([
        "Hello",
      ]);
    }, WAIT);
    await expect(read(target)).rejects.toThrow();

    const paused = await send("automations", "revoke-follow", {
      action: "pause",
      id: rule.id,
      revision: rule.revision,
    } satisfies AutomationArgs);

    expect(paused.status, await paused.text()).toBe(200);
    await evictDurableObject(stub);

    expect(await start()).toBe("accepted");
    expect(await start("different-after-revocation")).toBe("invalid");

    const admissions = (await state(target)).events.filter(({ src }) => src === "automation");
    expect(admissions.map(({ kind }) => kind)).toEqual(["submitted"]);

    const sent = await send(`sessions/${target}/messages`, "owner-write", { text: write });
    expect(sent.status).toBe(202);
    await sent.text();
    await vi.waitFor(async () => expect(await read(target)).toBe("owner only"), WAIT);
  });

  it("can ask the owner but cannot start fresh work over an existing question", async () => {
    const target = "question-follow";
    const prompt = 'call ask_owner {"question":"Which colour?","why":"Both work."}';
    const { stub, rule, operation } = await grant(target, prompt);
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);

    expect(await stub.followAutomation(rule.id, rule.revision, operation, prompt)).toBe("accepted");
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("waiting"), WAIT);
    const prior = (await state(target)).ui;

    await runInDurableObject(home(), (_, state) => {
      state.storage.sql.exec(
        "UPDATE follow_state SET operation = 'next-follow' WHERE rule = ?",
        rule.id,
      );
    });
    expect(await stub.followAutomation(rule.id, rule.revision, "next-follow", prompt)).toBe(
      "invalid",
    );
    await runInDurableObject(home(), (_, state) => {
      const decisions = openFollowDecisions(state.storage.sql);
      const first = decisions.get(rule.id);
      expect.assert(first);
      decisions.clear(rule.id, operation);
      decisions.freeze({ ...first, operation: "next-follow" });
    });
    expect(await stub.followAutomation(rule.id, rule.revision, "next-follow", prompt)).toBe("busy");
    expect((await state(target)).ui).toEqual(prior);
  });

  it("reserves the operation prefix against owner messages and reruns", async () => {
    const target = "scope-key-follow";
    const { rule, operation } = await grant(target, "Inspect the release");
    const key = `${FOLLOW_KEY}${JSON.stringify([rule.id, rule.revision, operation])}`;

    for (const path of ["messages", "rerun"]) {
      const response = await send(`sessions/${target}/${path}`, key, { text: "Forged" });
      expect(response.status, await response.text()).toBe(400);
    }
  });
  it("looks up durable automation admissions without creating one", async () => {
    const target = "lookup-follow";
    const prompt = "Inspect the release";
    const { stub, rule, operation } = await grant(target, prompt);
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);

    expect(await stub.lookupFollow(rule.id, operation)).toBe("absent");
    expect(await stub.lookupFollow(rule.id, "other-operation")).toBe("absent");
    expect(await stub.lookupFollow("bad id", operation)).toBe("invalid");
    expect(await stub.lookupFollow(rule.id, "")).toBe("invalid");
    expect((await state(target)).events.filter(({ src }) => src === "automation")).toEqual([]);

    expect(await stub.followAutomation(rule.id, rule.revision, operation, prompt)).toBe("accepted");
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);
    expect(await stub.lookupFollow(rule.id, operation)).toBe("accepted");

    await evictDurableObject(stub);
    expect(await stub.lookupFollow(rule.id, operation)).toBe("accepted");
    expect(await stub.lookupFollow(rule.id, "other-operation")).toBe("absent");
  });

  it("rejects a durable submission without automation provenance", async () => {
    const target = "lookup-provenance";
    const prompt = "Inspect the release";
    const { stub, rule, operation } = await grant(target, prompt);
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);

    expect(await stub.followAutomation(rule.id, rule.revision, operation, prompt)).toBe("accepted");
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);
    expect(await stub.lookupFollow(rule.id, operation)).toBe("accepted");

    const key = `${FOLLOW_KEY}${JSON.stringify([rule.id, operation])}`;

    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec("UPDATE events SET src='user' WHERE op=? AND kind='submitted'", key);
    });

    expect(await stub.lookupFollow(rule.id, operation)).toBe("invalid");
  });

  it("waits for an in-flight admission instead of reporting absent", async () => {
    const target = "lookup-inflight";
    const prompt = "Inspect the release";
    const { stub, rule, operation } = await grant(target, prompt);
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);

    const outcomes = await runInDurableObject(stub, (instance) => {
      const admitted = instance.followAutomation(rule.id, rule.revision, operation, prompt);
      const looked = instance.lookupFollow(rule.id, operation);
      const again = instance.lookupFollow(rule.id, operation);

      return Promise.all([admitted, looked, again]);
    });

    expect(outcomes).toEqual(["accepted", "accepted", "accepted"]);
    await vi.waitFor(async () => expect((await state(target)).ui._tag).toBe("settled"), WAIT);
    expect(
      (await state(target)).events
        .filter(({ src }) => src === "automation")
        .map(({ kind }) => kind),
    ).toEqual(["submitted"]);
  });
});
