import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Ui } from "../session/state.ts";
import { runs, StopButton } from "./stop.tsx";

describe("the Stop button", () => {
  it("stands in for Send only while a turn runs", () => {
    expect([
      runs(Ui.cases.running_turn.make({}), false),
      runs(Ui.cases.running_command.make({ command: "pnpm test" }), true),
      runs(Ui.cases.shipping.make({ stage: "writing" }), false),
    ]).toStrictEqual([true, true, true]);
    expect([
      runs(Ui.cases.running_command.make({ command: "pnpm test" }), false),
      runs(Ui.cases.shipping.make({ stage: "sending" }), false),
      runs(Ui.cases.ready.make({}), false),
      runs(Ui.cases.settled.make({}), false),
    ]).toStrictEqual([false, false, false, false]);
  });

  it("takes one press", () => {
    const html = renderToStaticMarkup(<StopButton busy onStop={() => undefined} />);

    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-label="Stopping"');
  });
});
