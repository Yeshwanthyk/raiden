import { runInDurableObject, SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { Schema } from "effect";
import { AutomationView } from "../protocol/automation.ts";
import type { AutomationArgs } from "../protocol/automation.ts";
import { Ui } from "../session/state.ts";
import { OWNER } from "./object.ts";

const home = () => env.Home.getByName(OWNER);

const counts = () =>
  runInDurableObject(home(), (_, state) =>
    state.storage.sql
      .exec(
        "SELECT (SELECT count(*) FROM automations) AS rules,(SELECT count(*) FROM follow_state) AS triggers,(SELECT count(*) FROM automation_requests) AS commands,(SELECT count(*) FROM desk_briefs) AS briefs",
      )
      .one(),
  );

it("previews the resolved rule without reserving a request, posting or scheduling", async () => {
  const target = "preview-session";
  await runInDurableObject(home(), (_, state) => {
    state.storage.sql.exec(
      "INSERT OR REPLACE INTO sessions(id,repo,prompt,rev,ui,updated,kind,parent) VALUES(?,'','Preview',0,?,0,'session',NULL)",
      target,
      JSON.stringify(Ui.cases.ready.make({})),
    );
  });
  const before = await counts();

  const preview = (when: AutomationArgs["when"]) =>
    SELF.fetch("https://raiden.test/api/automations", {
      method: "POST",
      body: JSON.stringify({
        action: "preview",
        target,
        name: "Review",
        prompt: "Review the release",
        when,
        then: "notify",
      }),
    });

  const start = Date.now();
  const response = await preview({ afterMinutes: 30 });
  expect(response.status).toBe(200);

  const { preview: plan, entries } = Schema.decodeUnknownSync(AutomationView)(
    await response.json(),
  );

  expect(entries).toEqual([]);
  expect(plan).toMatchObject({ approval: false, cost: "No model", rule: { target } });
  expect(plan?.rule.next).toBeGreaterThanOrEqual(start + 30 * 60_000);
  const invalid = await preview({ afterMinutes: 30, call: "missing" });
  expect(invalid.status).toBe(409);
  expect(await invalid.text()).toContain("unanswered");
  expect(await counts()).toEqual(before);
});
