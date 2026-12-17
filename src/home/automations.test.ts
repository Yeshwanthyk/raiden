import { evictDurableObject, runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { nextCheck } from "../protocol/automation.ts";
import type { AutomationArgs, AutomationView } from "../protocol/automation.ts";
import type { DeskView } from "../protocol/desk.ts";
import { Ui } from "../session/state.ts";
import { OWNER } from "./object.ts";
import { openVault } from "./vault.ts";

const ORIGIN = "https://raiden.test";
const home = () => env.Home.getByName(OWNER);

const create = {
  action: "create",
  name: "Morning release check",
  prompt: "Report release failures",
  days: "weekdays",
  time: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString().slice(11, 16),
  zone: "UTC",
  model: "bedrock/openai.gpt-oss-20b-1:0",
  effort: "high",
  target: "release",
} satisfies AutomationArgs;

const send = (args: AutomationArgs, key: string = crypto.randomUUID()) =>
  SELF.fetch(ORIGIN + "/api/automations", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(args),
  });

const command = async (args: AutomationArgs, key?: string) => {
  const response = await send(args, key);
  const data: AutomationView = await response.json();
  expect(response.status, JSON.stringify(data)).toBe(200);

  return data;
};

const seed = async () => {
  const response = await SELF.fetch(ORIGIN + "/api/models/keys/bedrock", {
    method: "PUT",
    body: JSON.stringify({ key: "bedrock-fixture-only", region: "us-west-2" }),
  });

  expect(response.status).toBe(200);
  await response.text();
  await runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec("DELETE FROM automation_requests");
    state.storage.sql.exec("DELETE FROM automation_runs");
    state.storage.sql.exec("DELETE FROM automations");

    for (const [id, kind, parent] of [
      ["release", "captain", null],
      ["other", "captain", null],
      ["build", "session", "release"],
      ["worker", "subagent", "release"],
    ] as const) {
      state.storage.sql.exec(
        "INSERT OR REPLACE INTO sessions(id,repo,prompt,rev,ui,updated,kind,parent) VALUES(?,'','Check release',0,?,0,?,?)",
        id,
        JSON.stringify(Ui.cases.ready.make({})),
        kind,
        parent,
      );
    }
  });
};

const ruleOf = (view: AutomationView) => {
  const rule = view.entries[0]?.rule;

  if (!rule) {
    throw new Error("Missing automation");
  }

  return rule;
};

const fire = async (id: string, late = 250) =>
  runInDurableObject(home(), async (instance, state) => {
    const at = Date.now() - late;
    state.storage.sql.exec(
      "UPDATE automations SET due=?,data=json_set(data,'$.next',?) WHERE id=?",
      at,
      at,
      id,
    );
    await instance.alarm();
  });

const finished = async (id: string, status: string) =>
  vi.waitFor(
    async () => {
      const data = await command({ action: "inspect", id });
      expect(data.runs[0]?.status, JSON.stringify(data.runs[0])).toBe(status);

      return data;
    },
    { timeout: 1350 },
  );

describe("scheduled checks", () => {
  it("keeps wall time through DST, weekends and half-hour offsets", () => {
    const rule = { days: "weekdays", time: "09:00", zone: "America/New_York", weekday: 1 } as const;
    expect(nextCheck(rule, Date.parse("2026-03-06T14:00Z"))).toBe(Date.parse("2026-03-09T13:00Z"));
    expect(
      nextCheck({ ...rule, zone: "Asia/Kolkata", days: "weekly" }, Date.parse("2026-03-06T14:00Z")),
    ).toBe(Date.parse("2026-03-09T03:30Z"));
    expect(nextCheck({ ...rule, zone: "Invalid/Zone" }, 0)).toBeNull();
  });
  it("calls the saved provider, links one brief, and preserves the receipt across retries and edits", async () => {
    await seed();
    const rule = ruleOf(await command(create, "create"));
    expect(ruleOf(await command(create, "create"))).toEqual(rule);
    const clash = await send({ ...create, name: "different" }, "create");
    expect(clash.status).toBe(409);
    await clash.text();
    const { id, revision } = rule;
    const request = { action: "run", id, revision } as const;
    const { receipt } = await command(request, "run");
    const data = await finished(id, "posted");
    expect(data.runs[0]).toMatchObject({
      id: receipt,
      choice: { effort: "high" },
      actual: create.model,
      brief: "release:automation:" + id + ":" + receipt,
    });
    const desk: DeskView = await (await SELF.fetch(ORIGIN + "/api/desk")).json();
    expect(desk.briefs.map((b) => b.id)).toEqual([data.runs[0]?.brief]);
    const replay = await command(request, "run");
    expect(replay.runs).toEqual(data.runs);
    expect(ruleOf(replay).next).toBe(rule.next);
    await command(request, "check-again");
    const repeat = await finished(id, "quiet");
    expect(repeat.runs[0]).toMatchObject({
      detail: "Already covered on Desk.",
      brief: data.runs[0]?.brief,
    });
    await fire(id);
    const unchanged = await finished(id, "quiet");
    expect(unchanged.runs[0]).toMatchObject({
      actual: null,
      trigger: "scheduled",
      detail: "No change since the last check.",
    });

    const edited = await command({
      action: "edit",
      id,
      revision,
      effort: "low",
      prompt: "quiet-check",
    });

    expect(edited.runs[1]?.choice.effort).toBe("high");
    expect((await send(request)).status).toBe(409);
    await fire(id);
    expect((await finished(id, "quiet")).runs[0]).toMatchObject({
      choice: { effort: "low" },
      actual: create.model,
    });
  });
  it("keeps the schedule and receipt after Home eviction", async () => {
    const stub = env.Home.getByName("evicted-checks");
    await runInDurableObject(stub, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO sessions(id,repo,prompt,rev,ui,updated,kind) VALUES('release','','Check release',0,?,0,'captain')",
        JSON.stringify(Ui.cases.ready.make({ screening: "pending" })),
      );
    });

    const saved = await stub.automation(
      null,
      { ...create, model: "cloudflare/@cf/openai/gpt-oss-20b" },
      "save",
    );

    if ("error" in saved) {
      throw new Error(saved.error);
    }

    const { id, revision } = ruleOf(saved);
    const args = { action: "run", id, revision } as const;
    const first = await stub.automation(null, args, "run");
    await evictDurableObject(stub);
    const replay = await env.Home.getByName("evicted-checks").automation(null, args, "run");
    expect.assert(!("error" in first));
    expect(replay).toMatchObject({
      receipt: first.receipt,
      runs: [{ id: first.receipt, status: "skipped" }],
      entries: [{ rule: ruleOf(saved) }],
    });
  });
  it("lets a live Captain create a check on a different model through the registered tool", async () => {
    await seed();
    const args = { ...create, target: "captain-check", prompt: "quiet-check" };

    const response = await SELF.fetch(ORIGIN + "/api/sessions", {
      method: "POST",
      headers: { "idempotency-key": "captain-check" },
      body: JSON.stringify({
        id: "captain-check",
        kind: "captain",
        title: "Release",
        model: { provider: "bedrock", model: "global.anthropic.claude-sonnet-5" },
        text: "call automation " + JSON.stringify(args),
      }),
    });

    expect(response.status, await response.text()).toBe(202);
    await vi.waitFor(
      async () => {
        const view = await command({ action: "list" });
        expect(view.entries[0]?.rule).toMatchObject({
          target: "captain-check",
          creator: "captain-check",
          choice: { provider: "bedrock", model: "openai.gpt-oss-20b-1:0", effort: "high" },
        });
      },
      { timeout: 3500 },
    );
  });
  it("prevents overlap and late delivery after a cancellation", async () => {
    await seed();
    const { id, revision, next } = ruleOf(await command({ ...create, prompt: "hold-check" }));
    const request = { action: "run", id, revision } as const;
    const { receipt } = await command(request);
    expect.assert(receipt !== null);

    try {
      const overlap = await command(request);
      expect(overlap.runs[0]).toMatchObject({
        status: "skipped",
        detail: "Another check is running for this target.",
      });
      const stopped = await command({ action: "cancel", id, revision, run: receipt });
      expect(stopped.runs[1]?.status).toBe("cancelled");
      expect(ruleOf(stopped).next).toBe(next);
    } finally {
      await runInDurableObject(env.Session.getByName("release"), async () => {
        await fetch("https://model.raiden.test/release/hold-check", { method: "POST" });
      });
    }

    const one = await command({ action: "inspect", id, run: receipt });
    expect(one.runs).toHaveLength(1);
    expect(one.runs[0]).toMatchObject({ status: "cancelled", brief: null });
  });
  it("pauses after three failed checks and links the one warning", async () => {
    await seed();
    const { id, revision } = ruleOf(await command(create));
    const drop = await SELF.fetch(ORIGIN + "/api/models/keys/bedrock", { method: "DELETE" });
    expect(drop.status).toBe(200);

    for (let i = 0; i < 3; i++) {
      await command({ action: "run", id, revision });
    }

    const failed = await finished(id, "failed");
    expect(ruleOf(failed)).toMatchObject({ failures: 3, next: null });
    expect(failed.runs.map((r) => r.actual)).toEqual([null, null, null]);
    expect(failed.runs.filter((r) => r.brief)).toHaveLength(1);
    expect((await send({ action: "resume", id, revision })).status).toBe(409);
  });
  it("expires a lost claim without dispatching another call", async () => {
    await seed();
    const { id, revision } = ruleOf(await command(create));
    await home().publish("release", { rev: 1, ui: Ui.cases.ready.make({ screening: "pending" }) });
    const args = { action: "run", id, revision } as const;
    const { receipt } = await command(args, "interrupted");
    expect.assert(receipt !== null);
    await runInDurableObject(home(), async (instance, state) => {
      state.storage.sql.exec(
        "UPDATE automation_runs SET deadline=1,data=json_set(data,'$.status','running','$.finished',NULL) WHERE id=?",
        receipt,
      );
      await instance.alarm();
    });
    const replay = await command(args, "interrupted");
    expect(replay.runs).toMatchObject([{ id: receipt, status: "unknown", actual: null }]);
  });
  it("enforces the calling Captain, Thread, owner-only rules and model constraints", async () => {
    await seed();
    const created = await home().automation("release", { ...create, target: "build" }, "call-1");

    if ("error" in created) {
      throw new Error(created.error);
    }

    const { id, revision, creator } = ruleOf(created);
    expect(creator).toBe("release");
    expect(await home().automation("build", { action: "inspect", id }, null)).toMatchObject({
      selected: id,
    });

    for (const actor of ["other", "worker"]) {
      expect(await home().automation(actor, { action: "inspect", id }, null)).toHaveProperty(
        "error",
      );
      expect(
        await home().automation(actor, { action: "pause", id, revision }, "attempt"),
      ).toHaveProperty("error");
    }

    expect(await home().automation("build", create, "attempt")).toHaveProperty("error");
    await command({ action: "edit", id, revision, private: true });
    expect(await home().automation("release", { action: "list" }, null)).toMatchObject({
      entries: [],
    });
    expect(await home().automation("build", { action: "inspect", id }, null)).toHaveProperty(
      "error",
    );
    expect((await send({ ...create, effort: "max" })).status).toBe(409);
    expect((await send({ ...create, model: "missing/model" })).status).toBe(409);
    expect((await send({ ...create, zone: "Missing/Time" })).status).toBe(409);
  });
  it("shares the alarm with login and persists skips and paged history without waking a waiting target", async () => {
    await seed();

    const poll = await runInDurableObject(home(), (_, state) => {
      const vault = openVault(state.storage.sql);
      vault.wait(
        { deviceAuthId: "pending", userCode: "test", intervalMs: 30_000 },
        Date.now() + 60_000,
      );

      return vault.pending()?.poll_at;
    });

    const { id, revision, next } = ruleOf(await command(create));
    const alarm = () => runInDurableObject(home(), async (_, state) => state.storage.getAlarm());
    expect(await alarm()).toBe(Math.min(poll ?? Infinity, next ?? Infinity));
    await SELF.fetch(ORIGIN + "/api/models/chatgpt", { method: "DELETE" });
    expect(await alarm()).toBe(next);
    await fire(id, 700_000);
    expect((await finished(id, "skipped")).runs[0]?.detail).toContain("ten-minute");
    await home().publish("release", { rev: 1, ui: Ui.cases.ready.make({ screening: "pending" }) });

    for (let i = 0; i < 20; i++) {
      await command({ action: "run", id, revision });
    }

    const recent = await finished(id, "skipped");
    expect(recent.runs).toHaveLength(20);
    expect(recent.runs[0]?.detail).toContain("waiting");
    expect(
      (await command({ action: "inspect", id, before: recent.before ?? 0 })).runs,
    ).toHaveLength(1);
    const paused = ruleOf(await command({ action: "pause", id, revision }));
    expect(await alarm()).toBeNull();
    expect((await send({ action: "run", id, revision: paused.revision })).status).toBe(409);
    const resumed = ruleOf(await command({ action: "resume", id, revision: paused.revision }));
    expect(await alarm()).toBe(resumed.next);
    await command({ action: "delete", id, revision: resumed.revision });
    expect((await command({ action: "list" })).entries).toEqual([]);
  });
});
