import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { feedOf } from "../protocol/desk.ts";
import type { Brief } from "../protocol/desk.ts";
import { grouped, InboxList } from "./inbox.tsx";

it("keeps the selected review visible past the first page without hiding Later or recent work", () => {
  const briefs = Array.from(
    { length: 19 },
    (_, at) =>
      ({
        id: "session:" + at,
        session: "session",
        title: "Update " + at,
        body: "",
        tone: at === 18 ? "done" : "review",
        at,
        actions: [],
        files: [],
        dismissed: false,
        html: null,
        visual: null,
      }) satisfies Brief,
  );

  const later = "session:0";
  const groups = grouped(feedOf(new Map(), { briefs, events: [], tracks: [] }, [later]));

  const html = renderToStaticMarkup(
    <InboxList
      groups={groups}
      active="session:17"
      now={20}
      rows={new Map()}
      deferred={new Set([later])}
      select={() => undefined}
    />,
  );

  expect(html).toContain("Needs you<span>17</span>");
  expect(html).toContain("Later<span>1</span>");
  expect(html).toContain("Recent activity<span>1</span>");
  expect(html).toContain("Show 1 more");
  expect(html).toContain('data-row="session:17" data-status="review" aria-current="true"');
  expect(html).not.toContain('data-row="session:16"');
  expect(html).toContain('data-row="session:18"');
});
