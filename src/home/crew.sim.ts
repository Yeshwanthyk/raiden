import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { openLog } from "../session/log.ts";
import { Event, Ui } from "../session/state.ts";

const workloads = [
  { crew: 2, other: 24, turns: 32, cycles: 192 },
  { crew: 16, other: 4096, turns: 2048, cycles: 128 },
  { crew: 128, other: 4096, turns: 2048, cycles: 128 },
];

const seed = (sql: SqlStorage, { crew, other, turns }: (typeof workloads)[number]) => {
  const log = openLog(sql);

  for (let i = 0; i <= crew + other; i++) {
    const root = i === 0 || i > crew;
    const parent = i % 2 === 1 ? "s0" : `s${i - 1}`;
    const ui = i === 2 ? Ui.cases.running_turn.make({}) : Ui.cases.ready.make({});
    const kind = parent === "s0" ? "session" : "subagent";
    sql.exec(
      "INSERT INTO sessions (id, repo, prompt, rev, ui, updated, parent, kind, settled) VALUES (?, 'x/repo', 'Check the result', ?, ?, ?, ?, ?, ?)",
      `s${i}`,
      i,
      JSON.stringify(ui),
      i,
      root ? null : parent,
      root ? "captain" : kind,
      i > 2 ? 1 : 0,
    );
  }

  for (let i = 0; i < turns; i++) {
    const operationId = i % 8 === 0 ? `owner-${i}` : `subagent-report:${i}`;
    log.append(
      [Event.cases.submitted.make({ operationId }), Event.cases.turn_ended.make({ operationId })],
      "user",
      operationId,
    );
  }

  return log;
};

it.each(workloads.flatMap((work) => [false, true].map((churn) => ({ ...work, churn }))))(
  "simulates $crew descendants and $turns submissions with churn $churn",
  async (work) => {
    const stub = env.Home.getByName(`sim-${work.crew}-${work.churn}`);

    const timing = await runInDurableObject(stub, (home, state) => {
      const log = seed(state.storage.sql, work);

      const queries = Array.from({ length: 12 }, (_, i) =>
        i % 4 === 3 ? work.crew + 1 : ((i * 13) % work.crew) + 1,
      );

      const expected = Array.from({ length: work.crew }, (_, i) => `s${work.crew - i}`).join(",");
      const owner = [8, 16, 24].map((n) => `owner-${work.turns - n}`).join(",");

      const after = ["s1", ...expected.split(",").slice(0, -1)].join(",");
      let rev = 10_000;

      const checks = {
        target: () =>
          queries.every(
            (n) => (home.crewMeta("s0", `s${n}`)?.id ?? null) === (n <= work.crew ? `s${n}` : null),
          ),
        list: () =>
          home
            .crew("s0")
            .map((row) => row.id)
            .join(",") === (rev === 10_000 ? expected : after),
        gate: () => {
          const result = home.settleCrew("s0", "s1", true);

          return !result.ok && result.detail.includes("s2 is still working");
        },
        brief: () => {
          const keys = log.ownerKeys().slice(0, 3);

          return keys.join(",") === owner;
        },
      };

      const cycle = () => {
        if (work.churn) {
          rev++;
          home.publish("s1", { rev, ui: Ui.cases.ready.make({ screening: `check-${rev}` }) });

          if (home.crewMeta("s0", "s1")?.rev !== rev) {
            return false;
          }
        }

        return checks.target() && checks.list() && checks.gate() && checks.brief();
      };

      return Object.entries({ ...checks, cycle }).map(([name, run]) => {
        const samples = [];
        let errors = 0;

        for (let sample = -1; sample < 7; sample++) {
          const start = performance.now();

          for (let n = 0; n < work.cycles; n++) {
            if (!run()) {
              errors++;
            }
          }

          if (sample >= 0) {
            samples.push(performance.now() - start);
          }
        }

        return {
          name,
          crew: work.crew,
          churn: work.churn,
          cyclesPerSample: work.cycles,
          runs: work.cycles * 8,
          errors,
          medianMs: samples.toSorted((a, b) => a - b)[3],
          samples,
        };
      });
    });

    for (const measurement of timing) {
      process.stdout.write(`CREW ${JSON.stringify(measurement)}\n`);
      expect(measurement.errors).toBe(0);
    }
  },
);

it("times settlement of eight finished Threads with nested workers", async () => {
  const ids = Array.from({ length: 8 }, (_, i) => "thread-" + i);
  const stub = env.Home.getByName("bench-settle");

  const plant = async () =>
    runInDurableObject(stub, (_, state) => {
      const sql = state.storage.sql;
      sql.exec("DELETE FROM sessions");

      const put = (id: string, parent: string | null, kind: string) =>
        sql.exec(
          "INSERT INTO sessions (id,repo,prompt,rev,ui,updated,parent,kind,settled) VALUES (?, 'a/b','Check', 1, ?, 1, ?, ?, 0)",
          id,
          JSON.stringify(Ui.cases.ready.make({})),
          parent,
          kind,
        );

      put("lead", null, "captain");

      for (const id of ids) {
        put(id, "lead", "session");

        for (let i = 0; i < 3; i++) {
          put(id + "-" + i, id, "subagent");
        }
      }
    });

  const single: Array<number> = [];
  const batched: Array<number> = [];

  for (let round = 0; round < 8; round++) {
    for (const batch of [round % 2 === 0, round % 2 !== 0]) {
      await plant();
      const results = [];
      const start = performance.now();

      if (batch) {
        results.push(await stub.settleCrew("lead", ids, true));
      } else {
        for (const id of ids) {
          results.push(await stub.settleCrew("lead", id, true));
        }
      }

      const elapsed = performance.now() - start;

      if (round > 0) {
        (batch ? batched : single).push(elapsed);
      }

      expect(results.every(({ ok }) => ok)).toBe(true);
      const crew = await stub.crew("lead");
      expect(
        crew.flatMap((row) => (row.settled === true ? [row.id] : [])).toSorted(),
      ).toStrictEqual(ids);
      expect(crew).toHaveLength(32);
    }
  }

  process.stdout.write(`SETTLEMENT ${JSON.stringify({ single, batched })}\n`);
});
