import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Automation } from "../protocol/automation.ts";
import type { SessionKind } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import { openCrewTrigger } from "./crew-trigger.ts";
import { openDesk } from "./desk.ts";

const running = Ui.cases.running_turn.make({});
const settled = Ui.cases.settled.make({});
const ready = Ui.cases.ready.make({});
const waiting = Ui.cases.waiting.make({ question: "Which option?", call: "choice" });

const rule = (crew: ReadonlyArray<string> = ["a", "b"], reports = false) =>
  ({
    id: "crew-rule",
    target: "captain",
    revision: 1,
    name: "Crew summary",
    prompt: "Summarize the crew's work",
    days: "daily",
    weekday: 1,
    time: "00:00",
    zone: "UTC",
    choice: { provider: "bedrock", model: "openai.gpt-oss-20b-1:0", effort: "high" },
    creator: null,
    editor: null,
    private: false,
    next: null,
    failures: 0,
    when: reports ? { crew, reports: true } : { crew },
    then: "notify",
  }) satisfies Automation;

const home = (name: string) => env.Home.getByName(`crew-trigger-${name}`);

const seed = (sql: SqlStorage) => {
  const insert = (id: string, parent: string | null, kind: SessionKind, ui: Ui = running) =>
    sql.exec(
      "INSERT INTO sessions(id,repo,prompt,rev,ui,updated,kind,parent) VALUES(?,'','Work',1,?,0,?,?)",
      id,
      JSON.stringify(ui),
      kind,
      parent,
    );

  insert("root", null, "captain", ready);
  insert("captain", "root", "captain", ready);
  insert("a", "captain", "session");
  insert("b", "captain", "subagent");
  insert("grandchild", "a", "subagent");
  insert("unrelated", "root", "session");
  sql.exec("INSERT INTO creates (id,key,body) VALUES ('a','spawn:captain:a','assignment')");
};

type Fixture = {
  sql: SqlStorage;
  crew: ReturnType<typeof openCrewTrigger>;
  capture: (input: Automation) => boolean;
  publish: (id: string, rev: number, ui: Ui) => void;
};

const withHome = (name: string, run: (f: Fixture) => void) =>
  runInDurableObject(home(name), (instance, state) => {
    const { sql } = state.storage;
    const crew = openCrewTrigger(sql, (id) => instance.crewMeta("root", id) ?? undefined);
    run({
      sql,
      crew,
      capture: (input) => state.storage.transactionSync(() => crew.capture(input)),
      publish: (id, rev, ui) => {
        instance.publish(id, { rev, ui });
      },
    });
  });

describe("crew trigger", () => {
  it("captures only a nonempty set of distinct live direct children", async () => {
    await withHome("scope", ({ sql, capture, crew, publish }) => {
      seed(sql);
      publish("b", 2, Ui.cases.deleted.make({}));

      for (const ids of [[], ["a", "a"], ["captain"], ["grandchild"], ["unrelated"], ["b"]]) {
        expect(capture(rule(ids))).toBe(false);
      }

      expect(crew.check(rule(["a"]))).toBe("invalid");
      expect(capture(rule(["a"]))).toBe(true);
      expect(crew.check(rule(["a"]))).toBe("waiting");
    });
  });

  it("rolls back the frozen group with a failed rule creation", async () => {
    await runInDurableObject(home("rollback"), (instance, state) => {
      const { sql } = state.storage;
      seed(sql);
      const crew = openCrewTrigger(sql, (id) => instance.crewMeta("root", id) ?? undefined);

      expect(() =>
        state.storage.transactionSync(() => {
          expect(crew.capture(rule())).toBe(true);
          throw new Error("Creation failed");
        }),
      ).toThrow("Creation failed");
      expect(crew.check(rule())).toBe("invalid");
      expect(state.storage.transactionSync(() => crew.capture(rule(["b"])))).toBe(true);
    });
  });

  it("persists the frozen group and waits for all published terminal states", async () => {
    await withHome("publish", ({ sql, capture, crew, publish }) => {
      seed(sql);
      expect(capture(rule())).toBe(true);
      expect(crew.check(rule())).toBe("waiting");
      publish("a", 2, Ui.cases.pr_open.make({ number: 7 }));
      publish("b", 2, waiting);
      openDesk(sql).brief("b", "progress", { title: "Done", body: "Done", tone: "done" }, 1);
      expect(crew.check(rule())).toBe("waiting");
    });

    await evictDurableObject(home("publish"));

    await withHome("publish", ({ crew, publish }) => {
      expect(crew.check(rule(["b", "a"]))).toBe("waiting");
      publish("b", 3, settled);
      expect(crew.check({ ...rule(), revision: 2 })).toBe("ready");
    });
  });

  it("does not recapture during replay, even after reassignment", async () => {
    await withHome("reassignment", ({ sql, capture, crew }) => {
      seed(sql);
      expect(capture(rule())).toBe(true);
      expect(capture(rule(["b", "a"]))).toBe(true);
      expect(capture(rule(["a"]))).toBe(false);
      expect(crew.check(rule())).toBe("waiting");

      sql.exec("UPDATE creates SET key = 'spawn:captain:a2' WHERE id = 'a'");
      expect(capture(rule())).toBe(false);
      sql.exec("UPDATE creates SET key = 'spawn:captain:a' WHERE id = 'a'");
      expect(crew.check(rule())).toBe("invalid");
    });
  });

  it("invalidates a completed member reopening even without a registration key", async () => {
    await withHome("reopened", ({ sql, capture, crew, publish }) => {
      seed(sql);
      expect(capture(rule())).toBe(true);
      publish("b", 2, settled);
      expect(crew.check(rule())).toBe("waiting");
      publish("b", 3, running);
      expect(crew.check(rule())).toBe("invalid");
      publish("a", 4, settled);
      publish("b", 4, settled);
      expect(crew.check(rule())).toBe("invalid");
    });
  });

  it.each([
    "DELETE FROM sessions WHERE id = 'b'",
    "UPDATE sessions SET parent = 'a' WHERE id = 'b'",
    "UPDATE sessions SET rev = 0 WHERE id = 'b'",
  ])("invalidates a changed child even when another child is waiting: %s", async (change) => {
    await withHome(
      `changed-${change.split(" ")[0]}-${change.includes("rev")}`,
      ({ sql, capture, crew }) => {
        seed(sql);
        expect(capture(rule())).toBe(true);
        sql.exec(change);
        expect(crew.check(rule())).toBe("invalid");
      },
    );
  });

  it("drops only the requested rule and ignores non-crew rules", async () => {
    await withHome("drop", ({ sql, capture, crew }) => {
      seed(sql);
      const { when: _crew, ...ordinary } = rule();
      const another = { ...rule(), id: "other-rule" };
      expect(capture(ordinary)).toBe(true);
      expect(crew.check(ordinary)).toBe("ready");
      expect(capture(rule())).toBe(true);
      expect(capture(another)).toBe(true);
      crew.drop(rule().id);
      crew.drop(rule().id);
      expect(crew.check(rule())).toBe("invalid");
      expect(crew.check(another)).toBe("waiting");
    });
  });

  it("initializes the crew evidence table with the shared columns", async () => {
    await withHome("evidence-schema", ({ sql }) => {
      expect(
        sql
          .exec("PRAGMA table_info(crew_evidence)")
          .toArray()
          .map((column) => [column.name, column.type, column.pk]),
      ).toEqual([
        ["child", "TEXT", 1],
        ["parent", "TEXT", 0],
        ["operation", "TEXT", 0],
        ["accepted", "INTEGER", 0],
      ]);
    });
  });

  it("previews new and frozen capture with the same checks and no writes", async () => {
    await withHome("preview", ({ sql, capture, crew }) => {
      seed(sql);
      const count = () => Number(sql.exec("SELECT count(*) AS n FROM automation_crew").one().n);

      expect(crew.capture(rule(), true)).toBe(true);
      expect(crew.capture(rule(["a", "b"], true), true)).toBe(false);
      expect(crew.capture(rule(["captain"]), true)).toBe(false);
      expect(count()).toBe(0);

      sql.exec("INSERT INTO creates (id,key,body) VALUES ('b','spawn:captain:b','assignment')");
      expect(crew.capture(rule(["a", "b"], true), true)).toBe(true);
      expect(count()).toBe(0);

      expect(capture(rule())).toBe(true);
      sql.exec("UPDATE creates SET key='spawn:captain:a2' WHERE id='a'");
      expect(crew.capture(rule(), true)).toBe(false);
      expect(
        Number(sql.exec("SELECT invalid FROM automation_crew WHERE id=?", rule().id).one().invalid),
      ).toBe(0);
      expect(capture(rule())).toBe(false);
      expect(
        Number(sql.exec("SELECT invalid FROM automation_crew WHERE id=?", rule().id).one().invalid),
      ).toBe(1);
    });
  });

  it("waits for matching accepted assignment reports instead of terminal states", async () => {
    await withHome("reports", ({ sql, capture, crew, publish }) => {
      seed(sql);
      sql.exec("INSERT INTO creates (id,key,body) VALUES ('b','spawn:captain:b','assignment')");
      const reported = rule(["a", "b"], true);
      expect(capture(reported)).toBe(true);

      publish("a", 2, settled);
      publish("b", 2, settled);
      expect(crew.check(reported)).toBe("waiting");

      sql.exec(
        "INSERT INTO crew_evidence (child,parent,operation,accepted) VALUES ('a','captain','spawn:captain:a',0)",
      );
      expect(crew.check(reported)).toBe("waiting");
      sql.exec("UPDATE crew_evidence SET operation='spawn:captain:a', accepted=0 WHERE child='a'");
      expect(crew.check(reported)).toBe("waiting");
      sql.exec("UPDATE crew_evidence SET accepted=1 WHERE child='a'");
      expect(crew.check(reported)).toBe("waiting");
      sql.exec(
        "INSERT INTO crew_evidence (child,parent,operation,accepted) VALUES ('b','captain','spawn:captain:b',0)",
      );
      expect(crew.check(reported)).toBe("waiting");
      sql.exec("UPDATE crew_evidence SET parent='captain', accepted=4 WHERE child='b'");
      expect(crew.check(reported)).toBe("ready");
    });
  });

  it("accepts report evidence while children are still running and rejects reassignment", async () => {
    await withHome("reports-drain", ({ sql, capture, crew }) => {
      seed(sql);
      sql.exec("INSERT INTO creates (id,key,body) VALUES ('b','spawn:captain:b','assignment')");
      const reported = rule(["a", "b"], true);
      expect(capture(reported)).toBe(true);
      sql.exec(
        "INSERT INTO crew_evidence (child,parent,operation,accepted) VALUES ('a','captain','spawn:captain:a',2),('b','captain','spawn:captain:b',3)",
      );
      expect(crew.check(reported)).toBe("ready");

      sql.exec("UPDATE creates SET key='spawn:captain:a2' WHERE id='a'");
      expect(crew.check(reported)).toBe("invalid");
    });
  });

  it("pins the current send and retires it on reassignment even if registration is unchanged", async () => {
    await withHome("reports-send", ({ sql, capture, crew }) => {
      seed(sql);
      sql.exec("INSERT INTO crew_evidence VALUES ('a','captain','send:current',0)");
      const reported = rule(["a"], true);
      expect(capture(reported)).toBe(true);
      expect(crew.check(reported)).toBe("waiting");
      sql.exec("UPDATE crew_evidence SET accepted=5");
      expect(crew.check(reported)).toBe("ready");
      sql.exec("UPDATE crew_evidence SET operation='send:new',accepted=6");
      expect(crew.check(reported)).toBe("invalid");
    });
  });

  it("rejects reports capture without a nonempty operation for every direct child", async () => {
    await withHome("reports-operation", ({ sql, capture, crew }) => {
      seed(sql);
      const reported = rule(["a"], true);
      expect(crew.capture(reported, true)).toBe(true);
      expect(capture(reported)).toBe(true);
      expect(crew.check(reported)).toBe("waiting");

      sql.exec("UPDATE creates SET key='   ' WHERE id='a'");
      expect(capture({ ...reported, id: "other-rule" })).toBe(false);
    });
  });
});
