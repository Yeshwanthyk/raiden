import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { openLog } from "./log.ts";
import { Event } from "./state.ts";

describe("openLog", () => {
  it("folds every stored event and refuses to open over a row that does not decode", async () => {
    const stub = env.Session.getByName("log-bad-row");

    const opened = await runInDurableObject(stub, (_, state) => {
      const log = openLog(state.storage.sql);

      log.append(
        [Event.cases.created.make({ repo: "acme/widget", branch: "raiden/x", key: "c1" })],
        "test",
      );

      const reopened = openLog(state.storage.sql).state().phase._tag;

      state.storage.sql.exec(
        "INSERT INTO events (at, src, kind, op, data) VALUES (0, 'test', 'cloned', NULL, ?)",
        '{"_tag":"cloned","head":"h1"}',
      );

      const broken = (() => {
        try {
          openLog(state.storage.sql);

          return "opened";
        } catch (error) {
          return String(error);
        }
      })();

      state.storage.sql.exec("DELETE FROM events WHERE kind = 'cloned'");

      return { reopened, broken };
    });

    expect(opened.reopened).toBe("cloning");
    expect(opened.broken).toMatch(/Session event \d+ does not decode as an Event/u);
  });
});
