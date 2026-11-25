import { Option } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { transcript } from "../protocol/conversation.ts";
import type { View } from "../protocol/session.ts";
import { QueueTray } from "./queue.tsx";

const trayOf = (items: Array<View>) => {
  const view = { entries: [], docs: { "pi.inbox": { items } } } satisfies View;

  const queued = Option.match(transcript(view), {
    onNone: () => [],
    onSome: (value) => value.queued,
  });

  return renderToStaticMarkup(
    <QueueTray
      endpoint={{ base: "http://raiden.test", headers: {}, session: "s" }}
      queued={queued}
      onTake={() => undefined}
      onError={() => undefined}
    />,
  );
};

const followUp = (id: number, content: string) => ({ id, mode: "followUp", content });

describe("the queue above the composer", () => {
  it("lists a steer ahead of the messages waiting for the turn to end", () => {
    const html = trayOf([
      followUp(11, "then open the PR"),
      { id: 12, mode: "steer", content: "use the dark logo" },
    ]);

    expect(html.indexOf("<b>Steering</b>")).toBeLessThan(html.indexOf("use the dark logo"));
    expect(html.indexOf("use the dark logo")).toBeLessThan(html.indexOf("<b>Queued</b>"));
    expect(html.indexOf("<b>Queued</b>")).toBeLessThan(html.indexOf("then open the PR"));
    expect(html).toContain('aria-pressed="true"');
  });

  it("offers a grip only when there is something to reorder", () => {
    expect(trayOf([followUp(11, "one")])).not.toContain("Drag to reorder");
    expect(trayOf([followUp(11, "one"), followUp(12, "two")])).toContain("Drag to reorder");
  });

  it("shows a Thread's report without offering to change it", () => {
    const html = trayOf([
      {
        id: 13,
        mode: "steer",
        content: "Report from thread logo\n\nDone.",
        entry: { kind: "raiden.note" },
      },
    ]);

    expect(html).toContain("Thread report");
    expect(html).not.toContain("<button");
  });
});
