import { describe, expect, it } from "vitest";
import type { Row } from "../protocol/home.ts";
import { Ui } from "../session/state.ts";
import { shareText } from "./share.ts";

const ROW = {
  id: "28a92128-9363-48ca-b6ad-5e4c9c07fc6c",
  repo: "Yeshwanthyk/website",
  prompt: "Collect bookmarks",
  title: "Bookmarks & Notes",
  rev: 1,
  ui: Ui.cases.ready.make({}),
  updated: 0,
  kind: "captain",
} satisfies Row;

describe("shareText", () => {
  it("names the session and gives a local agent the commands to read it and talk to it", () => {
    expect(shareText(ROW, "https://raiden.example")).toBe(
      [
        'raiden Captain "Bookmarks & Notes" on Yeshwanthyk/website',
        "https://raiden.example/s/28a92128-9363-48ca-b6ad-5e4c9c07fc6c",
        "",
        "Read it:",
        "  raiden read 28a92128-9363-48ca-b6ad-5e4c9c07fc6c --last 40",
        "  raiden diff 28a92128-9363-48ca-b6ad-5e4c9c07fc6c",
        "Talk to it:",
        '  raiden send 28a92128-9363-48ca-b6ad-5e4c9c07fc6c "<message>" --watch',
      ].join("\n"),
    );
  });

  it("calls a session without a kind a Thread", () => {
    const { kind: _, ...thread } = ROW;

    expect(shareText(thread, "https://r").split("\n")[0]).toBe(
      'raiden Thread "Bookmarks & Notes" on Yeshwanthyk/website',
    );
  });
});
